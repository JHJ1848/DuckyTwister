# GitHub 离线签名分发

工具仅操作本地文件，无需网络、GitHub 凭据或云服务器凭据。它不会创建 Release、上传安装包或修改线上配置。以下路径均以项目根目录为准。

## 信任根

本项目已执行过一次 `node tools/github-feed.mjs init`。已有密钥时请勿再次初始化。初始化采用 RSA 3072，任一目标存在都会拒绝覆盖。

- `private/github-feed.pem` 是专用 PKCS#8 私钥。仅签名者可读，Windows 上应检查账户访问权限。将它与 `private/github-feed-history/` 一起加密离线备份，禁止提交、放入安装包、服务镜像、迁移包、日志或公开目录。
- `public/update-public.json` 只含公钥。字段 `n`、`e` 是无符号大端整数，`spki` 是 DER 编码的 SubjectPublicKeyInfo，三者均采用标准 base64。构建时将经独立核对的公钥固定在客户端。验证时不要从待验证的 Release 下载替换公钥。更换密钥需要先向已安装的客户端安全交付新的信任根。
- 清单签名保护完整性与来源。任何人都可以解码清单读取端点、更新说明和包信息。发布前逐项检查，严禁写入私网地址、运维地址、凭据、签名链接、令牌、邮箱或个人数据。

## 准备输入

手工新建本地 `private/github-feed.json`，只允许以下五个字段。示例为只发布两个平台的更新元数据。

```json
{
  "track": "beta",
  "sequence": 107,
  "validDays": 30,
  "services": [],
  "platforms": ["windows", "android"]
}
```

- `track` 取 `stable`、`beta` 或 `dev`。每个频道独立使用严格递增的整数 `sequence`，范围 1 至 2147483647。它与安装包 build 相互独立。修改地址、撤回包或续期均需递增。只使用一个签名工作区，迁移前核对历史最高序列。签名失败时如已写入历史记录，跳过该序列。不要通过删除历史来复用序列。遇到残留的频道锁，先确认没有签名任务运行再处理。
- `validDays` 是 1 至 90 的整数，按签名时间计算截止 Unix 秒。提前续签并保持客户端时钟准确。
- `services` 允许零至两个不同的公开 HTTPS 端点。格式示例为保留的文档域名 `https://chat.example.org` 或 `https://chat.example.org/ducky`。域名小写，至少两段，不带端口、尾斜杠、用户信息、参数或片段。工具只校验格式。签名前须另行确认域名所有权、公开解析、证书与服务兼容性。
- `platforms` 可以只选一个平台。只更新服务地址时使用非空 `services` 和空数组 `platforms`，不需要安装包。两者不能同时为空。清单是频道当前完整快照，需要继续提供的包应保留在新清单内。
- 推包时版本、构建号、渠道与更新说明来自 `release.json`，其渠道须匹配配置。预先完成 Windows Authenticode 签名和 Android APK 正式签名，并核对原发行者、应用标识、版本与升级兼容性。工具仅生成和比对包大小与 SHA-256，无法替代平台签名验证。

按实际版本创建目录 `output/github-assets/v{version}-{track}.{build}/`，放入所选平台最终文件，单包不超过 256 MiB。以 0.6.0 beta 106 为例：

```text
output/github-assets/v0.6.0-beta.106/DuckyTwister-Windows-x64.exe
output/github-assets/v0.6.0-beta.106/DuckyTwister-Android.apk
```

## 签名和复核

```powershell
node tools/github-feed.mjs sign
node tools/github-feed.mjs verify beta output/github-feed/ducky-beta-107.json 107 --assets
```

`verify <频道> <清单文件> [最低可接受序列] [--assets]` 只依赖本地公钥和待验文件。最低序列默认 1，应传入可信历史记录确定的下限以防回退。加上 `--assets` 会逐包复算固定目录下文件大小与摘要。省略该选项时只检查清单。失败退出码为 1。不可改名替换包内容后沿用旧签名。

## 发布契约

1. 经授权后先将所选资产上传到独立、不可变的版本标签 `v{version}-{track}.{build}` 对应的 Release。文件名须与上述固定名称完全一致。发布后核对实际可下载的字节与离线验证结果。
2. 更新固定频道标签 `ducky-{track}` 的 Release。GitHub API 路径为 `GET /repos/{owner}/{repo}/releases/tags/ducky-{track}`，客户端读取响应的 `body`。不使用 `latest`，不在固定频道标签下替换版本资产。
3. `body` 必须原样写入生成文件中的单行紧凑 JSON 文本，禁止加标题、Markdown 围栏、自动发行说明、换行或外层引号。长度上限 48000 个 ASCII 字符。发布后提取原始 body 字符串，使用独立保管的公钥及最低序列再次离线验证。

外层只有 `payload` 与 `signature` 两个标准 base64 字符串。签名为 RSA PKCS#1 v1.5 + SHA-256，输入是 base64 解码后的原始 payload 字节。验签前不能重新序列化 JSON。payload 是 UTF-8 JSON，含 `schema: 1`、`track`、`sequence`、`expires`、`services` 和 `updates`。每个平台的记录含 `version`、`build`、`track`、`size`、小写十六进制 `sha256`、UTC ISO 时间 `publishedAt` 和 `notes`。清单不接受自定义下载链接。
