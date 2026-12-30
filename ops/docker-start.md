# Ducky Twister 0.6.0 Beta 109 · Docker 离线部署

已有部署可按 [远程升级与回滚](ops/docker-upgrade.md) 使用 GHCR 数字版本、不可变摘要或已加载的离线镜像升级。升级后使用原私有环境文件里记录的镜像和卷名。

包内含 Linux x86-64 镜像、Compose 定义、Nginx 路由模板和迁移工具。目标机使用 Docker Engine 或 Docker Desktop 的 Linux 容器模式及 Compose v2。加载无需从网络下载 Node 或 npm 依赖。首次启动会创建独立的空数据库。

## 1. 加载镜像

在目标机上校验整个 ZIP 的 SHA256。用 PowerShell 的 `Get-FileHash` 或 Linux 的 `sha256sum` 与随附校验值比对。从可信来源获取文件。在解压后的本目录执行以下命令。已有同名镜像时先与 `image-id.txt` 比较，避免覆盖尚在使用的其他版本。

```sh
docker image load -i image.tar
docker image inspect duckytwister-chat:0.6.0 --format "{{.Id}}"
```

输出的 sha256 标识应与 `image-id.txt` 一致。若需带数据搬迁，**启动新容器前**按 [迁移说明](ops/docker-migration.md) 恢复到全新项目名下的卷。已有原生服务用 seed，已有 Docker 服务用 export、check 和 import。恢复时不要使用原项目名覆盖原卷。

镜像归档同时含有可选的 Tibo 与 X 监听器。默认只启动聊天服务。启用方式见 [独立服务说明](docs/tibo.md)。更新目录为同级 updates，聊天容器只读。首次在空目录部署可运行以下命令，已有目录请保留原清单和历史安装包。缺少清单会报告配置异常。

```sh
mkdir -p updates
test -e updates/latest.json || cp ops/empty-updates.json updates/latest.json
```

## 2. 仅在本机验收空容器

在解压目录下创建仅本人可读的 `private/check.env`，内容如下。此模式关闭邮件及注册，用于本机核实容器和网页加载，不应对外开放。

```ini
DEPLOYMENT_MODE=test
TRUST_PROXY=0
MAIL_MODE=disabled
REGISTRATION=closed
DUCKYTWISTER_PORT=47839
```

```sh
docker compose -p ducky-check --env-file private/check.env up -d --no-build --pull never chat
docker compose -p ducky-check --env-file private/check.env ps
curl -fsS http://127.0.0.1:47839/api/ready
docker compose -p ducky-check --env-file private/check.env down
```

## 3. 正式部署

将 `ops/example.env` 和 `ops/mail.env.example` 的字段合到受保护的 `private/compose.env`。生产配置须启用 production 和受信代理。PUBLIC_ORIGIN 填纯 HTTPS 域名来源，PUBLIC_PATH 填 /ducky 或留空。按需启用注册，邮件模式使用 smtp 并填专用发信授权码。禁止将私有配置写入镜像、仓库或分发包。拥有 Docker 管理权限的人可能查看容器配置。

下列示例使用 ducky-restored 项目名。恢复了其他项目名时应同步修改。新装时可使用全新的项目名。

```sh
docker compose -p ducky-restored --env-file private/compose.env config --quiet
docker compose -p ducky-restored --env-file private/compose.env up -d --no-build --pull never chat
docker compose -p ducky-restored --env-file private/compose.env ps
curl -fsS http://127.0.0.1:47831/api/ready
```

持久卷为 ducky-restored_chatdata，挂载到容器的 /var/lib/duckytwister。账号、会话、图片、语音、表情、头像和聊天记录都在这里。请避免 down -v。更换电脑按 [迁移说明](ops/docker-migration.md) 单独导出私有数据包，严格限制访问和传输。邮件凭据、证书和反代配置单独迁移。

## 4. 对外提供服务

应用仅绑定主机回环端口。若原生服务仍占用 47831，应先使用不同的回环映射端口做隔离演练。切换前停止旧服务写入、保留经过验证的备份并同步最终数据，再切换反代上游。`ops/duckytwister.nginx.conf` 适用于 /ducky 路由，使用前核对映射端口，执行 nginx -t 后再平滑重载。确认 HTTPS、WSS、登录和图片均正常。保持原入口可沿用旧客户端，更换域名需重新构建固定入口的客户端。不要在两个独立数据库间同时接受新消息。
