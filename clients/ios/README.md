# Ducky Twister iOS 预览工程

这是 iOS 16 及以上版本的 SwiftUI/WKWebView 工程，支持 iPhone 和 iPad。共享 Xcode scheme 名为 `DuckyTwister`，bundle ID 为 `com.duckytwister.chat.preview`，版本为 `0.1.0`。工程中的 `Web/` 和应用图标都随项目 ZIP 一起提供，解压后可以直接用 Xcode 打开 `DuckyTwister.xcodeproj`。

首页使用 `WKURLSchemeHandler` 从应用包内的 `Web/` 读取，地址为：

```text
duckytwister://localhost/index.html?native=ios
```

静态文件按实际扩展名返回 MIME，并带有 CORS 响应头，供 Vite 生成的 ES modules 加载。远程 API 仍使用站点配置的 HTTPS 接口，WebSocket 使用 WSS；服务端 CORS 需允许 `duckytwister://localhost` 及前端所需请求头。页面只允许这个本地 origin 导航，用户主动打开的 HTTP(S) 链接交给系统浏览器。

## Windows：准备、检查和打包

需要 Python 3.9 或更新版本；不需要 Xcode、Apple 账号或签名凭据。在仓库根目录执行以下命令。

```powershell
python clients/ios/scripts/ios_project.py package
```

脚本会从当前 `dist/` 和 `assets/icon.png` 更新工程资源，再解析 `project.pbxproj`、检查共享 scheme、plist、图标尺寸、页面本地资源引用和 ZIP CRC。输出为：

```text
artifacts/ios/Ducky Twister-iOS-0.1.0-project.zip
```

也可以分步运行：

```powershell
python clients/ios/scripts/ios_project.py prepare
python clients/ios/scripts/ios_project.py validate
```

从其他位置运行时可传入站点和图标路径：

```powershell
python clients/ios/scripts/ios_project.py package --dist "D:\path\to\dist" --icon "D:\path\to\icon.png"
```

ZIP 根目录包含 `Ducky Twister-iOS-0.1.0/` 完整工程、所有站点文件、AppIcon、脚本和说明。生成物是可在 Xcode 打开的源工程，不是 IPA，也不会包含 provisioning profile、证书或其他签名凭据。

## 在 Mac 上用 Xcode 预览

1. 解压 `Ducky Twister-iOS-0.1.0-project.zip`，在 Xcode 打开 `Ducky Twister-iOS-0.1.0/DuckyTwister.xcodeproj`。
2. 连接 iPhone 或 iPad，在设备上启用开发者模式；Xcode 顶部选择已连接设备和共享 scheme `DuckyTwister`。
3. 在 `Signing & Capabilities` 里勾选自动管理签名，选择自己的 Development Team。Xcode 会为这个 bundle ID 配置本机调试签名。
4. 点击 Run。首次使用可能需要在设备上信任该开发者证书。

真机安装需要 Mac/Xcode 和可用于签名的 Apple 开发者身份。当前交付不含签名或安装包；没有 IPA 生成或伪造步骤。`scripts/build-adhoc.sh` 仅供之后确实具备 Ad Hoc 证书、设备 profile 和 Mac 的情况使用。

## iOS 容器行为与待真机确认

- WebView 延伸到屏幕边缘，页面使用 `viewport-fit=cover`、safe-area inset 和 visual viewport 布局；页面的深浅主题同步到 iOS 界面外观，状态栏对比度随主题更新。
- `window.webkit.messageHandlers.duckytwisterClipboard.postMessage(text)` 可写入系统剪贴板，长度限制为 100,000 个字符。消息只接受主 frame。
- 页面里的 `<input type="file" accept="image/*">` 交由 iOS WKWebView 显示系统图库/文件选择器；调用拍摄功能时由系统请求相机权限。权限文案已在 `Info.plist` 中配置。
- `localStorage`、模块脚本加载、服务端 CORS/WSS、剪贴板交互、相机/照片选择、键盘弹出时的布局及状态栏颜色仍需在目标 iOS 设备上确认。Windows 环境无法运行 Xcode 或完成真机签名。
