# Ducky Twister Android 内测

单 Activity 和系统 WebView，包名 `com.duckytwister.chat.preview`，版本 0.1.0。最低 Android 8.0，目标 API 35。建议更新 Android System WebView 后再试用。

## 本机构建

在 Windows 上安装 Python 3.10+、JDK 17 和系统自带的 curl。先在项目根目录准备好前端依赖、`assets/icon.png` 和静态文件，然后执行

```powershell
npm run build
$env:DUCKYTWISTER_JAVA_HOME = $env:JAVA_HOME
python .\clients\android\build.py
```

产物为 `artifacts/android/Ducky Twister-0.1.0-preview.apk`。首次构建会从 Google Maven 和 AOSP 下载固定版本的 AAPT2、D8、apksig 和 API 35 编译桩，并检查 SHA-256。之后可用 `.tools` 中的缓存离线重建。脚本校验签名、清单、DEX、资源对齐和包内网页与 `dist` 的一致性。

在同一目录执行下列命令可独立复验现有 APK。此命令只校验签名、包内容与当前 `dist`，无需读取私钥。比较两次构建时应核对证书指纹和 APK 的 SHA-256。

```powershell
python .\clients\android\build.py --verify
```

本机内测签名保存在 `private/android-signing/`。私钥和口令仅供内测，勿提交、同步或用于正式发布。需要覆盖安装时保留该目录。更换密钥后须卸载旧包，卸载会清除本地数据。

## 验收

将 APK 复制到测试机并从文件管理器打开安装，或使用已授权的隔离模拟器执行 `adb -e install -r <APK路径>`。检查离线首屏、横竖屏与深浅色、软键盘、相册选择与取消、复制、返回以及重启后的本地数据。跨设备聊天另需可访问的 HTTPS/WSS 服务，服务端应允许来源 `https://localhost`。

仅请求联网权限。WebView 入口固定为包内的 `https://localhost/index.html?native=android`，这个地址无需在手机上另起服务。图片通过系统选择器读取，复制和粘贴使用 WebView 的标准功能。

## 本机联调

电脑上的服务只监听 `127.0.0.1:47831`，不会开放局域网。独立的 APK 可离线浏览示例。若要通过已授权的 USB 调试设备与电脑联调，先检查 `adb devices`，选定测试设备，使用 Android 官方支持的 [端口反向转发](https://developer.android.com/develop/ui/views/layout/webapps/access-local-server)。

```powershell
adb -s 设备序列号 reverse tcp:47831 tcp:47831
```

应用点「预览 → 连接服务」，填写 `http://127.0.0.1:47831`。这是前端仅允许的本机 HTTP 地址。测试完执行 `adb -s 设备序列号 reverse --remove tcp:47831`。内测包没有内置公网地址或登录信息。
