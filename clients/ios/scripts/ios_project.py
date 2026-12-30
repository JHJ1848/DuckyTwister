#!/usr/bin/env python3
"""Prepare, validate, and package the self-contained DuckyTwister iOS Xcode project."""

from __future__ import annotations

import argparse
import ipaddress
import json
import os
import re
import shutil
import struct
import sys
import tempfile
import uuid
import zipfile
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import unquote, urlsplit
import xml.etree.ElementTree as ET
import plistlib


PROJECT_DIR = Path(__file__).resolve().parents[1]
EXPECTED_IOS_VERSION = "0.6.0"
EXPECTED_BUILD_NUMBER = "109"
PROJECT_ZIP_ROOT = "Ducky Twister-iOS-0.6.0"
ZIP_NAME = "Ducky Twister-iOS-0.6.0-project.zip"
EXPECTED_TARGET_ID = "A50000000000000000000001"


class ProjectError(RuntimeError):
    pass


class OpenStepParser:
    """Small parser for the OpenStep plist format used by project.pbxproj."""

    def __init__(self, source: str):
        self.tokens = self._tokenize(source)
        self.position = 0

    @staticmethod
    def _tokenize(source: str) -> list[str]:
        tokens: list[str] = []
        i = 0
        punctuation = "{}()=;,"
        while i < len(source):
            char = source[i]
            if char.isspace():
                i += 1
                continue
            if source.startswith("//", i):
                end = source.find("\n", i + 2)
                i = len(source) if end < 0 else end + 1
                continue
            if source.startswith("/*", i):
                end = source.find("*/", i + 2)
                if end < 0:
                    raise ProjectError("project.pbxproj 中有未闭合的注释。")
                i = end + 2
                continue
            if char == '"':
                start = i
                i += 1
                escaped = False
                while i < len(source):
                    current = source[i]
                    if current == '"' and not escaped:
                        i += 1
                        break
                    if current == "\\" and not escaped:
                        escaped = True
                    else:
                        escaped = False
                    i += 1
                else:
                    raise ProjectError("project.pbxproj 中有未闭合的字符串。")
                tokens.append(source[start:i])
                continue
            if char in punctuation:
                tokens.append(char)
                i += 1
                continue
            start = i
            while i < len(source) and not source[i].isspace() and source[i] not in punctuation:
                if source.startswith("//", i) or source.startswith("/*", i):
                    break
                i += 1
            if i == start:
                raise ProjectError(f"project.pbxproj 中有无法解析的字符：{source[i]!r}")
            tokens.append(source[start:i])
        return tokens

    def _peek(self) -> str | None:
        return self.tokens[self.position] if self.position < len(self.tokens) else None

    def _take(self, expected: str | None = None) -> str:
        token = self._peek()
        if token is None:
            raise ProjectError("project.pbxproj 意外结束。")
        if expected is not None and token != expected:
            raise ProjectError(f"project.pbxproj 预期 {expected!r}，实际为 {token!r}。")
        self.position += 1
        return token

    def parse(self):
        value = self._value()
        if self._peek() is not None:
            raise ProjectError("project.pbxproj 末尾有多余内容。")
        return value

    def _value(self):
        token = self._peek()
        if token == "{":
            self._take("{")
            result = {}
            while self._peek() != "}":
                if self._peek() is None:
                    raise ProjectError("project.pbxproj 字典未闭合。")
                key = self._atom(self._take())
                self._take("=")
                if key in result:
                    raise ProjectError(f"project.pbxproj 有重复键：{key}")
                result[key] = self._value()
                self._take(";")
            self._take("}")
            return result
        if token == "(":
            self._take("(")
            result = []
            while self._peek() != ")":
                if self._peek() is None:
                    raise ProjectError("project.pbxproj 数组未闭合。")
                result.append(self._value())
                if self._peek() == ",":
                    self._take(",")
                elif self._peek() != ")":
                    raise ProjectError("project.pbxproj 数组元素之间缺少逗号。")
            self._take(")")
            return result
        if token is None or token in "})=;,{(":
            raise ProjectError(f"project.pbxproj 出现意外符号：{token!r}")
        return self._atom(self._take())

    @staticmethod
    def _atom(token: str) -> str:
        if token.startswith('"') and token.endswith('"'):
            return token[1:-1].replace('\\"', '"').replace('\\\\', '\\')
        return token


class LocalReferenceParser(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.references: list[str] = []
        self.module_sources: list[str] = []

    def handle_starttag(self, tag: str, attrs):
        values = dict(attrs)
        if tag == "script" and values.get("type", "").lower() == "module" and values.get("src"):
            self.module_sources.append(values["src"])
        for attribute in ("src", "href", "poster"):
            value = values.get(attribute)
            if value:
                self.references.append(value)
        srcset = values.get("srcset")
        if srcset and not srcset.lstrip().lower().startswith("data:"):
            self.references.extend(item.strip().split()[0] for item in srcset.split(",") if item.strip())


def repo_duckytwister_dir(project: Path) -> Path | None:
    if project.parent.name == "clients" and (project.parent.parent / "package.json").is_file():
        return project.parent.parent
    return None


def default_artifact_dir(project: Path) -> Path:
    repository_duckytwister = repo_duckytwister_dir(project)
    if repository_duckytwister is not None:
        return repository_duckytwister / "artifacts" / "ios"
    return project / "artifacts" / "ios"


def source_paths(project: Path, dist_arg: str | None, icon_arg: str | None) -> tuple[Path, Path]:
    web_dir = project / "Web"
    icon_dest = project / "Assets.xcassets" / "AppIcon.appiconset" / "Icon-1024.png"
    repository_duckytwister = repo_duckytwister_dir(project)

    if dist_arg:
        dist = Path(dist_arg).expanduser().resolve()
    elif repository_duckytwister is not None and (repository_duckytwister / "dist" / "index.html").is_file():
        dist = repository_duckytwister / "dist"
    else:
        dist = web_dir

    if icon_arg:
        icon = Path(icon_arg).expanduser().resolve()
    elif repository_duckytwister is not None and (repository_duckytwister / "assets" / "icon.png").is_file():
        icon = repository_duckytwister / "assets" / "icon.png"
    else:
        icon = icon_dest
    return dist, icon


def _assert_no_symlinks(directory: Path) -> None:
    if directory.is_symlink():
        raise ProjectError(f"不接受符号链接目录：{directory}")
    for root, dirs, files in os.walk(directory, followlinks=False):
        current = Path(root)
        for name in dirs + files:
            candidate = current / name
            if candidate.is_symlink():
                raise ProjectError(f"静态站点中不接受符号链接：{candidate}")


def _safe_delete_generated(path: Path, project: Path, required_prefix: str) -> None:
    """Remove only a generated direct child, without following links or using rmtree."""
    project_real = project.resolve()
    if path.parent.resolve() != project_real or not path.name.startswith(required_prefix):
        raise ProjectError(f"拒绝清理不在工程内的临时目录：{path}")
    if not path.exists() and not path.is_symlink():
        return
    if path.is_symlink() or path.is_file():
        path.unlink()
        return
    for child in path.iterdir():
        if child.is_symlink() or child.is_file():
            child.unlink()
        elif child.is_dir():
            _safe_delete_generated(child, path, "")
        else:
            raise ProjectError(f"临时目录中有无法安全清理的项目：{child}")
    path.rmdir()


def _check_png_icon(path: Path) -> None:
    try:
        data = path.read_bytes()
    except OSError as exc:
        raise ProjectError(f"无法读取应用图标 {path}：{exc}") from exc
    if len(data) < 33 or data[:8] != b"\x89PNG\r\n\x1a\n" or data[12:16] != b"IHDR":
        raise ProjectError(f"应用图标不是有效 PNG：{path}")
    width, height = struct.unpack(">II", data[16:24])
    color_type = data[25]
    if (width, height) != (1024, 1024):
        raise ProjectError(f"应用图标须为 1024x1024，当前为 {width}x{height}：{path}")
    if color_type in (4, 6):
        raise ProjectError("App Store 图标不能带透明通道；请提供不透明 PNG。")
    if color_type == 3:
        position = 8
        while position + 12 <= len(data):
            length = struct.unpack(">I", data[position : position + 4])[0]
            chunk_type = data[position + 4 : position + 8]
            if chunk_type == b"tRNS":
                raise ProjectError("App Store 图标不能带调色板透明度；请提供不透明 PNG。")
            position += 12 + length
            if chunk_type == b"IEND":
                break


def _local_reference_path(root: Path, value: str) -> Path | None:
    parsed = urlsplit(value.strip())
    if not parsed.path or parsed.scheme or parsed.netloc or parsed.path.startswith("//"):
        return None
    if parsed.path.startswith("#"):
        return None
    decoded = unquote(parsed.path)
    candidate = (root / decoded.lstrip("/")).resolve()
    try:
        candidate.relative_to(root.resolve())
    except ValueError as exc:
        raise ProjectError(f"静态资源引用越过 Web 目录：{value}") from exc
    return candidate


def validate_build_metadata(web_dir: Path) -> dict[str, str]:
    """Check the copied Vite metadata and its immutable HTTPS client setting."""
    metadata_path = web_dir / "build.json"
    try:
        metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise ProjectError("Web/build.json 缺失或无效；请从最终 dist 重新准备 iOS Web 资源。") from exc
    if not isinstance(metadata, dict):
        raise ProjectError("Web/build.json 顶层必须是对象。")
    version = metadata.get("version")
    channel = metadata.get("channel")
    origin = metadata.get("origin")
    if (version != EXPECTED_IOS_VERSION or metadata.get("build") != int(EXPECTED_BUILD_NUMBER)
            or metadata.get("track") not in {"beta", "stable", "dev"}):
        raise ProjectError("Web/build.json 版本与 iOS 工程版本不一致。")
    if not isinstance(channel, str) or channel not in {"candidate", "release", "preview"}:
        raise ProjectError("Web/build.json channel 必须是 candidate、release 或 preview。")
    if not isinstance(origin, str):
        raise ProjectError("Web/build.json origin 必须是字符串。")

    if channel == "preview":
        if origin:
            raise ProjectError("preview 渠道的 Web/build.json origin 必须为空。")
    else:
        try:
            parsed = urlsplit(origin)
            port = parsed.port
        except ValueError as exc:
            raise ProjectError("candidate/release 渠道需要有效的 HTTPS origin。") from exc
        host = parsed.hostname or ""
        try:
            ipaddress.ip_address(host)
            is_ip_literal = True
        except ValueError:
            is_ip_literal = False
        if (
            not origin
            or any(ord(char) <= 32 for char in origin)
            or parsed.scheme != "https"
            or not host
            or "." not in host
            or host in {"localhost", "localhost.localdomain"}
            or host.endswith(".local")
            or is_ip_literal
            or parsed.username is not None
            or parsed.password is not None
            or port is not None
            or parsed.path not in {"/ducky", "/ducky/"}
            or parsed.query
            or parsed.fragment
        ):
            raise ProjectError("candidate/release 渠道需要公开域名的 HTTPS /ducky origin。")

        # Vite compiles the same value into defaultServer. Requiring an exact
        # match means the login UI cannot silently use another or editable URL.
        compiled_assets = [*web_dir.rglob("*.js"), *web_dir.rglob("*.mjs")]
        if not any(origin in asset.read_text(encoding="utf-8") for asset in compiled_assets):
            raise ProjectError("Web/build.json origin 与编译后的登录客户端不一致。")
    return {"version": version, "channel": channel, "origin": origin}


def validate_site(web_dir: Path) -> list[str]:
    if not web_dir.is_dir() or web_dir.is_symlink():
        raise ProjectError(f"缺少 Web 静态目录：{web_dir}")
    index = web_dir / "index.html"
    if not index.is_file():
        raise ProjectError(f"缺少 Web/index.html：{web_dir}")
    _assert_no_symlinks(web_dir)

    html_parser = LocalReferenceParser()
    html_parser.feed(index.read_text(encoding="utf-8"))
    references = list(html_parser.references)
    manifest = web_dir / "duckytwister.webmanifest"
    if manifest.is_file():
        try:
            manifest_data = json.loads(manifest.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            raise ProjectError(f"duckytwister.webmanifest 无法读取或不是有效 JSON：{exc}") from exc
        for item in manifest_data.get("icons", []):
            if isinstance(item, dict) and isinstance(item.get("src"), str):
                references.append(item["src"])

    css_url = re.compile(r"url\(\s*(['\"]?)(.*?)\1\s*\)", re.IGNORECASE | re.DOTALL)
    for css in web_dir.rglob("*.css"):
        for match in css_url.finditer(css.read_text(encoding="utf-8")):
            reference = match.group(2).strip()
            parsed_reference = urlsplit(reference)
            if parsed_reference.scheme or parsed_reference.netloc or not parsed_reference.path:
                continue
            if parsed_reference.path.startswith("/"):
                web_reference = reference
            else:
                web_reference = f"{css.parent.relative_to(web_dir).as_posix()}/{reference}"
            resolved = _local_reference_path(web_dir, web_reference)
            if resolved is not None:
                if not resolved.is_file():
                    raise ProjectError(f"CSS 引用了缺失文件：{css}: {reference}")

    checked = []
    for reference in references:
        resolved = _local_reference_path(web_dir, reference)
        if resolved is not None:
            if not resolved.is_file():
                raise ProjectError(f"HTML/manifest 引用了缺失文件：{reference}")
            checked.append(reference)
    if not html_parser.module_sources:
        raise ProjectError("Web/index.html 未声明 ES module 主入口。")
    if not any("duckytwisterClipboard" in (web_dir / unquote(urlsplit(source).path.lstrip("/"))).read_text(encoding="utf-8") for source in html_parser.module_sources):
        raise ProjectError("当前站点 JS 未包含 iOS 剪贴板 bridge 名 duckytwisterClipboard。")
    validate_build_metadata(web_dir)
    return checked


def _replace_web_tree(project: Path, source: Path, destination: Path) -> None:
    stage = project / f".Web-stage-{uuid.uuid4().hex}"
    backup = project / f".Web-backup-{uuid.uuid4().hex}"
    try:
        shutil.copytree(source, stage, symlinks=False)
        validate_site(stage)
        if destination.is_symlink() or (destination.exists() and not destination.is_dir()):
            raise ProjectError(f"Web 目标必须是普通目录：{destination}")
        had_previous = destination.exists()
        if had_previous:
            destination.rename(backup)
        try:
            stage.rename(destination)
        except OSError:
            if had_previous and backup.exists():
                backup.rename(destination)
            raise
        if had_previous:
            _safe_delete_generated(backup, project, ".Web-backup-")
    except Exception:
        if stage.exists():
            _safe_delete_generated(stage, project, ".Web-stage-")
        raise


def _same_tree_contents(source: Path, destination: Path) -> bool:
    if not destination.is_dir() or destination.is_symlink():
        return False
    source_files: dict[str, Path] = {}
    destination_files: dict[str, Path] = {}
    for root, dirs, names in os.walk(source, followlinks=False):
        current = Path(root)
        if any((current / name).is_symlink() for name in dirs + names):
            return False
        for name in names:
            file = current / name
            source_files[file.relative_to(source).as_posix()] = file
    for root, dirs, names in os.walk(destination, followlinks=False):
        current = Path(root)
        if any((current / name).is_symlink() for name in dirs + names):
            return False
        for name in names:
            file = current / name
            destination_files[file.relative_to(destination).as_posix()] = file
    return source_files.keys() == destination_files.keys() and all(
        source_files[relative].read_bytes() == destination_files[relative].read_bytes()
        for relative in source_files
    )


def prepare(project: Path, dist: Path, icon: Path) -> None:
    project = project.resolve()
    web_dir = project / "Web"
    icon_dest = project / "Assets.xcassets" / "AppIcon.appiconset" / "Icon-1024.png"
    if not project.is_dir():
        raise ProjectError(f"缺少 Xcode 工程目录：{project}")
    if not dist.is_dir():
        raise ProjectError(f"缺少静态站点目录：{dist}")
    if not icon.is_file():
        raise ProjectError(f"缺少应用图标：{icon}")
    _check_png_icon(icon)
    validate_site(dist)

    if dist.resolve() != web_dir.resolve() and not _same_tree_contents(dist, web_dir):
        _replace_web_tree(project, dist, web_dir)
    icon_dest.parent.mkdir(parents=True, exist_ok=True)
    if icon.resolve() != icon_dest.resolve() and (
        not icon_dest.is_file() or icon.read_bytes() != icon_dest.read_bytes()
    ):
        temporary_icon = icon_dest.with_name(f".{icon_dest.name}.{uuid.uuid4().hex}.tmp")
        try:
            shutil.copyfile(icon, temporary_icon)
            _check_png_icon(temporary_icon)
            os.replace(temporary_icon, icon_dest)
        finally:
            if temporary_icon.exists():
                temporary_icon.unlink()


def _parse_project(project: Path) -> tuple[dict, dict]:
    path = project / "DuckyTwister.xcodeproj" / "project.pbxproj"
    if not path.is_file():
        raise ProjectError(f"缺少 Xcode 项目描述文件：{path}")
    parsed = OpenStepParser(path.read_text(encoding="utf-8-sig")).parse()
    if not isinstance(parsed, dict) or not isinstance(parsed.get("objects"), dict):
        raise ProjectError("project.pbxproj 顶层结构无效。")
    objects = parsed["objects"]
    target = objects.get(EXPECTED_TARGET_ID)
    if not isinstance(target, dict) or target.get("isa") != "PBXNativeTarget":
        raise ProjectError("找不到 DuckyTwister iOS target。")
    phases = [objects.get(item) for item in target.get("buildPhases", [])]
    resource_phases = [phase for phase in phases if isinstance(phase, dict) and phase.get("isa") == "PBXResourcesBuildPhase"]
    if len(resource_phases) != 1:
        raise ProjectError("DuckyTwister target 必须恰有一个资源构建阶段。")
    resource_refs = set()
    for build_file_id in resource_phases[0].get("files", []):
        build_file = objects.get(build_file_id)
        if not isinstance(build_file, dict) or build_file.get("isa") != "PBXBuildFile":
            raise ProjectError(f"Resources 阶段引用了无效构建文件：{build_file_id}")
        file_ref = build_file.get("fileRef")
        file_object = objects.get(file_ref)
        if isinstance(file_object, dict) and file_object.get("isa") == "PBXVariantGroup":
            localized = {objects[ref]["path"] for ref in file_object["children"]}
            for lang in ("en", "zh-Hans", "zh-Hant", "ja", "ko"):
                relative = f"{lang}.lproj/{file_object['name']}"
                if relative not in localized or not (project / relative).is_file():
                    raise ProjectError(f"缺少本地化文件：{relative}")
            continue
        if not isinstance(file_object, dict) or file_object.get("isa") != "PBXFileReference":
            raise ProjectError(f"资源构建文件缺少有效文件引用：{build_file_id}")
        resource_refs.add(file_object.get("path"))
    if not {"Web", "Assets.xcassets"}.issubset(resource_refs):
        missing = sorted({"Web", "Assets.xcassets"} - resource_refs)
        raise ProjectError(f"Xcode Resources 阶段未打入必要资源：{', '.join(missing)}")

    for key, value in objects.items():
        if not isinstance(value, dict):
            continue
        for reference_key in ("fileRef", "productReference", "mainGroup", "productRefGroup", "buildConfigurationList"):
            ref = value.get(reference_key)
            if ref and ref not in objects:
                raise ProjectError(f"PBX 对象 {key} 引用了缺失对象 {ref}。")
        for reference_key in ("buildPhases", "children", "buildConfigurations", "targets", "files"):
            refs = value.get(reference_key, [])
            if isinstance(refs, list):
                for ref in refs:
                    if ref not in objects:
                        raise ProjectError(f"PBX 对象 {key} 的 {reference_key} 引用了缺失对象 {ref}。")
    return parsed, target


def validate_project(project: Path) -> list[str]:
    project = project.resolve()
    parsed, target = _parse_project(project)
    objects = parsed["objects"]
    target_settings = []
    for config_id in objects.get(target.get("buildConfigurationList"), {}).get("buildConfigurations", []):
        config = objects.get(config_id, {})
        target_settings.append(config.get("buildSettings", {}))
    if len(target_settings) < 2:
        raise ProjectError("DuckyTwister target 缺少 Debug/Release 配置。")
    for settings in target_settings:
        if settings.get("PRODUCT_BUNDLE_IDENTIFIER") != "com.duckytwister.chat.preview":
            raise ProjectError("PRODUCT_BUNDLE_IDENTIFIER 与 Info.plist 不一致。")
        if settings.get("MARKETING_VERSION") != EXPECTED_IOS_VERSION:
            raise ProjectError("Debug/Release MARKETING_VERSION 必须与 iOS 工程版本一致。")
        if settings.get("CURRENT_PROJECT_VERSION") != EXPECTED_BUILD_NUMBER:
            raise ProjectError("Debug/Release CURRENT_PROJECT_VERSION 与 iOS 工程版本不一致。")
        if settings.get("CODE_SIGN_STYLE") != "Automatic":
            raise ProjectError("真机预览应使用 Xcode 的自动签名配置。")
        if settings.get("GENERATE_INFOPLIST_FILE") != "YES":
            raise ProjectError("Xcode 应合并项目 Info.plist 与应用 target 生成的系统项。")
        if settings.get("IPHONEOS_DEPLOYMENT_TARGET") != "16.0":
            raise ProjectError("当前工程预期 iOS 16.0 部署目标。")

    info_path = project / "Info.plist"
    try:
        with info_path.open("rb") as stream:
            info = plistlib.load(stream)
    except (OSError, plistlib.InvalidFileException) as exc:
        raise ProjectError(f"Info.plist 不是有效 plist：{exc}") from exc
    if (
        info.get("CFBundleIdentifier") != "com.duckytwister.chat.preview"
        or info.get("CFBundleShortVersionString") != EXPECTED_IOS_VERSION
        or info.get("CFBundleVersion") != EXPECTED_BUILD_NUMBER
    ):
        raise ProjectError("Info.plist 的 bundle ID 或版本号不匹配。")
    if info.get("CFBundleExecutable") != "$(EXECUTABLE_NAME)":
        raise ProjectError("Info.plist 应提供由 Xcode 展开的 CFBundleExecutable。")
    for key in ("NSPhotoLibraryUsageDescription", "NSCameraUsageDescription", "NSMicrophoneUsageDescription"):
        if not info.get(key):
            raise ProjectError(f"Info.plist 缺少系统图库权限说明：{key}")

    catalog = project / "Assets.xcassets" / "Contents.json"
    app_icon_json = project / "Assets.xcassets" / "AppIcon.appiconset" / "Contents.json"
    try:
        catalog_data = json.loads(catalog.read_text(encoding="utf-8"))
        app_icon_data = json.loads(app_icon_json.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise ProjectError(f"Assets.xcassets 内容无效：{exc}") from exc
    if not isinstance(catalog_data.get("info"), dict) or catalog_data["info"].get("version") != 1:
        raise ProjectError("Assets.xcassets/Contents.json 缺少有效 info.version。")
    icon_images = app_icon_data.get("images", [])
    icon_names = [item.get("filename") for item in icon_images if isinstance(item, dict)]
    if "Icon-1024.png" not in icon_names:
        raise ProjectError("AppIcon.appiconset 未声明 Icon-1024.png。")
    icon_path = project / "Assets.xcassets" / "AppIcon.appiconset" / "Icon-1024.png"
    _check_png_icon(icon_path)

    scheme_path = project / "DuckyTwister.xcodeproj" / "xcshareddata" / "xcschemes" / "DuckyTwister.xcscheme"
    try:
        scheme = ET.parse(scheme_path).getroot()
    except (OSError, ET.ParseError) as exc:
        raise ProjectError(f"缺少有效共享 Xcode scheme：{exc}") from exc
    if scheme.tag != "Scheme":
        raise ProjectError("DuckyTwister.xcscheme 根节点无效。")
    buildable_refs = scheme.findall(".//BuildableReference")
    if not any(ref.get("BlueprintIdentifier") == EXPECTED_TARGET_ID and ref.get("BlueprintName") == "DuckyTwister" for ref in buildable_refs):
        raise ProjectError("共享 scheme 没有引用 DuckyTwister app target。")
    if not scheme.findall("./ArchiveAction"):
        raise ProjectError("共享 scheme 缺少 ArchiveAction。")

    swift = (project / "WebViewController.swift").read_text(encoding="utf-8")
    if "duckytwister://localhost/index.html?native=ios" not in swift:
        raise ProjectError("WebView 首页地址不是约定的 duckytwister://localhost origin。")
    if "UIApplication.shared.open(url)" not in swift:
        raise ProjectError("用户主动打开的 HTTP(S) 链接应交给系统浏览器。")
    if 'forResource: "build"' not in swift or 'withExtension: "json"' not in swift or "此预览包未配置安全 HTTPS 入口" not in swift:
        raise ProjectError("iOS WebView 缺少离线构建信息检查或 preview 安全入口提示。")
    if '"Access-Control-Allow-Origin": "*"' not in swift:
        raise ProjectError("静态资源处理器未为 ES module 提供 CORS 响应头。")
    for feature in ("PHPickerViewController", "UIImagePickerController", "UIDocumentPickerViewController", "duckyPhotos", "duckyFiles"):
        if feature not in swift:
            raise ProjectError(f"iOS 工程缺少原生附件入口：{feature}")
    checked_refs = validate_site(project / "Web")
    if not checked_refs:
        raise ProjectError("Web/index.html 未声明任何可校验的本地资源。")
    forbidden = [path for path in project.rglob("*") if path.is_file() and path.suffix.lower() in {".ipa", ".mobileprovision", ".p12", ".pem", ".key"}]
    if forbidden:
        raise ProjectError(f"工程目录不应包含已签名产物或凭据：{forbidden[0]}")
    return checked_refs


def _included_project_files(project: Path) -> list[Path]:
    excluded_dirs = {".git", "DerivedData", "build", "artifacts", "xcuserdata", "xcuserdatad"}
    excluded_files = {".DS_Store"}
    files: list[Path] = []
    for root, dirs, names in os.walk(project, followlinks=False):
        current = Path(root)
        dirs[:] = [name for name in dirs if name not in excluded_dirs and not name.startswith(".Web-stage-") and not name.startswith(".Web-backup-")]
        for name in names:
            candidate = current / name
            if name in excluded_files:
                continue
            if candidate.is_symlink():
                raise ProjectError(f"工程中不能打包符号链接：{candidate}")
            if candidate.suffix.lower() in {".ipa", ".mobileprovision", ".p12", ".pem", ".key"}:
                raise ProjectError(f"工程中不能打包已签名产物或凭据：{candidate}")
            files.append(candidate)
    return sorted(files, key=lambda item: item.relative_to(project).as_posix())


def validate_archive(archive: Path, project: Path) -> int:
    project_files = _included_project_files(project)
    expected = {f"{PROJECT_ZIP_ROOT}/{item.relative_to(project).as_posix()}" for item in project_files}
    if not archive.is_file() or not zipfile.is_zipfile(archive):
        raise ProjectError(f"不是有效 ZIP：{archive}")
    with zipfile.ZipFile(archive) as zipped:
        bad_item = zipped.testzip()
        if bad_item:
            raise ProjectError(f"ZIP CRC 校验失败：{bad_item}")
        names = set(zipped.namelist())
        actual = {name for name in names if not name.endswith("/")}
        if actual != expected:
            missing = sorted(expected - actual)
            extra = sorted(actual - expected)
            raise ProjectError(f"ZIP 文件清单与 Xcode 工程不一致；缺少={missing[:3]}，多出={extra[:3]}")
        for name in actual:
            item = Path(name)
            if item.is_absolute() or ".." in item.parts or not name.startswith(PROJECT_ZIP_ROOT + "/"):
                raise ProjectError(f"ZIP 中有越界路径：{name}")
            mode = (zipped.getinfo(name).external_attr >> 16) & 0o170000
            if mode == 0o120000:
                raise ProjectError(f"ZIP 中不能包含符号链接：{name}")
    for required in (
        f"{PROJECT_ZIP_ROOT}/DuckyTwister.xcodeproj/project.pbxproj",
        f"{PROJECT_ZIP_ROOT}/DuckyTwister.xcodeproj/xcshareddata/xcschemes/DuckyTwister.xcscheme",
        f"{PROJECT_ZIP_ROOT}/Web/index.html",
        f"{PROJECT_ZIP_ROOT}/Assets.xcassets/AppIcon.appiconset/Icon-1024.png",
        f"{PROJECT_ZIP_ROOT}/scripts/ios_project.py",
    ):
        if required not in expected:
            raise ProjectError(f"ZIP 缺少必要工程文件：{required}")
    return len(actual)


def package(project: Path, dist: Path, icon: Path, output: Path) -> int:
    prepare(project, dist, icon)
    validate_project(project)
    output = output.expanduser().resolve()
    output.parent.mkdir(parents=True, exist_ok=True)
    temporary_name = None
    try:
        with tempfile.NamedTemporaryFile(prefix=".Ducky Twister-project-", suffix=".tmp", dir=output.parent, delete=False) as stream:
            temporary_name = stream.name
        files = _included_project_files(project)
        with zipfile.ZipFile(temporary_name, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zipped:
            for source in files:
                archive_name = f"{PROJECT_ZIP_ROOT}/{source.relative_to(project).as_posix()}"
                zipped.write(source, archive_name)
        validate_archive(Path(temporary_name), project)
        os.replace(temporary_name, output)
        return len(files)
    finally:
        if temporary_name and Path(temporary_name).exists():
            Path(temporary_name).unlink()


def _project_option(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("--project", type=Path, default=PROJECT_DIR, help="Xcode 工程目录，默认是脚本所在的工程。")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)

    prepare_parser = commands.add_parser("prepare", help="把 dist 和图标安全同步到工程。")
    _project_option(prepare_parser)
    prepare_parser.add_argument("--dist", help="静态站点目录；仓库内默认使用 duckytwister/dist。")
    prepare_parser.add_argument("--icon", help="1024x1024 不透明 PNG；仓库内默认使用 duckytwister/assets/icon.png。")

    validate_parser = commands.add_parser("validate", help="解析 PBX 工程并校验资源、scheme 和静态文件。")
    _project_option(validate_parser)
    validate_parser.add_argument("--archive", type=Path, help="可选：同时校验已生成 ZIP 的 CRC 和文件清单。")

    package_parser = commands.add_parser("package", help="准备、校验并生成自包含 Xcode 工程 ZIP。")
    _project_option(package_parser)
    package_parser.add_argument("--dist", help="静态站点目录；仓库内默认使用 duckytwister/dist。")
    package_parser.add_argument("--icon", help="1024x1024 不透明 PNG；仓库内默认使用 duckytwister/assets/icon.png。")
    package_parser.add_argument("--output", type=Path, help="ZIP 输出位置。")

    args = parser.parse_args(argv)
    project = args.project.expanduser().resolve()
    try:
        if args.command == "prepare":
            dist, icon = source_paths(project, args.dist, args.icon)
            prepare(project, dist, icon)
            refs = validate_project(project)
            print(f"已准备并校验 {project}；检查了 {len(refs)} 个 HTML/manifest 本地引用。")
        elif args.command == "validate":
            refs = validate_project(project)
            print(f"工程结构有效；检查了 {len(refs)} 个 HTML/manifest 本地引用。")
            if args.archive:
                count = validate_archive(args.archive.expanduser().resolve(), project)
                print(f"ZIP CRC 与文件清单有效；共 {count} 个工程文件。")
        elif args.command == "package":
            dist, icon = source_paths(project, args.dist, args.icon)
            output = args.output or (default_artifact_dir(project) / ZIP_NAME)
            count = package(project, dist, icon, output)
            print(f"已生成自包含 Xcode 工程 ZIP：{output.expanduser().resolve()}")
            print(f"ZIP CRC 与文件清单校验通过；共 {count} 个工程文件。")
            print("没有生成 IPA 或其他签名产物。")
        return 0
    except (ProjectError, OSError, ValueError, zipfile.BadZipFile) as exc:
        print(f"验证失败：{exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
