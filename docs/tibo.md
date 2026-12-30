# Tibo 与 X 帖文

普通广场只需要 compose.yaml。Tibo 对话和 X 监听分别启用，互不依赖。离线发行包先加载 image.tar；源码包可以在对应目录构建镜像。默认不接外部模型，不读取 X，不向现有广场发消息。

## 对话

在群聊里叫一声「Tibo，原图怎么发？」或者选中 Tibo 的消息直接回复。会话从本人的公开提问开始，隐私问题请在设置或消息菜单里点「反馈问题」。截图只在主动选择时提交。工单和进度归本人，常规聊天不会送到模型。头像和昵称是产品角色，不能用来证明真人在场。服务端按身份标记判断来源。

## 部署准备

先准备好主服务 private/compose.env。服务间共享的令牌需分别随机生成，至少 32 个字符。下例在部署根目录以 Node 生成文件，不打印值，不覆盖已有文件。只创建所需项。Linux 主机请确保容器 node 用户能读取对应文件，限制其他用户读取。令牌、数据卷、工单和私有环境文件不纳入代码及分发包。

```sh
node -e "const fs=require('node:fs');fs.mkdirSync('private',{recursive:true,mode:448});for(const f of ['tibo_token','x_relay_token'])fs.writeFileSync('private/'+f,require('node:crypto').randomBytes(32).toString('hex'),{mode:384,flag:'wx'})"
```

启用 Tibo 时附加 compose.tibo.yaml。工单保存在 tickets 卷。开发人员按需读取和认领，聊天消息没有部署权限。见 [队列及暂停说明](../bot/README.md)。需要模型时在完成隐私评估和支出审批后再附加 compose.model.yaml，准备 private/openai_api_key 和当前模型的输入输出单价。仅模型容器得到模型密钥。规则回复不依赖此密钥。

## Terra 与更新

- 开启对话需加载 compose.tibo.yaml。启用模型时再加载 compose.model.yaml，指定单价并提供只读项目密钥。精确模型 `gpt-6.1-terra`，high，关闭 Responses 存储。不向模型提供文件、凭据或工具，勿在公开提问中填写隐私。聊天主服务原有反馈事件仍按其保留策略处理。
- 若有独立出站需求，附加 compose.tibo-egress.yaml。仅 Tibo 读取代理设置。应用通过 TLS 连接模型，代理只允许指定模型域名，无宿主端口、管理面板、TUN 或主机网络。临时节点从订阅快照筛选，不保留订阅链接，订阅失效需更换。服务端和代理使用独立密钥。计费保护按 UTC 日，部署值 50,000 tokens 或估算 1 美元，先到即停。仅对当前 Tibo 生效，不限制其他密钥调用。单次模型调用最多等待 9 秒，维护请求最多 25 秒。
- 代理镜像用 ops/mihomo.Dockerfile 构建。准备独立目录，仅放已核验发行摘要、解压后的 Linux amd64 mihomo 可执行文件与系统 ca-certificates.crt，标签 ducky-mihomo:1.19.36。代理配置用 `python3 ops/tibo-nodes.py` 从标准输入读取受信 YAML（依赖 PyYAML），输出重定向至受限暂存文件。仅采集支持的 SS 节点，拒绝订阅脚本及外部控制器。校验后以 UID 65532、0400 权限原子替换 private/tibo-proxy.yaml，再单独重建 tibo-egress。应用密钥按 UID 1000、0400 保存，父目录限制访问。不要将密钥打入镜像或 Compose 日志。
- 首次用已有基础镜像增量更新时，在 bot 目录用 ops/tibo-image.Dockerfile 构建 duckytwister-tibo:0.6.0-terra1。全新部署可直接从 bot/Dockerfile 构建为相同标签。后续更新保持现有项目、卷和全部覆盖文件，升级工具使用 `--overlay tibo --overlay model --overlay tibo-egress`。独立代理镜像需另行导出。迁移除工单数据库外，在暂停更新后另存 tickets 卷中的 active.mjs 和 previous.mjs，目标机复核版本与权限后恢复，禁止公开上传。
- 维护者在已授权的工作站运行 tools/Tibo.cmd，通过本机 private/tibo-admin.json 中的 sshAlias 和 container 连接既有受信 SSH 主机。仅维护者能发起修改。输入自然语言后，模型生成最多 16 条相等或前缀匹配分支。固定编译器生成纯函数，逐条自测、核对基线，再原子替换。读取异常时使用上一版，支持手动回退。只能修改进入闲聊后的快速回复，无法覆盖身份、敏感内容、工单、预算、网关或主服务。没有任意代码执行或远程 shell 工具。普通广场对话无法触发维护。
- 控制台的规则试答不请求模型，不向广场发言。模型连通测试会计费用量。维护入口 `node maintain.mjs status|test|probe|evolve|rollback`，test 和 evolve 从标准输入读取文字。测试仅限合成输入。

## X 监听

1. 从有读取权限的 X 开发者应用取得 Bearer，安全写入 private/x_bearer。无需个人账号密码。仅 x-relay 可以读取它。先用下面的只读操作取得 @thsottiaux 的数字 ID，核对账号归属。源码目录可用 Node 24。离线包用第二种方式，镜像自带程序。
2. 将确认后的数字 ID 填入 private/compose.env 的 X_AUTHOR_ID。首次启用前核对 X API 的费用、内容展示及授权条件。得到广场发布批准后再设置 X_RELAY_ENABLED=1 并加载 compose.x.yaml。下列启动例同时启用两项服务。可按需省略其中一项，管理时沿用相同项目名及文件组合。

```sh
X_BEARER_FILE=private/x_bearer node x-relay/index.mjs --identify
docker run --rm --read-only --mount "type=bind,src=$PWD/private/x_bearer,dst=/run/secrets/x_bearer,readonly" duckytwister-x-relay:0.6.0 --identify

docker compose --env-file private/compose.env -f compose.yaml -f compose.tibo.yaml -f compose.x.yaml up -d --no-build --pull never
```

只调用 [X 账号查询](https://docs.x.com/x-api/users/get-user-by-username) 和 [时间线](https://docs.x.com/x-api/users/get-posts)。默认每 300 秒检查一次，X_INTERVAL_SECONDS 可设置 60 到 86400 秒。首次只定位最新一条，避免刷历史。后续分页按时间从旧到新送达，每轮至多三条，跳过回复和原生转帖。卡片展示自己的正文、账号、原帖时间、原帖入口。超过 1800 字截短，附件留在原帖查看。暂不镜像后续编辑与删除，运营者应按来源变化处理。出现 429 会延迟重试。启动时和每天核验账号，匹配失败暂停。

每次确认后才推进 xcursor 卷内游标。主服务对帖子 ID 唯一约束，超时重试不会重复写入。监听器只能使用独立接口，没有反馈读取权。群消息不能指定新的监听账号、目标地址或触发 X 发布。要暂停，使用相同 Compose 参数执行 stop x-relay；彻底撤销时移除覆盖文件并重建主服务，撤销相应密钥。迁移时保留主数据、tickets、xcursor 和独立更新目录，密钥另行配置。见 [迁移步骤](../ops/docker-migration.md)。

## 语气参考

查阅 [公开存档](https://codexreset.live/tibo/x) 中的 [数字反转](https://x.com/thsottiaux/status/2131494304573215049)、[说明延迟](https://x.com/thsottiaux/status/2127987172976529572) 和 [短句包袱](https://x.com/thsottiaux/status/2115273064481218829)。群聊回复使用原创文案。只有专用来源可以生成带 X 入口的帖子。
