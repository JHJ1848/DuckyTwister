# Ducky Twister 服务端 · 0.1.0 内测

压缩包中已包含网页、服务程序、依赖锁文件和隔离部署模板。没有生产地址、聊天记录、注册口令或签名材料。当前只在本机验证，公网部署留到样式确认之后。

## Windows 本机联调

使用 Node.js 24。将整个目录解压到当前用户可写的独立位置，双击 `Start-DuckyTwister.cmd`。首次使用时若缺少依赖，会通过 npm 安装到本目录。启动窗口保留期间，浏览器或 Windows 客户端可以连接 `http://127.0.0.1:47831`。已有服务占用同一地址时，启动器仅提示，不会替换它。数据保存在本目录 `server/data` 下。

本地注册策略和口令可放在 `private/server.env`，字段见 `ops/local.env.example`。启动器不会读取云端配置。

在浏览器普通窗口和隐私窗口各注册一个不同昵称。第一人点「＋」创建房间，在房间信息里复制邀请码。第二人点「＋」选择「加入房间」。即使在一台电脑上也可以收发图文。`/?preview` 是独立示例，消息不会写入真实服务。

## 单机容器

从压缩包根目录启动。先将 `ops/example.env` 复制到 `private/cloud.env`。默认只向宿主机的回环地址映射端口，并关闭注册。需要接入新用户时，在私有 `private/cloud.env` 设置 `REGISTRATION=open` 和足够长的随机 `REGISTER_INVITE`。本地直接访问时保持 `PUBLIC_ORIGIN` 为空且 `TRUST_PROXY=0`。不要把填写后的环境文件打包。

```sh
docker compose --env-file private/cloud.env config --quiet
docker compose --env-file private/cloud.env build chat
docker compose --env-file private/cloud.env up -d --no-build
docker compose --env-file private/cloud.env ps
curl -fsS http://127.0.0.1:47831/api/health
```

## 审样通过后的部署准备

1. 选独立 HTTPS 域名，例如 `chat.example.org`。不与个人站共用登录态、磁盘目录或反代路径。`ops/example.env` 提供变量示例，`PUBLIC_ORIGIN` 填最终地址，`TRUST_PROXY=1` 只在受控反向代理覆盖 `X-Real-IP` 后启用。
2. 在独立 HTTPS 虚拟主机中使用 `ops/duckytwister.nginx.conf` 片段。宿主端口若改动，片段要同步调整。云侧对外只需 HTTPS，容器端口保留回环监听。客户端从登录页填写 HTTPS 地址。安装包不内置服务器地址。
3. 分别验证注册口令、两个账号、图文、退出房间、断线恢复和备份。在这些检查完成前，保留本轮本地内测标识和独立包名，正式签名另行管理。
4. 图片由服务端重编码，消息、账号摘要和图片保存在同一个 SQLite 数据库中。单实例、单数据卷。未实现端到端加密，服务管理员能从库中读取消息。默认主库上限 2 GiB，需另留日志、WAL 及备份空间。服务不会自动删除旧消息来腾空间。

## 备份与恢复

停服后复制数据目录中的整个数据库文件组，在不同路径上验证副本。容器使用命名卷 `chatdata`，可以在宿主机运行以下命令备份。应把备份目录放在访问受控的位置，并给每次备份使用不同的目录名。

```sh
docker compose --env-file private/cloud.env stop chat
docker compose --env-file private/cloud.env cp chat:/var/lib/duckytwister ./backup-YYYYMMDD
docker compose --env-file private/cloud.env start chat
```

回退前保留原镜像和数据卷。恢复到新的空数据目录，检查文件属主与运行用户一致，再用隔离的端口验证账号和图片。不要让两个进程同时写入同一数据库，也不要用删除数据卷的方式更新应用。详见 [服务配置](server/README.md)。
