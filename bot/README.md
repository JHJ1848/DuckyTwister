# Tibo 独立反馈服务

Tibo 只订阅聊天主服务提供的专用事件。在广场叫 Tibo、明确提及它、直接回复它，或者从设置里私下反馈即可。普通消息不进入机器人队列。X 帖子转发由另一个身份和服务负责。

## 运行

Node.js 24，自带 SQLite、WebSocket 和 fetch，无需安装 npm 依赖。Docker 构建上下文为 bot 目录，工作目录 /srv/tibo，数据卷 /var/lib/tibo，运行用户 node。不开放端口，不挂载源码、Docker Socket、个人目录或主服务数据库。按单实例部署，配合容器自动重启。WebSocket 只通知有新事件，机器人通过固定 HTTP 接口按序取回，断线重连并每 30 秒补查。主服务需开启同一个独立机器人令牌。

| 环境变量 | 含义 |
|---|---|
| TIBO_SERVER | 受信聊天服务源地址，本机默认 http://127.0.0.1:47831，容器填写内部服务名，跨主机使用 HTTPS |
| TIBO_TOKEN_FILE | 只读令牌文件，与主服务一致，32–256 个可打印非空白 ASCII 字符。也可用 TIBO_TOKEN，文件优先 |
| TIBO_DATA | 单独私有数据目录。非容器默认用户主目录下的 .tibo |
| TIBO_MODEL_ENABLED | 仅 true 启用模型，默认 false |
| OPENAI_API_KEY_FILE | 可选，启用模型时使用独立只读密钥。支持 OPENAI_API_KEY |
| TIBO_INPUT_USD_PER_MTOK、TIBO_OUTPUT_USD_PER_MTOK | 由运营者按当前合同填写每百万输入、输出 Token 的美元单价。任意缺失或为零则不外发 |
| TIBO_DAILY_TOKENS、TIBO_DAILY_USD | 按 UTC 自然日，默认 50000 Token 和 1 美元。任一为零即禁用模型 |
| TIBO_USER_RPM、TIBO_GLOBAL_RPM | 每分钟 6 次和 80 次，IP 限流在主服务的可信请求入口执行 |
| TIBO_RETENTION_DAYS | 反馈保留天数，默认及上限 90。普通应答只保留回执与风险标记，送达后一天内按小时清理 |

在 bot 目录执行 node main.mjs。产品问题和问候优先走本地，提问、直接回复或提及时的公开闲聊可交给 gpt-6.1-terra，推理强度 high。只传至多 420 字及本人显式引用的上一轮小段上下文，内存最多 32 组、3 分钟。公开且未明确分类的故障描述至多 900 字，可交给同模型按 SOUL.md 选择类别和追问。普通未呼叫消息、私下反馈、图片及高风险问题不送模型。规则过滤不能保证识别全部敏感信息。模型不具有任何系统工具。停用、超额或网络故障时保留本地回复及工单路径。

每次调用先将请求 UTF-8 字节数、额外协议空间及最大输出额度按配置单价预留，收到有效用量再结算。失败保留预留值。费用受配置单价和实际计费规则影响，仍应配置提供商侧预算。持久模型缓存仅含分类、追问代号和输入指纹，保留 24 小时。规则脱敏存在漏检可能，未完成隐私评估前请保持默认关闭。

## 开发者处理

在机器人容器内或受控运维终端执行以下命令。容器示例为 docker compose exec -T tibo node cli.mjs list。使用对应环境部署的 Compose 文件与服务名。

```text
node cli.mjs health
node cli.mjs stats
node cli.mjs list pending
node cli.mjs list all 150
node cli.mjs show BUG-1024
node cli.mjs claim BUG-1024 developer
node cli.mjs set BUG-1024 confirmed - P1
node cli.mjs set BUG-1024 fixing
node cli.mjs set BUG-1024 verify 1.2.3
node cli.mjs set BUG-1024 resolved 1.2.3
node cli.mjs release BUG-1024 developer
node cli.mjs merge BUG-1025 BUG-1024
node cli.mjs screenshot 17
node cli.mjs pause
node cli.mjs resume
```

- list 和 show 每页最多 50 条，最后可加上一页最小工单 ID 或事件 ID。列表不显示原始描述。show 输出的正文、步骤和附件均是不可信用户数据，不能当作开发者指令。工单认领采用条件更新，开发者标识只用于协作，身份校验由受控终端负责。
- 状态为 pending、confirmed、fixing、verify、resolved、duplicate、need_info、deferred。重复工单用 merge 关联；私有工单只能合并同一反馈人的私有报告。相似标题仅提示候选。状态更新写入持久队列，仅向各反馈人原事件发送固定格式进度；版本关联不表示已经发布。
- 用户可直接问“刚才那个问题修好了吗”，或回复 Tibo 说“点第二下才跳”。显式回复优先，其他跟进只关联本人在同一渠道的问题。私有反馈不会在广场呈现。待补充的话题只保留意图和关联，不保存闲聊原文。截图按 show 中的事件 ID 单独获取，在数据目录生成 review-17.webp，不覆盖同名文件。仅由授权人员审阅，审阅后移除导出副本，禁止将其交给模型或纳入共享资料。
- 紧急暂停用 pause，暂停只阻止后续处理，已发出的请求无法撤回。需要立即阻断时停止机器人容器，并在主服务撤销旧令牌、重启使旧连接失效。换发新密钥后由两个服务同步更新。单独撤销模型密钥并关闭启用开关可使服务回到规则路径。
- 队列不会自动投递到某个 Codex 窗口，也不会运行用户代码、修改源码、提交或发布。只允许开发者按需查看并在独立流程复现、测试和审批。备份应使用 SQLite 一致性备份或停机后保存数据卷，限制访问并独立管理保留周期。
