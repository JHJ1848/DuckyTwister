# Ducky Twister 中间服务

一个 Node 进程同时提供 HTTP API、WebSocket 和已构建的 `../dist`。仅使用本地 SQLite 和文件系统，无需对象存储、外部账号系统或额外数据库进程。

## 启动与验证

在本目录使用 Node 24 运行以下命令。保留 npm 可选依赖，`sharp` 需要与运行平台对应的原生库。

```sh
npm ci
npm test
npm start
```

默认访问 `http://127.0.0.1:47831/api/health`。响应包含 `ok` 和注册模式 `registration`，取值为 `open`、`invite` 或 `closed`。前端需在上级目录单独构建，未生成 `dist` 时 API 仍然可用。`node:sqlite` 在部分 Node 版本会输出实验性提示。测试监听临时回环端口并创建临时数据库，结束后清理，不使用生产环境变量。

## 配置

启动前通过环境变量传入配置。注册模式、注册口令和容量也可在 `private/server.env` 设置，环境变量优先。云端配置只通过 Compose 显式传入。

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `HOST` / `PORT` | `127.0.0.1` / `47831` | 直接提供 HTTP。容器内可设 `0.0.0.0`，只向受控反代开放端口 |
| `PUBLIC_ORIGIN` | 空 | 填写外部公开 URL，例如 `https://chat.example.org/duckytwister/`。有路径时仅比较协议、主机和端口。空值按直连 HTTP Host 匹配 |
| `TRUST_PROXY` | `0` | 仅在入口完全受控且反代覆盖写入 `X-Real-IP` 时设 `1`，用于按真实来源限流。始终忽略 `X-Forwarded-For` |
| `DATA_DIR` | 本目录下 `data` | 生产建议挂载独占、持久化的绝对路径。相对路径按进程工作目录解析 |
| `MAX_DB_MIB` | `2048` | SQLite 主库大小上限，至少 1 MiB。已有库无法靠调低配置缩小。另需预留 WAL 和备份空间 |
| `REGISTRATION` | `open` | 设为 `closed` 禁止新注册，已有账号仍可登录 |
| `REGISTER_INVITE` | 空 | 非空时注册需提供相同的 `invite`。和各房间的邀请码相互独立 |

公网使用 HTTPS 和 WSS，设置注册口令或关闭注册。公开路径以斜线结尾，反代先去掉路径前缀，例如将 `/duckytwister/api/me` 转给 `/api/me`，将 `/duckytwister/ws` 转给 `/ws`。透传 WebSocket Upgrade，空闲超时建议 75 秒以上，上传请求体上限至少 5 MiB。请在入口限制连接数、流量和请求大小，不记录请求正文或 Authorization。原生壳额外允许 `https://localhost`、`https://app.duckytwister.local` 和 `duckytwister://localhost`。不要把同一来源分给不可信页面。

## 数据与操作

- 账号名同时用作昵称。登录后每台设备独立取得 30 天令牌。HTTP 用 `Authorization: Bearer ...`，WebSocket 连接 `/ws` 后 7 秒内先发 `{"type":"auth","token":"..."}`，认证失效关闭码为 `4401`。注销会撤销本令牌并断开它的连接。
- 只有成员能读取房间、历史、原图预览和缩略图。房间邀请码可重复使用，成员退出后仍可能持旧码重新加入。房主可以更换邀请码，已有成员保持不变。最后一位房主退出会删除房间及其历史和图片。
- 图片输入支持静态 JPEG、PNG、WebP，最多 4 MiB、2000 万像素。服务器转为限制长边 1600 和 360 像素的两份 WebP，不保留原文件。历史默认 40 条、最多 80 条，`before` 查旧消息，`after` 补拉新消息，配合 `more` 继续翻页。重复发送使用同一 UUID `clientId`，仅在同一用户和房间内去重。
- 单进程限制每 IP 每分钟 30 次登录及注册，每用户每分钟 120 次发言、15 次图片发送。每人最多 64 个房间，每个房间最多 100 人。返回 429 时稍后重试，返回 507 时检查磁盘和数据库额度。
- 数据库 `duckytwister.sqlite` 包含账号凭据摘要、邀请码、会话摘要、明文消息和图片。无端到端加密。请保护目录与备份权限。仅运行一个服务实例，不要让多个副本共享 SQLite。备份时先停止服务并复制整个数据目录，或使用 SQLite 在线备份功能，运行时不要单独复制主文件。恢复时先停机，使用独立空目录恢复整套文件并校验，再切换 `DATA_DIR` 启动。
- 演示脚本可从 `app.js` 导入 `createDuckyTwister`，传入独立的 `{ dataDir }`，再调用 `await app.listen(0)` 获取本机随机端口的 URL。完成后调用 `await app.close()`。表定义见 `schema.sql`。不提供远程写库或初始化测试数据的接口。
