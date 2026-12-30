# Ducky Twister Android 内测

单 Activity 和系统 WebView，包名 `com.duckytwister.chat.preview`，版本 0.4.0（versionCode 6）。最低 Android 8.0，目标 API 35。建议更新 Android System WebView 后再试用。

## 本机构建

在 Windows 上安装 Python 3.10+、JDK 17 和系统自带的 curl。将 `JAVA_HOME` 指向 JDK 17。在项目根目录准备前端依赖、`assets/icon.png`、固定工具缓存和私有的 `private/cloud.env`，确认使用正确的公开 HTTPS 入口。然后执行

```powershell
npm run build:candidate
$env:DUCKYTWISTER_JAVA_HOME = $env:JAVA_HOME
python .\clients\android\build.py
```

产物为 `artifacts/android/Ducky Twister-0.4.0-preview.apk`。构建只用本地固定版本的 AAPT2、D8、apksig 和 API 35 编译桩缓存，并检查 SHA-256；脚本不联网下载工具。它校验签名、清单、DEX、资源对齐、原生入口以及包内网页与 `dist` 的一致性，并拒绝比前端源文件旧的 `dist`。构建前会只读校验 0.3.0 基线 APK；只有新 APK 通过升级检查后才写入产物路径。

在安装前运行升级预检。它只读取 0.3.0 和 0.4.0 APK、当前 `dist` 与缓存工具，不安装 APK、不读取签名私钥，也不会下载工具。

```powershell
python .\clients\android\build.py --preflight
```

预检确认两包同包名、0.3.0 到 0.4.0 版本递增、同一签名证书、新增录音权限和相同启动 Activity，并分别检查包内网页资源与 `https://localhost/index.html?native=android` 原生入口。0.4.0 沿用 0.3.0 的签名和包名。签名文件缺失时构建会停止，不会创建替代密钥。

`dist/build.json` 只允许 `version`、`channel`、`origin` 三个字段。版本必须是 `0.4.0`，渠道为 `preview`、`candidate` 或 `release`。预览渠道要求 origin 为空，并保留 `127.0.0.1:47831` 本机反向转发；candidate 要求 HTTPS 服务 origin，允许纯域名 origin 或固定 `/ducky` 前缀；正式构建同样需要 HTTPS 入口。candidate/release APK 打包时移除所有明文流量例外，WebView 无法用 HTTP 连接本机调试地址。

本机内测签名保存在 `private/android-signing/`。私钥和口令仅供内测，勿提交、同步或用于正式发布。覆盖安装时保留该目录。更换密钥后须卸载旧包，卸载会清除本地数据。

## 验收

0.4.0 通过 `--preflight` 后，才在已授权的隔离模拟器或测试机覆盖安装。检查横竖屏与深浅色、软键盘、头像和聊天图片选择与取消、后台切回、返回、聊天外链交给系统浏览器、静音/勿扰时音效受抑以及重启后的本地数据。跨设备聊天另需可访问的 HTTPS/WSS 服务，服务端应允许来源 `https://localhost`。

声明 `INTERNET` 和 `RECORD_AUDIO` 权限，仅主动录音时请求麦克风，不请求媒体/存储、通知或勿扰访问权限。图片选择使用 `ACTION_OPEN_DOCUMENT` 临时读取授权，支持头像单选和聊天图片多选。Activity 处理旋转与键盘布局变化，切入后台会暂停 WebView，回到前台恢复并同步静音状态。WebView 入口仍是包内的 `https://localhost/index.html?native=android`，连接目标由构建渠道固定，用户界面无法修改。仅本机 preview 采用 USB 反向转发，交付的候选 APK 直接访问 HTTPS/WSS，无需连接电脑。复制和粘贴使用 WebView 的标准功能。

聊天外链须由页面输出带 `target="_blank"` 与 `rel="noopener noreferrer"` 的普通链接。原生端只响应用户手势，且仅把有效的 HTTP/HTTPS URL（不含用户名或密码）交给系统浏览器；其他协议或格式会被拦截。原生端通过只读的 `duckytwister-audio-state` 消息端口发送 `{"muted":true|false}`，页面收到 `muted: true` 时停播音效。静音、振动铃声、媒体音量为零或勿扰策略生效时会静音；此状态不需要新增 Android 权限，应用在前台时每秒同步一次。

## 本机联调

电脑上的服务只监听 `127.0.0.1:47831`，不会开放局域网。preview 渠道使用固定的本机接入地址，不需要在 UI 手填。若要通过已授权的 USB 调试设备与电脑联调，先检查 `adb devices`，选定测试设备，使用 Android 官方支持的 [端口反向转发](https://developer.android.com/develop/ui/views/layout/webapps/access-local-server)。

```powershell
adb -s 设备序列号 reverse tcp:47831 tcp:47831
```

执行反向转发后启动 preview 包即可连接 `http://127.0.0.1:47831`。candidate/release 使用 `dist/build.json` 里的 HTTPS origin，不能连接本机明文调试服务。旧版本缓存的手填地址不会覆盖新版本公开配置。测试完执行 `adb -s 设备序列号 reverse --remove tcp:47831`。
