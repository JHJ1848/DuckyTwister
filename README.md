# Ducky Twister（太鸟转转转）

Ducky Twister 0.4.0 是单广场图文与语音聊天室。完成邮箱验证、设置昵称、性别和头像后直接进入广场。新库没有示例消息或预置成员。每个账号在多台在线设备上只计一人。服务支持图片压缩、分享链接、回复、撤回、搜索、收藏、屏蔽举报、找回密码与登录设备管理。

![桌面与手机预览，示例画面来自隔离测试库](docs/preview.png)

[验收与已知限制](docs/release-0.4.0.md) · [性能实测](docs/benchmark.md) · [邮件验证](docs/mail.md) · [备份恢复](docs/recovery.md)

## R4 使用范围

已采用「映鸟」标志和彩色登录原图。支持五语、1,601 个 Emoji、24 款原创贴纸、个人表情库、Windows 后台托盘及通知。[后台实测](docs/background.md)。

本次只生成离线交付物，现有云服务仍使用原协议。新客户端可以即时显示本地气泡并继续发送，旧服务沿用 HTTP 和基础检索。个人表情同步、贴纸发送、在线状态选择、高级搜索、离线提及、语音和按 ID 获取引用上下文需新版服务。先在隔离环境试用 [Docker 服务](ops/docker-start.md)，[迁移与回滚](ops/docker-migration.md) 请单独安排。未接入系统离线推送。

## 试用候选版

从本机 `artifacts/` 选择对应客户端。Windows 和 Android 候选包都已固定云端 HTTPS/WSS 入口，无需启动本机服务或手填地址。旧版本保存的地址不能覆盖新配置。先注册邮箱，5 分钟内填写最新验证码，设置独立密码和个人资料。可选 36 个内置头像，也能上传自己的头像。性别只对本人可见，可以选择保密。

| 平台 | 本机交付物 | 使用说明 |
| --- | --- | --- |
| [Windows x64](clients/windows/README.md) | `windows/` 下的 R4 安装器和免安装 ZIP | .NET Framework 4.8、WebView2。原目录升级请用 `windows-x64-r4.exe`，也可选新目录并存。候选安装包未签名 |
| [Android 8+](clients/android/README.md) | `android/` 下的 APK | 沿用 0.3.0 内测包名和签名，versionCode 6。云端候选包无需 USB 转发 |
| [iOS 16+](clients/ios/README.md) | `ios/` 下的 Xcode 工程 ZIP | 已包含 Web 资源与图标。编译和真机安装需要 Mac、Xcode 与适用签名 |
| [单机服务](ops/README.md) | `server/` 下的服务 ZIP | Node.js、SQLite、WebSocket、sharp、云端网页、独立本机预览及部署模板 |

- 桌面登录窗口使用自绘窗控，登录后展开至广场。勾选「记住我」可在当前设备恢复登录，客户端不保存密码。共用设备建议取消勾选并主动退出。可在账号设置查看或撤销其他登录。
- Enter 发送，Shift+Enter 换行。右键或长按消息可回复、复制、收藏或举报，自己的消息可以撤回。聊天链接交给设备浏览器打开。撤回不能抹除其他人已经另存的文件。
- 记住登录时可恢复文字草稿，附件和引用原文不会写入本地草稿。若原附件丢失，请重新选择，或明确选择仅保留文字。退出登录会清空本机草稿和收藏编号。
- 所有完成注册的成员均可查看广场历史。单向屏蔽只过滤自己看到的内容。没有端到端加密，数据库管理者可读取消息及图片。应用未提供后台离线推送。

## 开发与本机预览

推荐使用 Node.js 24，保留 npm 可选依赖。在项目根目录运行以下命令。

```sh
npm ci
npm ci --prefix server
npm run build:local
node ops/local.mjs
```

打开 [本机注册页](http://127.0.0.1:47831/)，也可双击 [Windows 启动器](Start-DuckyTwister.cmd)。启动器只监听本机。使用两个浏览器配置分别注册，默认点击「获取验证码」后运行 `npm run inbox` 或双击 [查看验证码](查看验证码.cmd)。本机收件箱不会向公网发送邮件。测试资料与云端账号隔离。

`npm run build:local` 生成 `output/local-web/`，不会覆盖 `dist/` 下的候选构建。`npm run build` 会把 `dist/` 替换为本机 preview，仅用于需要本机地址的客户端调试。`npm run build:candidate` 生成固定 HTTPS 入口的候选构建。三端共用同一份候选网页资源。

## 私有配置与部署

所有真实值仅保存在受访问控制的私有配置或部署环境中。复制模板时不要覆盖已有私有文件。

| 路径 | 用途 |
| --- | --- |
| `private/server.env` | [本机运行参数](ops/local.env.example)，可选注册口令、管理员编号和主库上限 |
| `private/mail.env` | [本机邮件模式](ops/mail.env.example)，本机启动器缺省写入私有收件箱 |
| `private/qq-mail.env` | QQ 发件专用配置，供本机授权码工具使用，独立于本机注册服务 |
| `private/cloud.env` | [空白模板](ops/example.env)。前端构建只选择 `PUBLIC_ORIGIN` 和 `PUBLIC_PATH` 两项公开路由配置 |
| `private/android-signing/` | Android 内测签名材料。须独立加密备份，构建新版本沿用原密钥 |

`PUBLIC_ORIGIN` 为纯 HTTPS 来源，`PUBLIC_PATH` 为 `/ducky` 或留空。三端联调采用 `/ducky`。域名和路径会进入客户端构建及网络请求，用户界面不提供修改入口。SSH、主机连接参数、发件授权码和签名私钥不能放进 `public/`、客户端、源码或校验清单。

生产入口要求匹配的构建、受控反向代理和邮件模式。部署前备份数据及配置。具体步骤见 [运维流程](ops/README.md) 与 [接口及限额](server/README.md)。服务端仅维护一个 SQLite 实例，不要让新旧进程并发操作同一数据库。

## 带宽

图片在发送前压缩，默认长边最多 1600 像素，开启「设置 → 省流量」后为 960 像素。服务端重新编码并剥离元数据，单独存储长边最多 360 像素的缩略图。会话先显示缩略图，点击时请求较大版本。服务端不保存用户原文件。支持静态照片和截图，输入格式取决于设备解码能力。

同一张海边示例图的本机测量如下。上传数字为请求体字节数，包含表单字段，下载数字为 WebP 内容字节数。实际结果取决于图像内容和编码器。

| 原始 PNG | 默认上传 | 省流量上传 | 默认缩略图 | 点击后的大图 |
| ---: | ---: | ---: | ---: | ---: |
| 3,176,226 B | 296,531 B | 105,209 B | 16,518 B | 254,060 B |

## 测试和重新打包

用与 Playwright 匹配的 Chromium 和 WebKit 进行浏览器回归。测试及截图使用各自的临时数据，容器测试使用独立项目和卷。压测只访问临时回环端口，详见 [压测方法和不同负载下的结果](docs/benchmark.md)。

```powershell
npx playwright install chromium webkit
npm test
npm run test:webkit
npm run test:docker
npm run mail:preview
npm run screens
node tools/screens.mjs webkit
node tools/review-sheet.mjs
node tools/review-sheet.mjs --readme
```

按各平台说明预先准备工具链、0.3.0 基线包及内测签名。使用 PowerShell 7 与 Python 3.10+，从项目根目录构建，保留 `output/local-web/` 供服务端包的独立预览使用。

```powershell
npm run build:local
npm run build:server
npm run build:candidate
pwsh -NoProfile -File clients/windows/build.ps1
pwsh -NoProfile -File clients/windows/verify-installer.ps1 -UnicodePath
pwsh -NoProfile -File clients/windows/verify-installer.ps1 -InPlace
pwsh -NoProfile -File clients/windows/verify-webview.ps1
python clients/android/build.py
python clients/android/build.py --preflight
python clients/ios/scripts/ios_project.py package --dist dist --icon assets/icon.png --output "artifacts/ios/Ducky Twister-iOS-0.4.0-project.zip"
docker compose build chat
python -X utf8 tools/bundle-server.py --docker
pwsh -NoProfile -File tests/server-package.ps1
python -X utf8 tools/pack-review.py
node tools/check-privacy.mjs --working-tree
npm run check:privacy
```

客户端 ZIP 只包含 Windows、Android 和说明。iOS 工程、服务端 ZIP 与 Docker 离线 ZIP 单独保存。`artifacts/SHA256SUMS.txt` 用于本机核对。工作区检查和 Git 暂存区检查相互独立。正式客户端分发须另行审批，`tools/prepare-updates.ps1` 只接受 release 构建，还会验证 Windows 签名与 Android 升级兼容性。

[美术素材说明](assets/prompts.md) · [Windows](clients/windows/README.md) · [Android](clients/android/README.md) · [iOS](clients/ios/README.md)
