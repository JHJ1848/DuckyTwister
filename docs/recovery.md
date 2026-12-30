# SQLite 备份与恢复

0.4.0 提供基于 Node.js 22.22.1+ 内置 `node:sqlite` 在线备份 API 的恢复工具。启动时会同时检查最低 Node.js 版本和 `DatabaseSync`、`backup()` API 是否存在。工具读写的目标路径必须由操作者明确给出；备份输出和恢复目录不能位于项目仓库内。每份备份包含敏感数据，命令要求加上 `--ack-sensitive-private-location`，表示操作者已确认目标位置受访问控制且不对外公开。

## 数据范围

服务数据库 `duckytwister.sqlite` 保存账号凭据摘要、个人资料、会话摘要、聊天文字、图片缩略图和原图。备份文件可读取这些数据，须按聊天数据保护。应选本机受 ACL 保护的目录或受控的离线存储；不要选 Web 根目录、同步分享目录、公开挂载、仓库、`dist` 或发行包目录。工具能拒绝仓库内的目标，但无法判断仓库外目录的 ACL 或是否被 Web 服务公开，需由操作者确认。

备份只包含 SQLite 数据库，不包含私有运行配置、邮箱服务凭据、签名材料或应用程序文件。主数据库由 SQLite 在线备份 API 从打开的数据库连接生成快照，可在服务运行时包含已提交的 WAL 数据；不要在运行时直接复制 `duckytwister.sqlite` 主文件。快照完成后才提交到指定文件，且已有文件绝不会被覆盖。目标目录必须预先存在。

## 备份与验证

在能访问 `DATA_DIR` 中数据库文件的主机或容器内执行。必须使用绝对路径；源库是 `${DATA_DIR}/duckytwister.sqlite`。替换下面路径为操作者选定的非公开目录：

```powershell
node ops/recovery.mjs backup `
  --database "D:\service-data\duckytwister.sqlite" `
  --to "E:\restricted-backups\duckytwister-20261229.sqlite" `
  --ack-sensitive-private-location

node ops/recovery.mjs check `
  --file "E:\restricted-backups\duckytwister-20261229.sqlite"
```

`backup` 会在目标目录内建立临时快照，运行完整 `PRAGMA integrity_check` 和 `PRAGMA foreign_key_check`，再将新文件发布到指定位置并复核。`check` 单独重新打开备份并再次执行两项检查。损坏、已有目标、仓库内目标或校验错误都会返回非零退出状态。若文件系统不支持硬链接，工具改用排他复制；复制中断时可能留下不完整目标文件，工具不会覆盖或自动删除它。不要使用未通过 `check` 的文件。

请在每次升级前创建有日期或版本标记的新备份并单独验证，保留至少一份与当前可运行版本相匹配的备份。不要把备份文件复制进仓库、压缩包或发布目录。

## 恢复到新目录

恢复不会修改原数据库、备份文件或已有目录。目标目录的父目录必须存在，目标目录本身必须不存在；工具在该位置新建目录并写入 `duckytwister.sqlite`。先验证备份，再执行恢复：

```powershell
node ops/recovery.mjs check `
  --file "E:\restricted-backups\duckytwister-20261229.sqlite"

node ops/recovery.mjs restore `
  --from "E:\restricted-backups\duckytwister-20261229.sqlite" `
  --to-dir "D:\service-data\duckytwister-restored-20261229" `
  --ack-sensitive-private-location
```

恢复完成后工具会再次运行完整性和外键检查。恢复失败时不要把新目录指向应用；旧目录和源备份保持原样。只对确认由本次命令创建的不完整新目录进行后续处置。

## 回滚到旧版

旧版回滚应使用**升级前生成并验证、且与旧版程序匹配的备份**。新版首次启动可能迁移数据库结构，迁移后的库不保证能被旧版读取。回滚步骤：

1. 保留新版本程序、当前 `DATA_DIR`、配置和日志，停止服务，确认旧版实例不会同时运行。
2. 用 `restore` 将升级前备份恢复到一个新的空目录。先运行 `check`，再运行 `restore`；不要把恢复输出指向当前数据目录，也不要覆盖原库。
3. 在旧版运行配置中将 `DATA_DIR` 指向恢复目录。容器部署需把恢复目录映射到容器配置的 `DATA_DIR`，并确认运行用户有读写权限。保留与旧版配套的私有运行配置；恢复工具不会复制配置或 secrets。
4. 只启动一个旧版服务实例。核对登录、会话、文字、图片和数据库完整性后再恢复用户访问。保留新库和升级前备份，直到回滚结果确认。

不要让新旧版本同时写同一数据库。恢复程序不会删除、替换或切换应用当前数据目录；切换由部署操作者通过 `DATA_DIR` 完成。

## 隔离演练

在源码仓库中使用 Node.js 22.22.1+ 运行 `node tests/recovery.mjs`。测试会检查最低版本和 `node:sqlite` 实际 API；只在系统临时目录创建隔离库，保持 SQLite WAL 打开时生成快照，核对图文 BLOB、会话和成员关联，往返恢复到新目录，并验证损坏输入、仓库内目标及已有文件/目录都会被拒绝。测试结束后只清理它自己创建的临时目录，不连接真实数据、服务、容器或设备。
