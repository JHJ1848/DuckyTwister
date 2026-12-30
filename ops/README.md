# Ducky Twister 服务端 0.6.0

客户端候选包连接既有云端。完整验证新版功能请在全新目录内使用本机网页及测试账号，不覆盖现有服务。详见 [部署与迁移手册](docs/部署与迁移手册.md)。

本包的 `dist/` 是独立的浏览器网页，按访问地址同源连接 API 和 WebSocket。`local-web/` 是单独构建的本机网页，启动器会验证它没有云端入口。包内没有发信授权码、连接云主机的凭据、签名私钥或实际账号数据。

## 本机验收

使用 Node.js 24，解压到本人可写的新目录。Windows 双击 `Start-DuckyTwister.cmd`，首次启动按锁文件安装服务依赖。其他平台可在解压根目录运行以下命令。

```sh
npm ci --prefix server --omit=dev
node ops/local.mjs
```

打开 [本机注册页](http://127.0.0.1:47831/)。本机启动器只监听回环地址，端口被占用时会停止。用普通窗口和隐私窗口分别注册，默认点击「获取验证码」后双击 `查看验证码.cmd` 或执行 `node ops/inbox.mjs`。验证码 5 分钟内有效。完成资料后可双向发送图文，检查在线名单、右键或长按撤回、刷新和重连。按 Ctrl+C 停服。服务数据位于 `server/data/`。

如需本机覆盖项，参考 `ops/local.env.example` 创建 `private/server.env`。只有明确需要更改投递模式时才创建 `private/mail.env`。本机启动器不读取 `private/cloud.env` 和 `private/qq-mail.env`。本机网页里的账号独立于已交付客户端。详细步骤见 [邮件设置](docs/mail.md)。

## 换主机或更换公网入口

单独复制服务 ZIP 及同名 `.zip.sha256` 文件到目标主机，在 ZIP 所在目录执行 `sha256sum -c "Ducky Twister-server-0.6.0.zip.sha256"`。校验通过后解压。服务 ZIP 已包含生产和本机两份网页，不需要安装应用包或复制构建机上的 `dist/`。

- **保留原域名和路径**时，在新主机配置原 HTTPS 入口、证书及反向代理，验收后再切换上游或 DNS。已安装应用可继续使用原入口。
- **更换域名或路径**时，调整 `PUBLIC_ORIGIN`、`PUBLIC_PATH`、证书和反代，重启后浏览器从新地址进入即可。网页无需重新构建。原生应用仍连接打包时的固定入口。需要兼容旧应用时保留原入口，并优先在原入口背后切换主机。若停用原入口，需用新地址重新构建并分发客户端。
- **保留账号和消息**时，先在独立环境演练恢复。正式切换前暂停写入，按[恢复手册](docs/recovery.md)制作最终快照，安全传输并校验，在新主机恢复到新目录。单独迁移运行参数和邮件凭据，核对服务账号的读写权限。只让一个实例接受写入，避免新旧数据库同时产生消息。新域名的浏览器需重新登录。

## 通过现有 Nginx 提供服务

随包示例使用 HTTPS 站点的 `/ducky/` 子路径。静态页和 API 使用同一入口，WebSocket 使用 `/ducky/ws`。该方法和主站共享浏览器来源，所有同源页面及脚本都必须可信。独立域名也可以使用根路径。此时留空 `PUBLIC_PATH`，删除示例中的前缀跳转，将两个代理匹配位置分别改为 `location = /ws` 和 `location ^~ /`，保留各自的转发目标和请求头设置。

1. 切换前记录当前版本、配置权限、其他站点的访问状态并备份配置和数据库。每个版本使用独立目录。在 `/opt/duckytwister/releases/` 下准备新版本，解包 `server/`、`dist/` 和 `ops/recovery.mjs`，运行 `npm ci --prefix server --omit=dev`。确认 Node 支持内置 SQLite、在线备份及 sharp，建议使用 Node 24。程序文件归管理员所有，服务账号只读。
2. 建立无登录权限的 `duckytwister` 用户和组。将 `/opt/duckytwister/current` 指向验收完成的版本目录。核对 `ops/duckytwister.service` 的 Node 路径。仅使用一个实例，独占数据目录，禁止 Web 服务公开该目录。服务单元固定回环端口 47831、生产模式及受信反代。
3. 在受保护的 `/etc/duckytwister/runtime.env` 写入运行参数。`PUBLIC_ORIGIN` 只填真实 HTTPS 来源，不带路径、账号或查询参数。使用示例路径时将 `PUBLIC_PATH` 设为 `/ducky`，根路径则留空。本包 `dist/build.json` 的渠道须为 `server`、`origin` 为空字符串，版本须与 `server/package.json` 一致。服务仍校验公开 HTTPS 来源。旧版 `candidate` 或 `release` 网页需与配置的完整入口精确匹配，禁止手工修改构建元数据。`DATA_DIR` 指向独立持久目录，例如 `/var/lib/duckytwister/live`。显式设置 `REGISTRATION` 为 `open` 或 `closed`。可用 `REGISTER_INVITE` 限制新注册，不要预留管理员编号。
4. 将专用发件配置置于 `/etc/duckytwister/mail.env`。两份配置均由 root 持有，权限 0600。systemd 通过 `LoadCredential` 将邮件文件只读提供给进程。缺少真实 SMTP 时，只有组合 `REGISTRATION=closed`、`ALLOW_LOGIN_ONLY=1` 和 `MAIL_MODE=disabled` 可以仅供已有账号登录。该模式也无法找回密码或补绑邮箱。
5. 安装 `ops/duckytwister.service` 至系统单元目录，执行 `systemctl daemon-reload` 和 `systemctl enable --now duckytwister`。已运行服务切换版本须按计划重启。先在主机上检查 `/api/health`、`/api/ready`。启用正式发信前可用相同受保护环境和 `VERIFY_MAIL_ONLY=1` 单独运行一次生产入口，完成 SMTP 登录验证即退出。正常服务不得保留该参数。
6. 将 `ops/duckytwister.nginx.conf` 安装为可读的站点片段，仅在预定的 HTTPS server 中包含一次。片段移除前缀、覆盖真实来源地址，转发 WebSocket Upgrade，关闭聊天路径缓存与访问日志。执行 `nginx -t`，通过后再执行 `systemctl reload nginx`。无需公开应用端口或 SMTP 端口。
7. 经公网入口复查首页、健康与就绪、匿名访问受保护资源返回 401、WebSocket 未授权访问被拒，复核原站及受限路由不受影响。真实发信和写入生产数据需另行安排。登录、图文及恢复演练应优先使用独立测试数据。

### 日常维护

- `/api/health` 反映进程和注册、发信配置，`/api/ready` 进一步检查广场、数据库余量与空闲磁盘。健康检查无法证明邮件到达收件箱。每分钟的结构化统计只记聚合计数，重点看 `failed`、`slow`、`alert`、磁盘和连接数。数据库使用达到 85% 或可用空间低于 256 MiB 会提示。默认主库上限 2 GiB，另留 WAL、日志和备份空间。
- 管理员需先正常注册，再由负责人核实账号编号和归属。在私有配置 `MODERATOR_IDS` 中填写现有编号，多个编号用逗号分隔，重启后生效。未指定管理员时，举报仍可提交，需授权后才能处理。
- 更新检查默认没有可下载版本。只有正式构建、Windows 签名及 Android 升级预检通过并经批准后，才可单独部署经验证的只读安装包目录并设置 `UPDATES_DIR`。不把整个 `artifacts/` 或 `private/` 暴露给网页。

可选组件见 [Tibo 和 X](docs/tibo.md)。部署前先按[更新目录说明](docs/updates.md)初始化独立目录。首次在空环境可将 ops/empty-updates.json 复制为 updates/latest.json，已有清单请保留。

## Docker 部署与整机迁移

迁移已有 Docker 服务时，先阅读[镜像与数据卷迁移](ops/docker-migration.md)。服务 ZIP 只带程序、网页及迁移工具。运行 `ops/docker-migrate.py export` 才会单独生成含镜像和聊天数据的私有迁移包。导入后请用新项目名启动已载入的镜像，跳过下方构建步骤。

不与 systemd 服务同时占用一个端口或数据库。按 `ops/example.env` 和 `ops/mail.env.example` 在受限目录准备专用配置，例如 `private/compose.env`。填写匹配的公开入口、受信代理、注册策略、生产模式及邮件配置。Compose 向容器传递环境变量，能查看容器配置的管理员可能读到这些值。不要将展开后的配置输出到日志。

```sh
docker compose --env-file private/compose.env config --quiet
docker compose --env-file private/compose.env build chat
docker compose --env-file private/compose.env up -d --no-build
docker compose --env-file private/compose.env ps
```

宿主机只映射回环地址，容器使用非 root 用户、只读根目录和 `chatdata` 持久卷。修改映射端口时同步检查代理。升级时保留卷，不使用删除卷的命令。

## 备份与回退

按 [恢复手册](docs/recovery.md) 在仓库和 Web 根目录之外制作带日期的新快照，运行 `check` 校验并恢复到独立的新目录。若回退涉及数据迁移，先停止写入，保留新库和故障现场，恢复与旧程序配套的备份并切换 `DATA_DIR`、`current` 和运行配置。恢复后核对账号、图文和权限。切换旧快照会缺少快照之后的消息，需先与负责人确认。只回退反代时恢复站点备份，经 `nginx -t` 通过后再平滑重载。

聊天内容及图片可由数据库管理员读取。应用没有端到端加密。私有配置、签名材料和授权码需单独备份。更多接口与限额见 [服务说明](server/README.md)。
