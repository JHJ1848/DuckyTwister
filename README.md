# Ducky Twister（太鸟转转转聊天室）

Ducky Twister 是一个轻量的邀请制图文聊天室。支持按房间收发消息、图片缩略图、引用、收藏、搜索和断线重连。桌面与手机共享同一套页面，支持深浅色。

![Ducky Twister 桌面与手机界面，使用合成示例消息](docs/preview.png)

## 快速开始

在项目根目录使用 Node.js 24，保留 npm 可选依赖。

```sh
npm ci
npm ci --prefix server
npm run build
npm start
```

- 打开 [示例聊天室](http://127.0.0.1:47831/?preview) 体验样式，或打开 [注册与登录](http://127.0.0.1:47831/) 试聊。服务默认只对本机开放。
- 如需离线预览，构建后执行 `npm run review`，双击 `artifacts/review/Ducky Twister-preview.html`。可以在桌面与手机之间切换，试发的消息仅留在当前预览中。
- 本仓库只包含源码、构建工具和示例素材。内测包生成在本地 `artifacts/`，未对外发版。

## 私有配置

仓库中的模板没有实际服务器地址和口令。在本机创建 `private/`，按需要复制下列文件。这个目录、签名材料、数据库和编译产物均已忽略。

| 本机文件 | 用途 |
| --- | --- |
| `private/server.env` | 从 [本地模板](ops/local.env.example) 复制。控制本地注册、注册口令与数据库大小 |
| `private/cloud.env` | 从 [部署模板](ops/example.env) 复制。仅在明确部署时通过 `docker compose --env-file private/cloud.env …` 传入。SSH 连接信息留在本机，不放进镜像 |
| `private/android-signing/` | 首次构建 APK 时生成的内测密钥与口令，需单独备份 |

打包前端时不注入云端地址。移动端在登录页选择服务，Windows 默认连接本机。用户设置保留在相应客户端。不要在模板或 `public/` 中填写真实连接信息。提交前运行 `npm run check:privacy` 检查 Git 暂存区。

## 两个人试聊

1. 按上面的步骤启动服务。Windows 完成网页构建后也可以双击 [Start-DuckyTwister.cmd](Start-DuckyTwister.cmd)，首次按需下载服务依赖。保留服务窗口，按 Ctrl+C 会结束本机服务。启动器只监听 `127.0.0.1:47831`，端口冲突时不会替换其他程序。
2. 普通窗口与隐私窗口分别打开登录页，各注册一个不同昵称。也可将其中一端换成 Windows 客户端，点击左下角「连接服务」。本地地址为 `http://127.0.0.1:47831`。
3. 第一人点击「＋」创建房间，从邀请成员面板复制 12 位邀请码。第二人点「＋」并选择「加入房间」。双方可以边发图片边附文字、点缩略图、搜索消息、引用回复。
4. 手机长按气泡，电脑可通过消息菜单操作。电脑 Enter 发送，Shift+Enter 换行。断线时保留当前草稿，重连后可重试。草稿保留在内存，刷新后丢失。收藏仅在本机，退出登录会清空。
5. 其他成员离开后，房主才能解散房间。解散会删除该房间的消息和图片。账号及聊天记录位于 `server/data/`，与客户端分开。为保护数据，勿公开整个工程或这一目录。

## 客户端与服务端

| 平台 | 产物与要求 |
| --- | --- |
| [Windows x64](clients/windows/README.md) | 当前用户安装器和免安装 ZIP，依赖 .NET Framework 4.8 与 WebView2。内测包未签名 |
| [Android 8+](clients/android/README.md) | 包名 `com.duckytwister.chat.preview`，使用本地内测签名。支持 USB 反向转发联调 |
| [iOS 16+](clients/ios/README.md) | 含 Swift、图标、网页的 Xcode 工程 ZIP。生成签名 IPA 还需要 Mac、Xcode 和开发者签名 |
| [单机服务](ops/README.md) | Node.js、WebSocket、SQLite、sharp 和部署模板。Docker 默认关闭注册，只映射宿主机回环端口 |

首次启动客户端先进入本机示例，点击「预览」或「连接服务」可进入注册与登录。跨网络访问需要经确认后配置 HTTPS/WSS 域名。没有后台离线推送和端到端加密，服务管理者可以读取数据库中的消息及图片。

## 带宽

图片在发送前压缩，默认长边最多 1600 像素，开启「设置 → 省流量」后为 960 像素。服务端重新编码并剥离元数据，单独存储长边最多 360 像素的缩略图。会话先显示缩略图，点击时请求较大版本。服务端不保存用户原文件。支持静态照片和截图，输入格式取决于设备解码能力。

同一张海边示例图的本机测量如下。上传数字为请求体字节数，包含表单字段，下载数字为 WebP 内容字节数。实际结果取决于图像内容和编码器。

| 原始 PNG | 默认上传 | 省流量上传 | 默认缩略图 | 点击后的大图 |
| ---: | ---: | ---: | ---: | ---: |
| 3,176,226 B | 296,531 B | 105,209 B | 16,518 B | 254,060 B |

## 重建与测试

在 `Ducky Twister/` 运行以下命令。前端使用 React 和 Vite，中间服务使用 Node.js、SQLite、WebSocket 及 sharp。浏览器测试需要与 Playwright 匹配的 Chromium、WebKit。

```powershell
npm ci
npm ci --prefix server
npx playwright install chromium webkit
npm test
npm run test:webkit
npm run test:docker
```

`npm test` 包含类型检查、服务端测试、前端构建、双账号浏览器测试及单文件离线体验。`npm run test:docker` 用随机回环端口和独立卷验证容器重建。浏览器测试和容器测试均使用自己的临时数据。

在一个终端运行 `npm start`，在另一个终端生成预览及各端产物。Windows 脚本使用 PowerShell 7。安装器还需要 .NET SDK、NSIS 和 NuGet，Android 需要 JDK 17。iOS 归档脚本仅打包工程。

```powershell
npm run screens
node tools/screens.mjs webkit phone rooms compact tablet phone-light
node tools/review-sheet.mjs
.\clients\windows\build.ps1
.\clients\windows\verify-installer.ps1 -UnicodePath
.\clients\windows\verify-installer.ps1 -UnicodePath -InPlace
.\clients\windows\verify-webview.ps1
python clients/android/build.py
python clients/android/build.py --verify
python clients/ios/scripts/ios_project.py package
python tools/bundle-server.py
.\tests\server-package.ps1
python tools/pack-review.py
```

[Windows](clients/windows/README.md) · [Android](clients/android/README.md) · [iOS](clients/ios/README.md) · [服务配置及容量上限](server/README.md) · [原始配图与生成说明](assets/prompts.md)

审样合集按固定文件清单打包，排除本机账号、服务数据库、签名密钥、客户端缓存和原站文件。`artifacts/SHA256SUMS.txt` 供本地校验。后续构建沿用内测签名时，请保管好 `private/android-signing/`。
