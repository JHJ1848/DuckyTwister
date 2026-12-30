# Beta 109 · 本机 Nginx 路由复核

使用 Windows Nginx 1.28.1 与 Node 24.11.1 启动真实服务。独立临时目录、SQLite、PID、日志和随机回环端口。复制 `ops/duckytwister.nginx.conf`，仅替换上游端口，先通过 `nginx -t`，再对照直连与代理 `/ducky`。两个隔离账号分别模拟 Windows x64 和 Android universal。使用测试策略及无执行内容的占位更新包，不访问线上。

| 检查 | 实测结果 |
| --- | --- |
| HTTP 直连与代理 | 18/18 组状态与 JSON 一致。health、ready 均 200。预热后各测 20 次 health，直连 P50/P95 为 1.14/1.92 ms，代理为 4.40/5.32 ms。 |
| 兼容与更新 | 两平台均使用 beta、0.6.0、协议 5，最低构建 109。108 查询得到 required、available，成员查询 426。109 得到 compatible、current，成员查询返回两人。无包的 stable 返回 empty，非法 build 返回 400。两条路径的四次占位包下载均与清单 SHA256 一致。 |
| WebSocket | 8/8 次符合预期。108 收到 upgrade 后以 4406 关闭，未收到 ready。109 完成 auth，ready 确认 textV1 及 imV2 至 imV5。 |
| 媒体 | 两个方向各上传一组图文、1 MiB 文件、约 1.25 秒合成 WebM/Opus。对端通过直连及代理分别读取，12/12 次原图、文件和语音摘要一致。四次读取微缩图均为长边 64 px，带 ETag 复核均返回 304、正文 0 字节。代理的 bot 路径返回 404。 |

演练结束后已回收临时服务和目录，原有四个 Nginx 进程未变。仅验证回环 HTTP/WS 和模拟客户端协议，不覆盖公网 HTTPS/WSS、真实安装包签名或移动设备网络。本机耗时只用于本次对照。

复测脚本与本次结果保存在本地 `output/route109.mjs` 和 `output/route109-results.json`。
