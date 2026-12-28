"""Build and verify a local Windows-hosted Android preview using only JDK 17 and Python."""
import argparse
import base64
import hashlib
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import tempfile
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED, ZIP_STORED

ROOT = Path(__file__).resolve().parent
PROJECT = ROOT.parents[1]
TOOLS, CACHE, SIGNING = ROOT / ".tools", ROOT / ".cache", PROJECT / "private/android-signing"
DIST, ICON = PROJECT / "dist", PROJECT / "assets/icon.png"
OUTPUT = PROJECT / "artifacts/android/Ducky Twister-0.1.0-preview.apk"
JDK = Path(os.getenv("DUCKYTWISTER_JAVA_HOME", os.getenv("JAVA_HOME", ""))) / "bin"
MAVEN = "https://dl.google.com/dl/android/maven2/com/android/tools/"
DEPS = {
    "aapt2.jar": (MAVEN + "build/aapt2/8.8.2-12006047/aapt2-8.8.2-12006047-windows.jar",
                  "8894041225d8701b60d7785e1353b6b5b94c8a1bed22616b96e0f636a9983bb3"),
    "r8.jar": (MAVEN + "r8/8.8.34/r8-8.8.34.jar",
               "84f28f3934f983af27939460e6b7b5e617530bcf8d61d9f72bb035b6819ec900"),
    "apksig.jar": (MAVEN + "build/apksig/8.8.2/apksig-8.8.2.jar",
                   "c070ed1394629d74641aa0906f60b2ffa1ee77e6366a1f93437f59717b1aeb89"),
    "android.jar": ("https://android.googlesource.com/platform/prebuilts/sdk/+/"
                    "3af7c93524be6f51e092b87b17f009f13ee98b43/35/public/android.jar?format=TEXT",
                    "ee568219aa3754977207a8fd849fdbf3a299658dd26dd0907d39ca830587f8aa"),
}


def run(*args, capture=False):
    cmd = [str(arg) for arg in args]
    return subprocess.run(cmd, cwd=ROOT, check=True, stdout=subprocess.PIPE if capture else None,
                          encoding="utf-8", errors="replace").stdout


def sha256(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def prepare_tools():
    TOOLS.mkdir(exist_ok=True)
    CACHE.mkdir(exist_ok=True)
    if not (JDK / "javac.exe").is_file() or "javac 17." not in run(JDK / "javac", "-version", capture=True):
        raise SystemExit("Set DUCKYTWISTER_JAVA_HOME to the JDK 17 installation directory.")
    for name, (url, expected) in DEPS.items():
        target = TOOLS / name
        if not target.exists():
            print("Fetching", name, flush=True)
            partial = target.with_suffix(".download")
            run("curl.exe", "--fail", "--silent", "--show-error", "--location", "--retry", "2",
                "--proto", "=https", "--max-time", "900", "-o", partial, url)
            if name == "android.jar":
                partial.write_bytes(base64.b64decode(partial.read_bytes()))
            if sha256(partial) != expected:
                raise SystemExit("Invalid download: " + name)
            partial.replace(target)
        elif sha256(target) != expected:
            raise SystemExit("Unexpected checksum: " + name)
    with ZipFile(TOOLS / "aapt2.jar") as archive:
        archive.extract("aapt2.exe", TOOLS)


def sign(unsigned, signed):
    SIGNING.mkdir(parents=True, exist_ok=True)
    store, password = SIGNING / "preview.p12", SIGNING / "password.txt"
    if not store.exists() and not password.exists():
        password.write_text(secrets.token_hex(32), encoding="ascii")
        run(JDK / "keytool", "-genkeypair", "-storetype", "PKCS12", "-keystore", store,
            "-storepass:file", password, "-alias", "preview", "-keyalg", "RSA", "-keysize", "3072",
            "-dname", "CN=Ducky Twister Local Preview", "-validity", "3650")
    if not store.exists() or not password.exists():
        raise SystemExit("Incomplete preview signing files in private/android-signing/. Restore this pair before rebuilding.")
    run(JDK / "java", "-cp", TOOLS / "apksig.jar", ROOT / "build/SignPreview.java",
        store, password, unsigned, signed)


def verify(apk):
    badging = run(TOOLS / "aapt2.exe", "dump", "badging", apk, capture=True)
    required = ["package: name='com.duckytwister.chat.preview' versionCode='1' versionName='0.1.0'",
                "minSdkVersion:'26'", "targetSdkVersion:'35'", "application-icon-160:",
                "launchable-activity: name='com.duckytwister.chat.preview.MainActivity'"]
    permissions = [line for line in badging.splitlines() if line.startswith("uses-permission:")]
    if not all(item in badging for item in required) or permissions != [
            "uses-permission: name='android.permission.INTERNET'"]:
        raise SystemExit("Unexpected compiled manifest:\n" + badging)

    with ZipFile(apk) as package:
        if package.testzip() or not package.read("classes.dex").startswith(b"dex\n"):
            raise SystemExit("Invalid APK archive or DEX")
        resources = package.getinfo("resources.arsc")
        # Windows aapt2 uses the console code page for labels; check the actual resource table.
        table = package.read(resources)
        if not any("Ducky Twister".encode(enc) in table for enc in ("utf-8", "utf-16le")):
            raise SystemExit("Missing application label")
        with apk.open("rb") as stream:
            stream.seek(resources.header_offset + 26)
            fields = stream.read(4)
            offset = stream.tell() + int.from_bytes(fields[:2], "little") + int.from_bytes(fields[2:], "little")
        if resources.compress_type != ZIP_STORED or offset % 4:
            raise SystemExit("resources.arsc must be stored uncompressed and 4-byte aligned")
        expected = {"assets/" + file.relative_to(DIST).as_posix(): file
                    for file in DIST.rglob("*") if file.is_file()}
        actual = {name for name in package.namelist() if name.startswith("assets/")}
        if actual != expected.keys() or any(package.read(k) != v.read_bytes() for k, v in expected.items()):
            raise SystemExit("Embedded web files differ from dist/")
        print("Verified manifest, INTERNET only, aligned resources, DEX and", len(expected), "web files.")


def build(work):
    res = work / "res"
    shutil.copytree(ROOT / "res", res)
    (res / "drawable-nodpi").mkdir()
    shutil.copyfile(ICON, res / "drawable-nodpi/mark.png")
    aapt, android = TOOLS / "aapt2.exe", TOOLS / "android.jar"
    unsigned, signed = work / "unsigned.apk", work / "preview.apk"
    run(aapt, "compile", "--dir", res, "-o", work / "res.zip")
    run(aapt, "link", "-I", android, "--manifest", ROOT / "AndroidManifest.xml",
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
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    signed.replace(OUTPUT)
    print(OUTPUT, "\nSHA-256", sha256(OUTPUT))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--verify", action="store_true", help="Verify an existing preview without signing")
    args = parser.parse_args()
    if not (DIST / "index.html").is_file() or not ICON.is_file():
        raise SystemExit("Missing duckytwister/dist/index.html or duckytwister/assets/icon.png. Build web assets first.")
    prepare_tools()
    if args.verify:
        run(JDK / "java", "-cp", TOOLS / "apksig.jar", ROOT / "build/SignPreview.java", OUTPUT)
        verify(OUTPUT)
        print(OUTPUT, "\nSHA-256", sha256(OUTPUT))
    else:
        with tempfile.TemporaryDirectory(dir=CACHE) as directory:
            build(Path(directory))
