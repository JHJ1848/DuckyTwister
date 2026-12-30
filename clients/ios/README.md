# Ducky Twister iOS 工程

iOS 16 及以上版本的 SwiftUI/WKWebView 工程，支持 iPhone 和 iPad。共享 Xcode scheme 为 `DuckyTwister`，bundle ID 保持 `com.duckytwister.chat.preview`，版本为 `0.4.0`。离线 Web 资源由 `scripts/ios_project.py` 从最终 `dist/` 准备到工程的 `Web/` 目录。

## 离线构建信息与登录入口

准备时会读取 `dist/build.json`，格式如下。candidate 和 release 必须提供公开域名的 HTTPS `/ducky` 入口；preview 的 `origin` 必须为空。

```json
{"version":"0.4.0","channel":"candidate","origin":"https://chat.example.org/ducky"}
```

上面的保留域名只用于说明格式，构建前须在本机私有配置中换成实际 HTTPS 域名。以下为本机 preview 示例。

```json
{"version":"0.4.0","channel":"preview","origin":""}
```

candidate/release 的前端登录客户端在构建时将 HTTPS origin 编译为固定服务入口，登录 UI 不提供地址输入。准备脚本会校验 `build.json` 与编译后的客户端入口一致；应用启动时也会校验随包携带的 `build.json`。preview 没有安全入口时，应用会明确提示需要构建已配置 HTTPS 入口的 candidate 或 release 渠道。

应用首页使用 `WKURLSchemeHandler` 从应用包内的 `Web/` 读取。容器只允许本地首页导航；用户主动点击的 HTTP(S) 链接交给系统浏览器。远程 API 与 WebSocket 使用前端编译的服务入口，分别走 HTTPS 与 WSS。

## Windows 准备与静态检查

PowerShell 中从仓库根目录运行以下命令。准备步骤只更新 `clients/ios/Web/` 与图标资源，不生成 ZIP、IPA 或 `artifacts/` 文件。相同的 dist 和图标重复准备时会检测内容并跳过复制。

```powershell
npm run build:candidate
python clients/ios/scripts/ios_project.py prepare --dist '.\dist' --icon '.\assets\icon.png'
python clients/ios/scripts/ios_project.py validate
```

`validate` 会解析 Xcode 工程与共享 scheme，核对 bundle ID、版本、Info.plist 相机/照片权限文案、AppIcon、站点本地资源引用、`build.json`、候选/正式渠道的固定 HTTPS 入口，以及应用工程中没有签名凭据或 IPA。`prepare` 可重复运行；要刷新 Web 内容时从最终 `dist/` 再运行即可。

项目打包和解压前的完整性校验可在仓库根目录运行。

```powershell
python clients/ios/scripts/ios_project.py package --dist dist --icon assets/icon.png --output "artifacts/ios/Ducky Twister-iOS-0.4.0-project.zip"
python clients/ios/scripts/ios_project.py validate --archive "artifacts/ios/Ducky Twister-iOS-0.4.0-project.zip"
```

## Xcode 与设备验证

打开 `DuckyTwister.xcodeproj`，选择共享 scheme `DuckyTwister` 后可由 Xcode 编译。真机安装需要 Mac、Xcode 和可用于该 bundle ID 的 Apple 开发签名；Ad Hoc 导出还需要登记设备并提供对应 profile。`scripts/build-adhoc.sh` 只在具备这些条件的 Mac 上使用。

当前 Windows 环境没有 Mac/Xcode 或 Apple 开发者签名，不能编译 iOS app、签名或安装 IPA。WKWebView 的照片/文件选择和相机权限声明已配置；文件选择、相机、剪贴板、CORS/WSS、键盘布局和状态栏效果仍需在目标 iOS 设备上验证。
