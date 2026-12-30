# 聊天服务远程升级与恢复

适用于 Linux amd64 上的 Docker Engine 或 Docker Desktop Linux 容器，要求 Compose v2、Python 3.10+、SQLite 3.37+。在运行 Docker 的宿主机、含 `compose.yaml` 的目录执行。Windows 命令可将 `python3` 改为 `python -X utf8`，私有目录换成受限 NTFS 路径。只更新 chat，Tibo 和 X 仍用原有独立镜像。任何镜像首次运行前均须核实发布者与来源。

聊天服务单独升级时，可追加 `--keep-independent` 和实际使用的 `--overlay` 参数。工具只允许保留所选 Compose 配置内、未挂载聊天数据卷的独立服务。仍需停止对聊天入口的写入并保留备份。升级只重建 chat，不修改其他容器或其数据。升级完成后，使用与新版本匹配的工具包与 image-tag.txt 进行后续导出。

## 一次配置

- 继续使用原项目名、私有环境文件、updates 目录和反代。将密钥放在只允许管理员访问的 private 目录，环境文件设为 0600。备份目录须在仓库、发行目录、网站目录和同步盘之外，建议使用加密磁盘，权限 0700。Windows 须另外设置私有 ACL。保留旧镜像所在的离线包和宿主机配置。
- 私有 GHCR 包使用有读取权限的账号登录。将只读凭据通过密码管理器输入 `docker login ghcr.io -u 用户名 --password-stdin`，不要将令牌写入 Compose、镜像、命令行参数或项目文件。公开包无需配置凭据。
- 下文用 `ghcr.io/owner/repo` 代指实际仓库，全小写。数字版本会在拉取后解析为不可变引用。优先从可信发布记录复制完整的 `ghcr.io/owner/repo@sha256:…`，摘要为 64 位小写十六进制。仅支持数字三段版本或完整摘要，不使用 latest。

已有本地服务可直接跳到下一节。全新项目也可以只下载部署文件和镜像。按离线说明准备私有环境文件与 updates，另在环境文件增加一行 `DUCKYTWISTER_IMAGE=ghcr.io/owner/repo@sha256:…`（须替换完整摘要）。首次使用空卷执行以下命令，确认就绪后再接入流量。

```sh
docker compose -p ducky-restored --env-file private/compose.env -f compose.yaml pull chat
docker compose -p ducky-restored --env-file private/compose.env -f compose.yaml up -d --no-build --pull never chat
curl -fsS http://127.0.0.1:47831/api/ready
```

## 快速更新

1. 确认有足够空间并核对兼容性。宿主机至少预留一份数据库快照，Docker 另留临时快照、新卷、镜像及索引空间。禁止并发部署、自动更新容器和自动清理卷。
2. 在反代启用维护模式，排空已有 HTTP 和 WebSocket，阻止直连，停止同项目的其他服务及写入任务。在整个升级及验收期间维持停流。`--maintenance` 表示操作者已执行这些动作，脚本无法替你控制外部入口。可在维护前用 `docker pull` 预热相同摘要的镜像层。
3. 在清洁的 shell 中执行一条命令。使用独立的私有 env 文件，环境变量不要覆盖文件设置。大库可提高 `--timeout` 至 600 秒。

```sh
python3 ops/docker-upgrade.py ghcr.io/owner/repo:0.6.0 --project ducky-restored --env-file private/compose.env --backup-dir /srv/ducky-private/backups --maintenance
```

以摘要升级时直接替换第一个参数。离线更新则先用 `docker image load` 载入可信的不同版本标签，将第一个参数替换为 `--offline duckytwister-chat:0.6.0`。切勿覆盖仍运行的标签。仅需首次离线安装时沿用原来的 `--no-build --pull never` 流程，不用设置任何新增变量。

启用了额外服务时，先用原先完整 Compose 文件组合停止 tibo 或 x-relay，再为升级命令按原顺序添加 `--overlay tibo`、`--overlay model`、`--overlay x` 中实际启用的项，保留本机 secrets 文件。只用标准 Compose 文件，不混入自定义覆盖。验收后再按原组合启动相关服务。

4. 脚本在停写前检查镜像版本、项目、配置、回环端口、独占挂载及旧服务就绪状态，并用具名容器锁避免两个升级脚本同时操作。停止旧容器后制作 SQLite 一致性快照，检查完整性、外键及当前结构，保存 SHA256，并将快照恢复到全新卷。原卷不作升级。脚本原子更新私有文件的 `DUCKYTWISTER_IMAGE` 与 `DUCKYTWISTER_DATA_VOLUME`，完成重建后核验镜像 ID、卷、单实例及两次就绪响应。以后每次启动都要使用同一份更新后的 env 文件，勿重置这两项。不要运行 `down -v`。
5. 退出码为零后确认网页、登录、历史消息、媒体及 WebSocket 正常，再解除维护。完成业务验收并保留独立备份前，不要删除旧卷、旧镜像和备份目录。

## 回滚

备份目录中 `plan.json` 记录新旧卷名、旧镜像 ID 和本地回滚标签，`previous.env` 包含旧配置和凭据，`duckytwister.sqlite` 与 `SHA256SUMS` 是敏感明文快照及摘要。它们不包含 Tibo 工单、X 游标、外部 secrets、反代、安装包目录或完整镜像归档。仍需按迁移文档独立做异机备份。

校验、启动或就绪失败时，脚本以非零状态退出。若已停服，会尝试停止本次候选实例、恢复原配置和原卷并重新检查就绪。失败卷会保留供核查。看到“已恢复旧镜像和原卷”才表示自动恢复已经通过。遇到断电、异常中断或回滚未确认时，保持入口关闭，按下列步骤人工复核。

- 核对计划中的项目、原卷、旧镜像 ID 和回滚标签。用 `docker volume inspect` 确认旧卷确实存在，缺失时不要启动空卷。先停止项目内所有服务，确认两个卷都没有活动容器。保存当前配置及候选库，检查是否已发生新写入。若已放开流量，直接恢复旧卷会丢失后续变更，必须另行同步核对。
- 确认可以恢复时，以受限权限将 `previous.env` 恢复至原 env 路径，核对旧配置和原始 secrets。使用原项目名、原文件组合运行上文的 `up -d --no-build --pull never chat`，核对原卷和 `/api/ready`，再验收业务。若只剩快照，按迁移说明在隔离项目恢复，禁止拿旧镜像直接打开新库。
- 若异常留下 `ducky-upgrade-项目名` 锁容器，确认没有升级进程、该容器未启动且归属正确后才可按精确名称移除。禁止批量清理卷或强制删除正在运行的容器。

## 维护者发布与本地复核

仓库工作流 `.github/workflows/docker-ghcr.yml` 只接受默认分支手工触发。事先配置 ghcr-release 环境审批和分支保护，核对仓库包写权限及包可见性。输入必须与根目录和服务端版本一致。工作流构建通用网页及 Linux amd64 镜像，先做隔离回滚演练，再登录 GHCR 检查版本，拒绝已存在的数字标签，推送成功后在运行摘要中给出固定引用。发布前检查仓库所有权，避免不同发布者并行写同一标签。工作流不会连接部署主机。

本地已有本版镜像时，执行 `python3 ops/docker-upgrade-test.py`。演练使用临时端口、目录和项目，禁用邮件及注册，先验证独立卷切换，随后故意启动失败并校验旧镜像、旧卷、私有配置与就绪状态，最后只清理演练资源。此演练不访问 GHCR。
