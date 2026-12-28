# Ducky Twister Windows 内测壳

Ducky Twister 使用 x64 WinForms 和 WebView2。程序以 .NET Framework 4.8 编译，Windows 10/11 常见系统版本已包含此运行环境。安装器会检查 .NET Framework 4.8；缺少时会停止并说明要求，不会替用户安装全局依赖。Microsoft Edge WebView2 Runtime 仍需由系统提供，缺少时应用会显示官方安装入口。

## 构建

前端静态文件放在 `dist/`，确认存在 `index.html` 后运行：

```powershell
.\build.ps1
```

使用 PowerShell 7、.NET SDK 和 NSIS，生成 `artifacts/windows/Ducky Twister-0.1.0-windows-x64.exe` 和同目录的 `Ducky Twister-0.1.0-windows-x64-portable.zip`。免安装版需完整解压再运行 `DuckyTwister.exe`。首次构建从 NuGet 获取 .NET Framework 4.8 引用程序集和 WebView2 组件。内测安装包未做代码签名。

构建会从发布目录排除 PDB、XML 文档、未使用的 WebView2 WPF 程序集，并生成本次 payload 的逐文件 NSIS 安装与卸载清单。当前安装器使用 LZMA 压缩；安装目录固定为当前用户的 `%LOCALAPPDATA%\Programs\DuckyTwisterPreview`。

`.\build.ps1 -AllowMissingSite` 仅编译原生壳，不生成安装包。`.\build.ps1 -NoInstaller` 准备本地运行文件和页面，输出位于 `clients/windows/out/`。

## 安装安全与历史版本

安装器仅按当前用户权限运行。它不会提供任意安装目录选择，不写全局依赖，也不会覆盖已有安装目录内容、同名开始菜单链接或桌面链接。检测到旧版 `DuckyTwister` 时会安装到独立目录，并保留旧版文件、快捷方式和注册表。

升级由安装器等待当前版本卸载完成后再安装，并确认旧 payload 已移除且目录无其他文件。卸载器按构建清单逐个删除本应用文件，再用非递归 `RMDir` 清空它创建的目录；未知文件会保留。浏览器数据目录 `%LOCALAPPDATA%\DuckyTwister\WebView2` 也会保留。

## 可重复验证

运行：

```powershell
.\verify-installer.ps1
```

验证脚本在项目 `out/` 下创建独立空目录，用 `/TEST=<空目录>` 模式提取文件，逐个比较 SHA-256。随后模拟无效标记、主程序与动态库被占用，再执行静默卸载。它检查两层目录中的自定义文件都保留，并比对前后的应用注册表项和快捷方式。`/TEST` 不创建注册表值或快捷方式。

默认测试实际的临时副本卸载流程，`-UnicodePath` 覆盖中文及空格，`-InPlace` 覆盖升级时等待卸载完成的流程。NSIS 取原始安装目录 `$INSTDIR` 校验标记，普通安装还须匹配固定路径及当前用户的注册记录。静默调用不显示错误框，退出码 30 表示安装未完成，31 表示标记或注册信息不符，32 表示文件被占用，33 表示目录存在重定向。

启动本机服务后运行 `.\verify-webview.ps1`。脚本将免安装包解压到一个全新临时目录，核对文件，在不可见的测试宿主中加载实际的 `DuckyTwister.exe` 和 WebView2，检查房间、消息、照片、输入框及本机 HTTP/WS 连接。测试不读取日用 WebView2 资料，不显示安装向导或桌面应用。

## 应用运行

应用把本地静态页面映射到 `https://app.duckytwister.local/index.html?native=windows`。顶层导航只允许 `app.duckytwister.local`；前端可通过普通 Web 请求连接 `http://127.0.0.1:47831`，本机服务仍需允许来源 `https://app.duckytwister.local` 的 CORS 请求。

窗口客户区为 1240×820，最小尺寸为 820×600；应用图标来自 `assets/icon.ico`，DPI 感知由 .NET Framework 应用清单声明。
