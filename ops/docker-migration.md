# Docker 镜像与数据卷迁移

同机滚动到下一版本请看 [远程升级与回滚](docker-upgrade.md)。升级后的活动卷可能带随机后缀，导出工具会核对容器实际挂载及项目标签。用 GHCR 镜像迁移时需使用匹配版本的工具，并确认本地 `duckytwister-chat:版本号` 指向运行镜像 ID。若本地标签不存在，可用 `docker image tag 完整摘要引用 duckytwister-chat:版本号` 补充。已有不同内容的同名标签时先隔离，禁止覆盖。

同一份 **0.6.0 服务 ZIP** 可用于新装或迁移。请先在两台电脑分别解压，在包含 `compose.yaml` 的目录执行命令。以下示例适用于 PowerShell。Linux、macOS 用 `python3` 代替 `python`，把文件路径换成受保护的本机绝对路径。

- 两端需要 Python 3.10+（内置 SQLite 3.37+）、Docker Linux 容器和 Compose v2。先用 `docker context show` 确认连接的是预期主机。两端 CPU 架构应相同，或目标机已支持运行源镜像的架构。无需在宿主机安装 Node.js。
- 使用本版本的标准 Compose 配置。服务名为 `chat`，镜像为 `duckytwister-chat:0.6.0`，命名卷为 `<项目名>_chatdata`。默认迁移聊天服务镜像与该卷中的 SQLite 数据，包括账号、会话、图文、原图、文件、语音、表情、状态偏好、头像、私有反馈及截图。重建容器时重新应用 Compose 的端口、重启和资源限制。容器日志、临时文件、运行时环境变量、证书和宿主机配置均不在包内。仅使用可信的标准镜像，自己写入镜像层的秘密会随镜像传输。
- **迁移 ZIP 未加密，可读取完整聊天记录和账号数据。** 请预先建立仅本人或获授权管理员可访问的目录，优先使用加密磁盘。不要放进仓库、发行包、同步盘、共享目录或 Web 根目录。工具拒绝当前项目内的路径，外部目录权限需由操作者确认。示例中的 `E:\Restricted` 需替换成实际私有目录。建议该目录至少预留两倍镜像归档加两倍数据库大小的空间，Docker 磁盘另留快照和新卷空间。

## 旧版数据库升级与回滚

先保留旧程序、配置和独立快照。新版只在新卷启动，首次打开时增加语音、提及、表情库和状态表与索引，并为历史文字建立 FTS5 三元组索引。大库初次启动需要额外空间和时间。服务就绪后检查账号数、历史消息、原图、语音及引用关系，确认旧登录态仍有效。新版收藏引用随聊天库迁移，未播放标记留在各设备。

若校验失败，停止新服务，恢复原路由并启动旧程序和原卷。不要用旧程序直接打开已升级库。新服务接收写入后，回退到旧快照会缺失后续消息，须先停写、保留新快照并核对差异。

## 首次从非 Docker 服务迁入

如果源机还在直接运行 Node.js，首次迁移请使用本节。后续 Docker 到 Docker 迁移从第 1 节开始。

1. 在源机按 [备份手册](../docs/recovery.md) 使用 `ops/recovery.mjs backup` 生成独立快照并执行 `check`。最终切换前先停止写入。不要直接复制正在运行的主库文件。源机执行 `sha256sum` 或 `Get-FileHash`，记录快照的 SHA256。
2. 将快照单独安全传输至受限目录，目标机解压独立 Docker 部署包，执行 `docker image load -i image.tar`。若有同名镜像请先核实来源，避免覆盖已有版本。
3. 替换路径和哈希后执行下列命令。工具拒绝已有项目、非空卷、校验不符的数据库和带有活动日志的文件。

```powershell
python -X utf8 ops/docker-migrate.py seed --project ducky-restored --file "E:\Restricted\snapshot.sqlite" --sha256 SHA256_FROM_SOURCE --ack-sensitive-private-location
```

恢复完成后从第 3 节启动，保留原服务以便回退。应用包、邮箱授权码、TLS 证书均不写入快照。

## 1. 源机导出

执行 `docker compose ls -a` 核对项目名。以下使用默认名 `duckytwister-chat`。容器必须存在，运行中和已停止都可导出。在线导出只包含快照时已提交的数据。**正式切换前先停止写入**，可执行以下命令停止应用并保留容器和卷，演练时可跳过停止步骤。

```powershell
docker compose -p duckytwister-chat --env-file private/compose.env stop chat
```

```powershell
python -X utf8 ops/docker-migrate.py export --project duckytwister-chat --file "E:\Restricted\move-01.zip" --ack-sensitive-private-location
```

工具在无网络的临时容器中用 SQLite 在线备份 API 生成一致快照，再用 `docker image save` 保存服务镜像。卷中的 WAL 由 SQLite 处理。遇到未知卷文件、镜像与容器不一致、目标已存在或校验失败会停止。成功后记录最后一行的 64 位 SHA256，通过独立可信渠道传给接收人。不要从收到的未知文件本身重新计算并信任该值。

将私有迁移 ZIP 通过安全渠道交给目标机。专用运行配置、发件凭据和证书需另行安全配置。服务 ZIP 可单独复制，**不要将迁移 ZIP 加入发行包**。保留源机和原卷，切换期间避免两端同时接收写入。

### 可选的工单与 X 游标卷

启用了 Tibo 或 X 转发时，按需给 `export` 添加 `--include-tickets` 或 `--include-xcursor`。两个开关可并用，分别包含同一项目的 `tickets` 卷（`feedback.sqlite`）和 `xcursor` 卷（`relay.sqlite`）。不加开关时仍生成原有单卷格式。多卷快照按顺序制作，正式切换前应先停写并停下对应服务，保留容器和卷，避免工单状态与聊天记录错位。

```powershell
python -X utf8 ops/docker-migrate.py export --project duckytwister-chat --include-tickets --include-xcursor --file "E:\Restricted\move-all.zip" --ack-sensitive-private-location
```

下方 `check` 和 `import` 直接使用对应 ZIP 和摘要，自动识别并逐卷校验。多卷包只带聊天服务镜像，Tibo 与 X 转发服务的镜像、配置、凭据需另行准备。恢复后用同一新项目名及对应的 Compose 配置启动服务，核对工单数量、处理进度与转发游标，再切换流量。请勿在新旧主机同时运行转发或工单服务。

## 2. 目标机校验和恢复

将以下 `SHA256_FROM_SOURCE` 换成源机提供的值。离线 `check` 验证整包、内部清单、版本、数据库完整性和外键，不接触 Docker。`import` 会再次校验。即使哈希匹配也只导入可信来源的镜像。

```powershell
python -X utf8 ops/docker-migrate.py check --file "E:\Restricted\move-01.zip" --sha256 SHA256_FROM_SOURCE
python -X utf8 ops/docker-migrate.py import --project ducky-restored --file "E:\Restricted\move-01.zip" --sha256 SHA256_FROM_SOURCE --ack-sensitive-private-location
```

将 `ducky-restored` 换成全新 Compose 项目名并在后续命令中保持一致。工具通过 `docker image load` 装载缺失镜像，已存在相同镜像时复用。若已有同名不同内容的镜像、已有项目容器或目标卷，会拒绝覆盖。导入只写入所选的新卷，默认仅 `ducky-restored_chatdata`，不会自动启动服务。失败可能留下未完成的 ZIP、镜像或卷。保留现场检查，改用新文件名或新项目名重试，切勿让 Compose 启动未完成的卷。

## 3. 目标机启动和验收

参考服务包根目录 README 中的 Docker 部署说明，在目标机准备 `private/compose.env`。核对端口、HTTPS 域名、子路径、注册策略和邮件配置。先隔离外部访问，在确认数据一致前保持单端写入。

```powershell
docker compose -p ducky-restored --env-file private/compose.env config --quiet
docker compose -p ducky-restored --env-file private/compose.env up -d --no-build --pull never chat
docker compose -p ducky-restored --env-file private/compose.env ps
docker volume inspect ducky-restored_chatdata --format "{{.Name}}"
```

确认服务健康、反向代理正常，检查 `/api/ready`，用授权账号核对既有消息、图片和登录状态。保留原公网入口时，已有客户端仍可连接。换域名后网页可使用新入口，固定地址的客户端需重新构建。验收通过后再切换流量。若尚未在目标机写入，可停目标机并恢复源机服务。若目标机已经接收写入，先备份新数据并协调回退，避免遗漏新消息。不要执行 `docker compose down -v`。

## 只传空服务

不需要账号或记录时，无需执行迁移脚本。用下列命令单独传输标准镜像，再配合同版本服务 ZIP 启动全新项目。保存前确认输出文件不存在，载入前确认目标机没有同名镜像冲突。

```powershell
docker image save --output duckytwister-chat-0.6.0.tar duckytwister-chat:0.6.0
docker image load --input duckytwister-chat-0.6.0.tar
```
