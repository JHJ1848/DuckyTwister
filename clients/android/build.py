"""Build and verify a local Windows-hosted Android preview using only JDK 17 and Python."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
from urllib.parse import urlsplit
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED, ZIP_STORED

ROOT = Path(__file__).resolve().parent
PROJECT = ROOT.parents[1]
TOOLS, CACHE, SIGNING = ROOT / ".tools", ROOT / ".cache", PROJECT / "private/android-signing"
DIST, ICON = PROJECT / "dist", PROJECT / "assets/icon.png"
PREVIOUS = PROJECT / "artifacts/transition-108/DuckyTwister-Android.apk"
OUTPUT = PROJECT / "artifacts/android/Ducky Twister-0.6.0-preview.apk"
PACKAGE = "com.duckytwister.chat.preview"
PREVIOUS_VERSION_CODE, PREVIOUS_VERSION_NAME = 108, "0.6.0"
RELEASE = json.loads((PROJECT / "release.json").read_text(encoding="utf-8"))
VERSION_CODE, VERSION_NAME = RELEASE["build"], RELEASE["version"]
if (type(VERSION_CODE) is not int or not 109 <= VERSION_CODE <= 65535 or VERSION_NAME != "0.6.0"
        or RELEASE.get("track") not in {"stable", "beta", "dev"}):
    raise SystemExit("Unexpected release version/build/track.")
CONFIG_ROTATION_KEYBOARD = 0x10 | 0x20 | 0x80 | 0x400 | 0x800
JDK = Path(os.getenv("DUCKYTWISTER_JAVA_HOME", os.getenv("JAVA_HOME", ""))) / "bin"
DEPS = {
    "aapt2.jar": "8894041225d8701b60d7785e1353b6b5b94c8a1bed22616b96e0f636a9983bb3",
    "r8.jar": "84f28f3934f983af27939460e6b7b5e617530bcf8d61d9f72bb035b6819ec900",
    "apksig.jar": "c070ed1394629d74641aa0906f60b2ffa1ee77e6366a1f93437f59717b1aeb89",
    "android.jar": "ee568219aa3754977207a8fd849fdbf3a299658dd26dd0907d39ca830587f8aa",
}


def run(*args, capture=False):
    cmd = [str(arg) for arg in args]
    return subprocess.run(cmd, cwd=ROOT, check=True, stdout=subprocess.PIPE if capture else None,
                          encoding="utf-8", errors="replace").stdout


def sha256(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def check_dist_freshness():
    entry = DIST / "index.html"
    if not entry.is_file():
        raise SystemExit("Missing dist/index.html. Run npm run build first.")
    sources = [PROJECT / "index.html", PROJECT / "vite.config.ts", PROJECT / "package.json",
               PROJECT / "tools/notices.mjs"]
    sources.extend((PROJECT / "web").rglob("*"))
    sources.extend((PROJECT / "public").rglob("*"))
    inputs = [path for path in sources if path.is_file()]
    newest = max(inputs, key=lambda path: path.stat().st_mtime_ns, default=None)
    if newest is not None and newest.stat().st_mtime_ns > entry.stat().st_mtime_ns:
        raise SystemExit("dist is older than frontend source " + str(newest.relative_to(PROJECT))
                         + ". Run npm run build before producing or verifying the APK.")


def parse_build_metadata(raw, source):
    try:
        metadata = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise SystemExit("Invalid public build metadata in " + str(source) + ": " + str(error))
    if not isinstance(metadata, dict) or set(metadata) != {"version", "build", "track", "channel", "origin"}:
        raise SystemExit(str(source) + " must contain only version, build, track, channel, and origin.")
    if (not isinstance(metadata["version"], str) or metadata["version"] != VERSION_NAME
            or metadata["build"] != VERSION_CODE or metadata["track"] != RELEASE["track"]
            or not isinstance(metadata["channel"], str)
            or metadata["channel"] not in {"preview", "candidate", "release"}):
        raise SystemExit(str(source) + " has an unexpected version or channel.")
    origin = metadata["origin"]
    if not isinstance(origin, str):
        raise SystemExit(str(source) + " origin must be an empty string or a pure HTTPS origin.")
    if origin:
        try:
            parsed = urlsplit(origin)
            port = parsed.port
        except ValueError as error:
            raise SystemExit(str(source) + " has an invalid public origin: " + str(error))
        if (parsed.scheme != "https" or not parsed.hostname or parsed.username is not None
                or parsed.password is not None or parsed.path not in {"", "/ducky"}
                or parsed.query or parsed.fragment
                or parsed.netloc.endswith(":")
                or origin != "https://" + parsed.netloc + parsed.path
                or (port is not None and not 1 <= port <= 65535)):
            raise SystemExit(str(source) + " origin must be a credential-free HTTPS origin, optionally ending in /ducky.")
    if metadata["channel"] == "preview" and origin:
        raise SystemExit(str(source) + " preview origin must be empty to preserve local reverse forwarding.")
    if metadata["channel"] in {"candidate", "release"} and not origin:
        raise SystemExit(str(source) + " candidate origin must select the HTTPS review backend.")
    return metadata


def dist_build_metadata():
    path = DIST / "build.json"
    if not path.is_file():
        raise SystemExit("Missing dist/build.json. Run npm run build first.")
    return parse_build_metadata(path.read_bytes(), path)


def check_jdk17():
    if (not (JDK / "java.exe").is_file() or not (JDK / "javac.exe").is_file()
            or "javac 17." not in run(JDK / "javac", "-version", capture=True)):
        raise SystemExit("Set DUCKYTWISTER_JAVA_HOME to the JDK 17 installation directory.")


def check_cached_tools():
    check_jdk17()
    for name, expected in DEPS.items():
        target = TOOLS / name
        if not target.is_file() or sha256(target) != expected:
            raise SystemExit("Missing or invalid cached build tool " + name + "; no download was attempted.")
    aapt = TOOLS / "aapt2.exe"
    if not aapt.is_file():
        raise SystemExit("Missing cached aapt2.exe; no download was attempted.")
    with ZipFile(TOOLS / "aapt2.jar") as archive:
        if sha256(aapt) != hashlib.sha256(archive.read("aapt2.exe")).hexdigest():
            raise SystemExit("Cached aapt2.exe does not match the pinned AAPT2 archive.")


def prepare_tools():
    CACHE.mkdir(exist_ok=True)
    check_cached_tools()


def sign(unsigned, signed):
    store, password = SIGNING / "preview.p12", SIGNING / "password.txt"
    if not store.is_file() or not password.is_file():
        raise SystemExit("The existing preview signing pair is missing; refusing to create a replacement key.")
    run(JDK / "java", "-cp", TOOLS / "apksig.jar", ROOT / "build/SignPreview.java",
        store, password, unsigned, signed)


def inspect_network_policy(apk, channel):
    manifest = run(TOOLS / "aapt2.exe", "dump", "xmltree", apk, "--file", "AndroidManifest.xml",
                   capture=True)
    required = ["usesCleartextTraffic(0x010104ec)=false", "networkSecurityConfig(0x01010527)=@0x",
                "exported(0x01010010)=true", "android.intent.action.MAIN", "android.intent.category.LAUNCHER"]
    if not all(value in manifest for value in required):
        raise SystemExit("APK manifest is missing safe network, exported launcher, or MAIN/LAUNCHER settings.")
    changes = re.search(r"configChanges\(0x0101001f\)=0x([0-9a-f]+)", manifest, re.IGNORECASE)
    soft_input = re.search(r"windowSoftInputMode\(0x0101022b\)=0x([0-9a-f]+)", manifest, re.IGNORECASE)
    if (not changes or int(changes.group(1), 16) & CONFIG_ROTATION_KEYBOARD != CONFIG_ROTATION_KEYBOARD
            or not soft_input or int(soft_input.group(1), 16) & 0x30 != 0x10):
        raise SystemExit("APK manifest no longer preserves rotation, keyboard, or adjustResize handling.")

    config = run(TOOLS / "aapt2.exe", "dump", "xmltree", apk,
                 "--file", "res/xml/network_security_config.xml", capture=True)
    if "E: base-config" not in config or "cleartextTrafficPermitted=false" not in config:
        raise SystemExit("APK network config must deny cleartext traffic by default.")
    domain_blocks = config.count("E: domain-config")
    loopback = "T: '127.0.0.1'" in config
    if channel == "preview":
        if (domain_blocks != 1 or not loopback or "cleartextTrafficPermitted=true" not in config
                or "includeSubdomains=false" not in config):
            raise SystemExit("Preview APK must allow cleartext only for 127.0.0.1.")
    elif channel in {"candidate", "release"}:
        if domain_blocks or loopback or "cleartextTrafficPermitted=true" in config:
            raise SystemExit("Candidate/release APK must not permit cleartext loopback or other domains.")
    else:
        raise SystemExit("Unsupported build channel for Android network policy: " + str(channel))
    return {"config_changes": int(changes.group(1), 16),
            "soft_input": int(soft_input.group(1), 16), "loopback_cleartext": loopback}


def inspect_apk(apk, version_code, version_name, expected_channel=None):
    apk = Path(apk)
    if not apk.is_file():
        raise SystemExit("APK not found: " + str(apk))
    badging = run(TOOLS / "aapt2.exe", "dump", "badging", apk, capture=True)
    match = re.search(r"package: name='([^']+)' versionCode='(\d+)' versionName='([^']*)'", badging)
    if not match:
        raise SystemExit("Could not read APK package/version metadata:\n" + badging)
    package_name, actual_code, actual_name = match.group(1), int(match.group(2)), match.group(3)
    permissions = [line for line in badging.splitlines() if line.startswith("uses-permission:")]
    expected_permissions = ["uses-permission: name='android.permission.INTERNET'"]
    expected_permissions.append("uses-permission: name='android.permission.RECORD_AUDIO'")
    expected_permissions.append("uses-permission: name='android.permission.REQUEST_INSTALL_PACKAGES'")
    launchable = next((line for line in badging.splitlines()
                       if line.startswith("launchable-activity:")), "")
    if (package_name != PACKAGE or actual_code != version_code or actual_name != version_name
            or "minSdkVersion:'26'" not in badging or "targetSdkVersion:'35'" not in badging
            or "application-icon-160:" not in badging
            or not launchable.startswith("launchable-activity: name='" + PACKAGE + ".MainActivity'")
            or permissions != expected_permissions):
        raise SystemExit("Unexpected APK package, version, launcher, SDK range, or permissions:\n" + badging)

    with ZipFile(apk) as archive:
        if archive.testzip():
            raise SystemExit("Invalid APK archive: " + str(apk))
        names = archive.namelist()
        if len(names) != len(set(names)):
            raise SystemExit("APK contains duplicate ZIP entries: " + str(apk))
        dex = archive.read("classes.dex")
        native_markers = (b"https://localhost/index.html?native=android",
                          b"127.0.0.1:47831", b"/api/", b"ws://127.0.0.1:47831",
                          b"Lcom/duckytwister/chat/preview/MainActivity;")
        if not dex.startswith(b"dex\n") or any(marker not in dex for marker in native_markers):
            raise SystemExit("APK DEX or native WebView entry is invalid: " + str(apk))
        if version_code == VERSION_CODE and any(marker not in dex for marker in (
                b"android.provider.action.PICK_IMAGES", b"android.media.action.IMAGE_CAPTURE",
                b"android.intent.action.CREATE_DOCUMENT", b"ducky-update", b"ducky-file")):
            raise SystemExit("Missing native photo, document or updater integration")
        resources = archive.getinfo("resources.arsc")
        table = archive.read(resources)
        if not any("Ducky Twister".encode(enc) in table for enc in ("utf-8", "utf-16le")):
            raise SystemExit("Missing application label: " + str(apk))
        with apk.open("rb") as stream:
            stream.seek(resources.header_offset + 26)
            fields = stream.read(4)
            offset = stream.tell() + int.from_bytes(fields[:2], "little") + int.from_bytes(fields[2:], "little")
        if resources.compress_type != ZIP_STORED or offset % 4:
            raise SystemExit("resources.arsc must be stored uncompressed and 4-byte aligned: " + str(apk))
        page_names = [name for name in names if name.startswith("assets/")]
        if ("assets/index.html" not in page_names
                or any(name.startswith("assets/") and ("\\" in name or ".." in name.split("/"))
                       for name in page_names)):
            raise SystemExit("APK page resources are missing or unsafe: " + str(apk))
        if not archive.read("assets/index.html"):
            raise SystemExit("APK has an empty packaged index.html: " + str(apk))
        metadata = None
        if version_code == VERSION_CODE:
            if "assets/build.json" not in page_names:
                raise SystemExit("0.6 APK is missing its public build metadata.")
            metadata = parse_build_metadata(archive.read("assets/build.json"), str(apk) + "!/assets/build.json")
            if metadata["version"] != version_name or (expected_channel and metadata["channel"] != expected_channel):
                raise SystemExit("Packaged build metadata does not match the 0.6 APK.")
        page_digest = hashlib.sha256()
        for name in sorted(page_names):
            page_digest.update(name.encode("utf-8") + b"\0" + archive.read(name))
    channel = metadata["channel"] if metadata else expected_channel
    if not channel:
        raise SystemExit("The build 108 baseline channel must be declared for upgrade verification.")
    network = inspect_network_policy(apk, channel)
    return {"package": package_name, "version_code": actual_code, "version_name": actual_name,
            "permissions": permissions, "launchable": launchable, "page_count": len(page_names),
            "page_digest": page_digest.hexdigest(), "metadata": metadata, "channel": channel,
            "config_changes": network["config_changes"], "soft_input": network["soft_input"],
            "loopback_cleartext": network["loopback_cleartext"]}


def signer_fingerprint(apk):
    output = run(JDK / "java", "-cp", TOOLS / "apksig.jar", ROOT / "build/SignPreview.java",
                 apk, capture=True)
    match = re.search(r"Certificate SHA-256 ([0-9a-f]{64})", output, re.IGNORECASE)
    if not match:
        raise SystemExit("Could not verify APK signing certificate: " + str(apk) + "\n" + output)
    return match.group(1).lower()


def verify_previous():
    facts = inspect_apk(PREVIOUS, PREVIOUS_VERSION_CODE, PREVIOUS_VERSION_NAME, "candidate")
    fingerprint = signer_fingerprint(PREVIOUS)
    print("Verified build 108 upgrade base:", PREVIOUS, "pages", facts["page_count"],
          "signer SHA-256", fingerprint)
    return facts, fingerprint


def verify_upgrade(previous, candidate):
    before = inspect_apk(previous, PREVIOUS_VERSION_CODE, PREVIOUS_VERSION_NAME, "candidate")
    after = inspect_apk(candidate, VERSION_CODE, VERSION_NAME)
    if (before["package"] != after["package"]
            or after["version_code"] <= before["version_code"]
            or before["permissions"] != after["permissions"]
            or before["launchable"] != after["launchable"]
            or before["config_changes"] != after["config_changes"]
            or before["soft_input"] != after["soft_input"]):
        raise SystemExit("APK pair is not a compatible in-place upgrade.")
    if after["channel"] == "preview" and not after["loopback_cleartext"]:
        raise SystemExit("Preview 0.6 APK lost the previous local reverse-forwarding exception.")
    if after["channel"] in {"candidate", "release"} and after["loopback_cleartext"]:
        raise SystemExit("Candidate/release 0.6 APK still allows the local debugging address.")
    previous_fingerprint = signer_fingerprint(previous)
    candidate_fingerprint = signer_fingerprint(candidate)
    if previous_fingerprint != candidate_fingerprint:
        raise SystemExit("Previous and candidate APK signing certificates differ; refusing upgrade artifact.")
    print("Upgrade preflight passed: same app ID and signer; build", before["version_code"],
          "->", after["version_code"], "; permissions unchanged; launcher and native entry match.")
    print("Packaged page resources:", before["page_count"], "->", after["page_count"],
          "files; 0.6 SHA-256", after["page_digest"])


def verify(apk):
    facts = inspect_apk(apk, VERSION_CODE, VERSION_NAME)
    with ZipFile(apk) as archive:
        expected = {"assets/" + file.relative_to(DIST).as_posix(): file
                    for file in DIST.rglob("*") if file.is_file()}
        actual = {name for name in archive.namelist() if name.startswith("assets/")}
        if actual != expected.keys() or any(archive.read(k) != v.read_bytes() for k, v in expected.items()):
            raise SystemExit("Embedded web files differ from dist/")
    print("Verified 0.6 manifest, INTERNET + RECORD_AUDIO + REQUEST_INSTALL_PACKAGES, aligned resources, DEX, native entry and",
          facts["page_count"], "web files.")
    return facts


def build(work, metadata):
    res = work / "res"
    shutil.copytree(ROOT / "res", res)
    if metadata["channel"] != "preview":
        network_config = res / "xml/network_security_config.xml"
        network_config.write_text(
            '<?xml version="1.0" encoding="utf-8"?>\n'
            '<network-security-config>\n'
            '    <base-config cleartextTrafficPermitted="false"/>\n'
            '</network-security-config>\n', encoding="utf-8")
    (res / "drawable-nodpi").mkdir()
    shutil.copyfile(PROJECT / "brand/android-foreground.png", res / "drawable-nodpi/mark.png")
    aapt, android = TOOLS / "aapt2.exe", TOOLS / "android.jar"
    unsigned, signed = work / "unsigned.apk", work / "preview.apk"
    run(aapt, "compile", "--dir", res, "-o", work / "res.zip")
    manifest = work / "AndroidManifest.xml"
    template = (ROOT / "AndroidManifest.xml").read_text(encoding="utf-8")
    manifest.write_text(re.sub(r'android:versionCode="[0-9]+"', f'android:versionCode="{VERSION_CODE}"', template), encoding="utf-8")
    run(aapt, "link", "-I", android, "--manifest", manifest,
        "--java", work / "generated", "-o", unsigned, work / "res.zip")
    classes = work / "classes"
    run(JDK / "javac", "--release", "8", "-encoding", "UTF-8", "-classpath", android,
        "-d", classes, *sorted((ROOT / "src").glob("*.java")), *(work / "generated").rglob("R.java"))
    run(JDK / "java", "-cp", TOOLS / "r8.jar", "com.android.tools.r8.D8", "--release",
        "--lib", android, "--min-api", "26", "--output", work, *sorted(classes.rglob("*.class")))
    # Use canonical ZIP separators for nested web paths even on Windows.
    with ZipFile(unsigned, "a") as package:
        for file in sorted(DIST.rglob("*")):
            if file.is_file():
                name = "assets/" + file.relative_to(DIST).as_posix()
                package.writestr(ZipInfo(name), file.read_bytes(), ZIP_DEFLATED)
        package.writestr(ZipInfo("classes.dex"), (work / "classes.dex").read_bytes(), ZIP_DEFLATED)
    sign(unsigned, signed)
    verify(signed)
    verify_upgrade(PREVIOUS, signed)
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    signed.replace(OUTPUT)
    print(OUTPUT, "\nSHA-256", sha256(OUTPUT))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--verify", "--preflight", dest="preflight", action="store_true",
                        help="Verify the 0.6 APK and its in-place upgrade from build 108 without signing")
    args = parser.parse_args()
    if not ICON.is_file():
        raise SystemExit("Missing assets/icon.png.")
    check_dist_freshness()
    metadata = dist_build_metadata()
    if args.preflight:
        check_cached_tools()
        verify(OUTPUT)
        verify_upgrade(PREVIOUS, OUTPUT)
        print(OUTPUT, "\nSHA-256", sha256(OUTPUT))
    else:
        prepare_tools()
        verify_previous()
        with tempfile.TemporaryDirectory(dir=CACHE) as directory:
            build(Path(directory), metadata)
