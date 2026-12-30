# Ducky Twister 版本分发与回退

## 0.6.0 Beta 109

本次以[兼容与强更操作手册](compat-admin.md)为准。检查 /api/compatibility、分平台的 /api/updates 和 WebSocket 协商，保留升级通道。先在测试渠道核实签名、下载、安装和回读，再启用最低构建。撤包和禁用已安装构建是两个操作。108 缺少新版本身份及拦截页，应先提供过渡安装渠道。109 工程支持上述策略，本地候选未对外发布，Windows 无正式签名。以下保留历史过渡与分发操作。

## 0.6.0 Beta 107 过渡候选

本地包在 `artifacts/transition-107/`。旧版本无法凭空发现新仓库入口，旧域名下线前应通过旧服务或可信渠道交付一次过渡包。手动升级时保持应用身份与签名一致。Windows 候选没有 Authenticode，不能走自动安装。Android 仍需在系统界面确认。

- 登录页品牌旁的刷新按钮、恢复会话失败页及设置页都能检查更新。原生客户端读取 GitHub Releases 频道 `ducky-{track}` 的正文，不拉取分支源码。按[签名清单流程](github-feed.md)先准备平台附件，再签发频道清单。频道和正式版标签分开。签名不隐藏内容，不能上传私有信息。
- 启动时重新验证本地缓存。正常情况每六小时刷新地址，旧入口探活失败时提前检查。主地址探活失败且备用正常时启动到备用。服务请求使用原有 HTTPS 和 WebSocket 协议。检查期间获取的新地址下次启动生效，以免把尚在发送的消息切换到另一个服务器。跨地址会话需重新登录，勿在未送达前切换。
- 清单为完整快照。迁移后每次签发都要保留新地址，空地址列表会使用该版本内置地址。地址有效期不超过 90 天，按期续签。使用过动态端点且清单已过期时，客户端不能在无法核实新地址时继续登录。旧登录令牌不交给新域名。
- 网络失败优先使用仍有效的已验清单。没有动态配置时可使用原服务的兼容版本检查。签名错误、回放旧序列等异常会阻断该次检查。下载须由用户点击，正式包需满足平台签名条件。
- [升级工具与回滚条件](../ops/docker-upgrade.md)。本轮本机使用不同镜像做停写、切卷和故障回滚，实际仓库分发和生产切换未执行。

## 历史记录 · 0.5.0

本轮开发版本为 0.5.0，内部构建 105，分发渠道 Beta。该编号不代表已发布。没有向公网发送请求、复制安装包或修改线上指针。

## 为什么旧版检查不出更新

旧客户端进入页面后还要再点检查按钮。Windows 和 Android 请求各自的 /api/updates/ 路由。旧服务没有配置 UPDATES_DIR 或清单没有该平台条目时都会返回 {"update":null}，旧界面将空响应与最新版本合并展示。它只比较三段版本号，即使清单存在，也无法识别同为 0.4.0 的不同修订。

此前的发布脚本要求正式 release 构建、有效 Windows 签名及 Android 预检。候选包、未签名包无法自动成为更新资源。旧服务只在进程启动时读取清单。仅从用户反馈中的空响应无法断言实际云端目录、签名、挂载或代理的状态。本轮没有核查真实主机。

## 版本源和发现协议

- release.json 管理产品版本 version、全局递增的 build、渠道 track 和 notes。产品版本要与 package.json 及原生项目一致。对 0.5.x 以后的产品版本升级需同步修改各项目固定的版本与资源名称。构建号范围 1 至 65535，Windows 文件版本四段，Android versionCode 使用同一个数字。
- 网页 build.json 有 version、build、track、channel、origin 五个字段。channel 为 preview、candidate、release 或 server，表示构建环境，与分发渠道无关。服务端同源网页和本机预览不带远端地址。
- Windows 和 Android 原生应用登录后最多每天自动检查一次公开清单。打开「版本与更新」立即检查，手动重试不受提醒周期限制。只发版本元数据，不发会话令牌。只有用户明确触发才进入原生下载。本机预览不能执行安装。
- 查询示例为 GET /api/updates/windows?track=beta&version=0.5.0&build=105。Android 将平台段替换为 android。stable、beta、dev 严格分离，渠道选择来自客户端构建。公开渠道不是访问控制，不能把私密内测内容放入可公开读取的 Dev 目录。
- 可升级条件为产品版本不低于已装版本，且内部构建号严格增加。旧客户端省略查询参数，返回原始 {update} 结构并支持 /api/updates/windows/0.5.0.exe 等版本别名。新版仅提供已激活构建的固定路径，如 /api/updates/windows/beta/0.5.0.106.exe。安装包的地址不能由聊天内容或清单任意指定。
- 旧请求默认取 Stable。经批准且已确认旧版用户属于内测群体时，可单独指定 --legacy-beta 将无参数请求指向 Beta，下次执行变更时用 --legacy-stable 还原。旧客户端至少需要一次三段版本号上升，例如从 0.4.0 升至 0.5.0。旧客户端不发送渠道、构建号，无法再细分。首次升级依旧通过原有的浏览器下载与系统签名确认完成。

|状态|检查与处理|
|---|---|
|available|返回真实版本、构建号、渠道、UTC 发布时间、更新说明、字节数和 SHA-256|
|current|当前渠道没有更高且可升级的构建|
|empty|当前平台未发布、已撤回或该渠道尚未启用|
|disabled|服务端没有配置更新目录|
|legacy 或旧格式|旧服务无法证明当前构建已是最新，提示协议受限|
|503 UPDATE_MISSING|目录或 latest.json 缺失，检查挂载和绝对路径|
|503 UPDATE_INVALID|清单格式、文件、权限或完整性异常，拒绝下载|
|404|下载目标未激活、路径不匹配或已经撤销|
|连接异常|单独提示网络或更新服务不可用，可手动重试|

## 生成待审包

发布密钥、证书、脚本和实际服务地址只放在受限配置中。Windows 需要 PowerShell 7、原生构建环境和批准的企业签名脚本，Android 使用现有应用签名身份。WindowsSignerSha256 是经批准的签名证书 DER 字节的 SHA-256 指纹，应由受信配置提供，不可从待验包中临时提取后直接信任。

以下是将来获得构建权限和签名材料后的命令模板。默认先保留一个新构建号，再构建正式网页、Windows 和 Android。失败会消耗编号。如 105 已为本次构建保留且从未分发，可明确使用 -UseReservedBuild。构建脚本不会操作服务器。

```powershell
./tools/release-build.ps1 -Track beta -Destination $NewBundleDirectory -SigningScript $PrivateSigner -WindowsSignerSha256 $ApprovedCertificateHash
```

可对已有正式产物单独执行 tools/prepare-updates.ps1，参数为 -Destination 和 -WindowsSignerSha256。检查桌面程序、安装辅助程序和安装器的 Authenticode 及证书指纹，安装器四段版本、网页元数据、Android 包身份、签名连续性和嵌入资源。只有全部通过才生成独立目录，包含两个不可执行于服务端的分发文件和 bundle.json。保存构建端单独输出的 bundle.json SHA-256，经可信审批记录传递，不信任上传目录自带的摘要。

## 运维操作与原子切换

更新目录独立于数据库卷、静态网页和代码。宿主机上只授予发布操作员写入权限，容器以只读方式挂入 UPDATES_DIR。整目录挂载，不能只绑定单个 latest.json 文件。初次无包的有效清单为以下内容。

```json
{"schema":2,"legacyTrack":"stable","tracks":{},"revoked":[]}
```

操作工具只读写指定的文件系统，不内置远程主机、SSH 或发布凭据。可在受控构建节点上传到已挂载的独立文件系统，或从受信传输目录在目标主机执行。脚本使用 Node 24，不需要 npm 依赖。以下示例中的 STORE、BUNDLE 和 EXPECTED 由操作员在外部设置，STORE 与 BUNDLE 为绝对路径。命令分步列出，只有经明确授权后才能修改真实更新目录。

```sh
# 仅在新建空目录时初始化，已随包提供初始清单时跳过
node tools/release-store.mjs init --root "$STORE"

# 验证当前指针与关联文件
node tools/release-store.mjs inspect --root "$STORE"

# 示例为接收已通过签名预检的第 106 号构建。此操作不会切换清单
node tools/release-store.mjs receive --root "$STORE" --bundle "$BUNDLE" --sha256 "$EXPECTED" --track beta --build 106

# 审批通过后，单独切换已接收的构建
node tools/release-store.mjs activate --root "$STORE" --track beta --build 106 --approve activate:beta-106
```

receive 检查构建端摘要和双端文件，先复制到独立临时文件，再校验并保留历史记录。activate 再次核验两端文件，通过同一目录内的临时文件重命名切换 latest.json。清单每次请求重新读取，文件摘要按文件身份和版本缓存。切换无需重启聊天服务。旧文件不会被自动删除，未激活的路径无法通过更新接口下载。操作锁只允许一个写入者。异常退出留下 .release.lock 时由操作员核实没有写入任务后再处理。

灰度字段 rollout 只接受 0 或 100。分群策略尚未上线，其他比例会被拒绝，避免误发全量。工具只在激活时生成 100。分发与升级审批取决于文件系统权限和发布流程，--approve 用于核对操作与版本，不能代替权限控制。

## 回滚与撤销

以下操作互相独立。回退要求目标已经获批、尚未撤销且比当前构建早。撤销时若该构建仍在分发，将从最新清单移除，同时拒绝再激活该构建。两个操作均只改变将来的分发结果，不强制已升级客户端降级，不能撤回客户端已保存的文件。已安装客户端如需修复，应发布构建号更高的修复包。

```sh
# 假设 105 已经发布并保留
node tools/release-store.mjs rollback --root "$STORE" --track beta --build 105 --approve rollback:beta-105

# 撤销存在问题的 106
node tools/release-store.mjs withdraw --root "$STORE" --track beta --build 106 --approve withdraw:beta-106
```

## 下载与安装边界

- 客户端仅向构建时绑定的 HTTPS 服务发起原生更新。原生再次查询最新清单，要求渠道、版本、构建、大小、SHA-256 全部一致，限制单包 256 MiB，禁用跳转。下载、验证、安装确认和失败各有独立状态。
- Windows 校验当前程序与新安装器的可信签名及签名者一致性。未签名旧版没有可信的自动更新身份，需手动确认发布者，不能自动执行安装包。安装版更新沿用当前安装目录与安装身份。便携版不承诺原地安装。Android 额外检查应用 ID、versionCode 和原签名，安装由系统确认。
- 网页端按同源 build.json 检查，iOS 仍提示通过原安装渠道获取更新。Windows、Android 真实签名安装、设备冲突及应用恢复需要对应正式产物和系统条件验证。

## 本轮验证边界

在隔离目录和本地回环服务以无执行内容的测试文件验证接收、同版本 105 至 106、跨渠道隔离、旧入口、下载字节、修改后拒绝、切换 107、回滚 106 和撤销。现有部署测试通过。Chromium 本机预览分别模拟 Windows 和 Android 界面，实际捕获到两个平台携带 beta、0.5.0、105 的清单请求。已验证空渠道切换到可用构建、预览环境不提供安装操作及窄屏布局。未执行正式签名构建或上传。Nginx 模板通过 /ducky/ 转交请求并关闭代理缓存，实际线上路由、只读挂载与旧清单内容尚未核实。
