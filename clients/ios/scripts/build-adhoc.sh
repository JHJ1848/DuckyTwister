#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
IOS_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
PYTHON="${PYTHON:-python3}"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "此脚本必须在安装 Xcode 的 Mac 上运行。" >&2
  exit 2
fi
if [[ -z "${DEVELOPMENT_TEAM:-}" || -z "${PROVISIONING_PROFILE_SPECIFIER:-}" ]]; then
  echo "请在 Mac 本机设置 DEVELOPMENT_TEAM 和设备已登记的 Ad Hoc PROVISIONING_PROFILE_SPECIFIER。" >&2
  exit 2
fi

"$PYTHON" "$SCRIPT_DIR/ios_project.py" prepare
"$PYTHON" "$SCRIPT_DIR/ios_project.py" validate

case "$IOS_DIR" in
  */clients/ios) DUCKYTWISTER_DIR="$(cd "$IOS_DIR/../.." && pwd)" ;;
  *) DUCKYTWISTER_DIR="$IOS_DIR" ;;
esac
OUTPUT_DIR="$DUCKYTWISTER_DIR/artifacts/ios"
mkdir -p "$OUTPUT_DIR"
STAMP="$(date '+%Y%m%d-%H%M%S')"
ARCHIVE_PATH="$OUTPUT_DIR/Ducky Twister-$STAMP.xcarchive"
EXPORT_DIR="$OUTPUT_DIR/export-$STAMP"
OPTIONS="$OUTPUT_DIR/ExportOptions-$STAMP.plist"
if [[ -e "$ARCHIVE_PATH" || -e "$EXPORT_DIR" || -e "$OPTIONS" ]]; then
  echo "输出路径已存在，停止以免覆盖：$OUTPUT_DIR" >&2
  exit 3
fi

/bin/cp "$IOS_DIR/ExportOptions.plist" "$OPTIONS"
/usr/libexec/PlistBuddy -c "Set :teamID $DEVELOPMENT_TEAM" "$OPTIONS"
/usr/libexec/PlistBuddy -c "Add :provisioningProfiles:com.duckytwister.chat.preview string $PROVISIONING_PROFILE_SPECIFIER" "$OPTIONS"

xcodebuild -project "$IOS_DIR/DuckyTwister.xcodeproj" -scheme DuckyTwister -configuration Release \
  -destination 'generic/platform=iOS' -archivePath "$ARCHIVE_PATH" \
  DEVELOPMENT_TEAM="$DEVELOPMENT_TEAM" CODE_SIGN_STYLE=Manual \
  PROVISIONING_PROFILE_SPECIFIER="$PROVISIONING_PROFILE_SPECIFIER" archive
xcodebuild -exportArchive -archivePath "$ARCHIVE_PATH" -exportPath "$EXPORT_DIR" -exportOptionsPlist "$OPTIONS"

IPA="$EXPORT_DIR/DuckyTwister.ipa"
if [[ ! -s "$IPA" ]]; then echo "Xcode 未导出 IPA；请检查签名设置。" >&2; exit 4; fi
echo "Xcode 已导出真实签名 IPA：$IPA"
