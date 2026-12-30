# Ducky Twister 中间服务

一个 Node 进程同时提供 HTTP API、WebSocket 和已构建的 `../dist`。仅使用本地 SQLite 和文件系统，无需对象存储、外部账号系统或额外数据库进程。

## 启动与验证

在本目录使用 Node 24 运行以下命令。用本机网页验收时，请在项目根目录运行 `node ops/local.mjs`，它会选择独立的预览资源。以下 `npm start` 直接启动 API 和 `dist/`，用于检查服务进程。保留 npm 可选依赖，`sharp` 需要与运行平台对应的原生库。

```sh
npm ci
npm test
npm start
```

默认访问 `http://127.0.0.1:47831/api/health`。响应包含 `ok`、投递模式 `emailVerification`（`disabled` / `local` / `smtp`）和注册模式 `registration`，取值为 `open`、`invite` 或 `closed`。前端需在上级目录单独构建，未生成 `dist` 时 API 仍然可用。`node:sqlite` 在部分 Node 版本会输出实验性提示。测试监听临时回环端口并创建临时数据库，结束后清理，不使用生产环境变量。

## 配置

启动前通过环境变量传入配置。非生产模式还可在 `private/server.env` 设置注册模式、注册口令、管理员编号和容量，环境变量优先。生产模式不读取仓库下的私有文件。systemd 使用独立的 `EnvironmentFile` 和 `LoadCredential`，后者提供名为 `mail.env` 的发信配置。Compose 也可通过受保护的环境文件显式设置运行参数。

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `HOST` / `PORT` | `127.0.0.1` / `47831` | 直接提供 HTTP。容器内可设 `0.0.0.0`，只向受控反代开放端口 |
| `DEPLOYMENT_MODE` | 根据 `NODE_ENV` 推断 | 支持 `local`、`test` 和 `production`。本机模式只能监听回环地址，测试模式必须关闭发信 |
| `PUBLIC_ORIGIN` | 空 | 生产环境填实际的公开 HTTPS 来源，不带路径、账号和参数。不接受 IP、保留示例域名或本机域名 |
| `PUBLIC_PATH` | 空 | 生产环境填 `/ducky` 或留空。前者要求反向代理移除前缀 |
| `ALLOW_LOGIN_ONLY` | `0` | 生产需 SMTP。设为 `1` 且明确关闭注册、禁用发信时才允许无邮件登录模式 |
| `UPDATES_DIR` | 空 | 由管理员部署的专用只读绝对路径。留空表示没有可下载更新 |
| `TRUST_PROXY` | `0` | 仅在入口完全受控且反代覆盖写入 `X-Real-IP` 时设 `1`，用于按真实来源限流。始终忽略 `X-Forwarded-For` |
| `DATA_DIR` | 本目录下 `data` | 生产建议挂载独占、持久化的绝对路径。相对路径按进程工作目录解析 |
| `MAX_DB_MIB` | `2048` | SQLite 主库大小上限，至少 1 MiB。已有库无法靠调低配置缩小。另需预留 WAL 和备份空间 |
| `REGISTRATION` | `open` | 设为 `closed` 禁止新注册，已有账号仍可登录 |
| `REGISTER_INVITE` | 空 | 非空时新用户注册需提供相同的 `invite`。旧账号补资料无需注册口令 |
| `MODERATOR_IDS` | 空 | 逗号分隔的已注册账号编号。默认无管理员。修改后需重启，切勿预留未来编号 |

生产入口要求 `TRUST_PROXY=1`、明确的注册策略和有效的公开来源。独立镜像使用同版本 `server` 渠道且 `origin` 为空，浏览器同源访问。候选和正式客户端仍按配置的固定入口构建。通过 HTTPS 和 WSS 访问，反代将 `/ducky/api/me` 转给 `/api/me`，将 `/ducky/ws` 转给 `/ws`。透传 WebSocket Upgrade，空闲超时建议 75 秒以上，上传请求体上限至少 5 MiB。请在入口限制连接数、流量和请求大小，不记录请求正文或 Authorization。原生壳额外允许 `https://localhost`、`https://app.duckytwister.local` 和 `duckytwister://localhost`。不要把同一来源分给不可信页面。

## 健康检查和安装包更新

- `GET /api/health` 返回注册和发信模式。它不尝试登录邮箱。`GET /api/ready` 检查广场、剩余空间和主库上限，失败返回 503。生产入口每分钟只输出一次聚合运行指标，不包含请求正文、令牌、地址和用户标识。
- `GET /api/updates/windows` 和 `GET /api/updates/android` 返回 `{update:null}` 或版本、字节数及 SHA-256。仅提供清单内的同源文件，例如 `/api/updates/windows/0.4.0.exe`。清单、文件大小或散列错误会阻止启动。运行中文件身份发生变化时拒绝下载。更新目录必须只读，准备新版本后再切换并重启。

## 注册与广场

`POST /api/registration/email-code` 仅接受 JSON 字段 `email` 与可选的 `invite`。处理成功返回 202，包含有效秒数和重试秒数。接口不提供邮件正文、验证码或邮箱是否存在的信息。详情见 [发件配置](../docs/mail.md)。直接启动 `server/main.js` 时缺少配置默认关闭投递，单机 `ops/local.mjs` 默认投递到本机私有目录。

`POST /api/register` 需要 `name`、`password`、`email`、`code`、`avatar` 和 `gender`，按需附加 `invite`、`avatarData`。公开昵称经 NFKC 规范化后须为 2 至 20 个字符，不能包含 @，忽略大小写查重。密码为 8 至 128 个字符。邮箱按小写 ASCII 处理，验证码为 6 位字符串，仅单次有效，重启后失效。登录沿用 `POST /api/login`，字段 `name` 可以填昵称或已验证邮箱。数据库使用邮箱摘要匹配账号。

注册、登录、`GET /api/me` 和 `PATCH /api/me` 返回的本人资料包含 `id`、`name`、`avatar`、`avatarVersion`、`gender`、`needsEmail`、`moderator` 和 `mutedUntil`。禁言结束时间为毫秒时间戳，未禁言时为 null。性别可选 `male`、`female`、`private`（保密）。只有本人能读取性别和绑定状态。对其他用户只发送前四项，旧邮箱昵称显示为“用户”加编号。

- 旧账号仍可登录。若 `gender` 为空、`needsEmail` 为真或昵称含 @，可管理自身账号和设备、绑定邮箱及补全个人资料。访问其他登录态接口返回 403 `PROFILE_REQUIRED`，WebSocket 拒绝认证并关闭，代码为 4403。
- 仅未绑定邮箱的登录用户可以向 `POST /api/me/email-code` 提交 `{"email":"..."}`。返回格式和频率限制与注册发码一致，关闭注册或启用注册口令时仍可使用。将 `email` 和 `code` 与待补资料一并提交至 `PATCH /api/me`。旧昵称是邮箱时还要提供新的公开昵称。
- `PATCH /api/me` 允许更新昵称、性别和头像。系统头像 `avatar` 为 0 至 35 的整数。自选头像使用 `avatarData`，格式为 `data:image/jpeg;base64,...`，原 JPEG 最多 256 KiB、宽高各不超过 1024 像素。服务端处理方向、裁剪并转为 192 × 192 WebP，去除元数据。省略此字段保留原自选头像，传空字符串可恢复系统头像。自选头像的 `avatarVersion` 为随机版本标识，更新后重新鉴权读取 `GET /api/users/:id/avatar`，系统头像的版本为 null。公开资料变更向未屏蔽该用户的在线终端广播 `{type:"profile",user}`。
- `GET /api/rooms` 只返回唯一的系统广场，标记为 `isPlaza: true`。以返回的编号为准。旧私房、消息和图片保留在库中，无法通过 API 访问。创建、加入、改码、退出和解散均拒绝。
- `GET /api/rooms/:roomId` 附带在线名单 `members`，按通过认证的 WebSocket 账号去重并在内存缓存。首个终端上线、最后一个终端离线时立即更新缓存，短时间内的变化合并发送 `{type:"presence",roomId,onlineCount}`。人数不变也可能有人员更替，名单打开时应据此刷新。服务端每 25 秒检查一次心跳。

## 密码、设备与账号注销

- 找回密码先向 `POST /api/password/email-code` 提交 `{"email":"..."}`。已配置邮件服务且未触发限额时，格式有效的请求统一返回 202。只有已绑定的邮箱会收到邮件。发信失败时作废验证码并保留同样的冷却响应，避免公开接口暴露账号是否存在。未启用邮件时统一返回 503。
- `POST /api/password/reset` 接受 `email`、`code`、新 `password`，成功后撤销全部令牌。注册、绑定和找回码按用途隔离，5 分钟有效，同用途 60 秒内不能重发，错误 5 次、重发或服务重启后失效。绑定码还校验账号，找回码还校验密码版本。不同用途共享按邮箱、来源及全局的发信限额。
- `POST /api/me/password` 提交 `currentPassword` 和新 `password`。验证通过后只保留当前令牌。修改密码和注销账号共用每账号每分钟 8 次的验证限额。
- `GET /api/me/sessions` 返回本人有效设备列表 `sessions`，包含随机公开编号 `id`、`current`、设备分类 `device`、`createdAt` 和 `expiresAt`。设备名只按请求头归类，不能作为身份凭据。旧会话首次查询时分配编号，创建时间为 null。用 `DELETE /api/me/sessions/:id` 撤销指定会话，或用 `DELETE /api/me/sessions` 撤销其他全部会话。撤销后对应 WebSocket 以 4401 关闭。
- **注销账号不可恢复。** `DELETE /api/me` 需提交 `{"password":"当前密码","confirm":"DELETE"}`。验证后撤销全部令牌，清除邮箱绑定、密码摘要、昵称、性别、头像、本人消息正文与图片、屏蔽和关联举报。为保持历史引用有效，原账号编号及消息占位保留，显示为“已注销用户”和撤回提示，其他人的独立回复继续保留。客户端收到 `{type:"accountDeleted",userId}` 时应清除相应缓存并刷新历史。此操作不能清除他人已保存的副本、既有备份和未回收的日志。

## 屏蔽、举报与管理员操作

- `GET /api/me/blocks` 返回 `{users}`。对 `/api/me/blocks/:userId` 使用 POST 屏蔽，DELETE 取消，每账号最多 1000 人。屏蔽是单向的，会过滤对方在历史、搜索、图片、收藏编号查询、在线名单、实时通知和他人引用中的内容。本人所有在线设备收到 `{type:"blocks"}` 后应刷新名单、消息及收藏。被屏蔽者仍能查看你发布的公共消息。
- 用 `POST /api/rooms/:roomId/messages/:id/report` 提交 `reason`，限 2 至 200 字符。只能举报本人可见且未撤回的他人消息。每个账号对同一消息只能举报一次。管理员收到 `{type:"reports"}` 后刷新列表。
- 只有服务启动时配置的现有管理员可使用 `/api/moderation/` 下的接口。直接调用服务工厂时传入 `moderatorIds: [数字编号]`。无效或未注册编号会阻止启动，已注销账号只告警并跳过。客户端注册或编辑时无法自授管理员。
- `GET /api/moderation/reports` 返回最近 100 条可见的待处理举报，不包含举报人。向 `POST /api/moderation/reports/:id` 提交 `action`，可选 `dismiss`、`remove`、`mute` 或 `remove_mute`。禁言还需提供整数 `minutes`，范围为 1 至 10080。移除消息会清理原文及图片并广播撤回。禁言期间不能发消息，发言请求返回 403 `MUTED`。
- `GET /api/moderation/mutes` 列出有效禁言，`DELETE /api/moderation/mutes/:userId` 提前解除。本人在线终端会收到 `{type:"mute",mutedUntil}`。`GET /api/moderation/actions` 返回最近 100 条操作记录，仅包含编号、动作及时间，不包含举报理由、举报人或消息正文。
- 防刷按账号跨设备生效。2 秒内最多 12 条，20 秒内相同图片或规范化后至少 4 个字符的相同文字最多 2 条。触发时返回 429 `SPAM` 和 `Retry-After`。以已写入的消息计数，相同发送编号的重试优先返回既有结果。

## 数据与操作

- 注册或登录默认给每台设备独立的 30 天令牌。请求携带 `remember: false` 时令牌最长有效 12 小时，客户端仅在内存中保留登录态，页面离开时尝试撤销令牌。HTTP 用 `Authorization: Bearer ...`，WebSocket 连接 `/ws` 后 7 秒内先发 `{"type":"auth","token":"..."}`，认证失效关闭码为 `4401`。退出登录会撤销本令牌并断开它的连接。
- 图片输入支持静态 JPEG、PNG、WebP，最多 4 MiB、2000 万像素。服务器转为限制长边 1600 和 360 像素的两份 WebP，不保留原文件。历史默认 40 条、最多 80 条，`before` 查旧消息，`after` 补拉新消息，配合 `more` 继续翻页。重复发送使用同一 UUID `clientId`，仅在同一用户和广场内去重。若发送确认丢失，使用 `GET /api/rooms/:roomId/messages?clientId=UUID` 单独查询本人发送结果，返回 `{messages,more:false}`。结果为空时可用相同编号重试，切勿为同一次发送生成新编号。
- 只有作者能调用 `POST /api/rooms/:roomId/messages/:id/recall`，无时间限制。事务内清空正文、引用关系和图片信息，删除缩略图与大图，返回 `{message}`。第一次撤回向在线终端广播 `{type:"recall",message}`。撤回消息及指向它的引用带 `recalled: true`，保留编号和作者，重复发送相同 `clientId` 不能恢复内容。
- `GET /api/rooms/:roomId/messages?ids=1,2,3` 用于重连和刷新收藏，只接受单个 `ids` 参数，每次 1 至 100 个编号，返回升序去重后的 `{messages,more:false}`。客户端须同步清理已撤回内容。撤回无法清除其他人先前另存的副本、已有备份或尚未回收的 SQLite 日志。
- 单进程限制每 IP 每分钟 30 次登录及注册，每用户每分钟 120 次发言、15 次图片发送、12 次资料更新。WebSocket 总连接上限 512，每账号最多 12 条。返回 429 时稍后重试，返回 507 时检查磁盘和数据库额度。
- 数据库 `duckytwister.sqlite` 包含账号凭据摘要、资料和头像、会话摘要、明文消息及图片。无端到端加密。请保护目录与备份权限。仅运行一个服务实例，不要让多个副本共享 SQLite。首次升级时自动迁移用户表并增加消息撤回标记，升级前请备份并预留迁移空间。备份时先停止服务并复制整个数据目录，或使用 SQLite 在线备份功能，运行时不要单独复制主文件。恢复时先停机，使用独立空目录恢复整套文件并校验，再切换 `DATA_DIR` 启动。
- 演示脚本可从 `app.js` 导入 `createDuckyTwister`，传入独立的 `{ dataDir }`，再调用 `await app.listen(0)` 获取本机随机端口的 URL。完成后调用 `await app.close()`。表定义见 `schema.sql`。不提供远程写库或初始化测试数据的接口。


## R4 协议补充

认证后 ready 的 imV3 表示支持状态与贴纸。GET/PATCH /api/me/presence 读取或修改账号状态和独立的 dnd 标记。在线人数按账号去重，非正常断线有 3 秒缓冲。activity 只报活跃情况，服务端仍使用连接心跳决定在线。

GET /api/me/stickers 读取当前账号个人库。POST 使用图片文件或可访问的消息 ID 新增。PATCH 更新名称、关键词、顺序、置顶或批量删除。仅通过鉴权读取缩略图和原图，历史消息按消息权限取图。每人最多 300 项，单文件不超过 4 MiB，最多 120 帧，总解码像素不超过 3200 万。贴纸、语音、账号偏好与消息同库备份。
