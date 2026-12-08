# PRG 本机网络边界

本项目目前为单用户、本机运行的实验性软件，不具备多用户安全隔离能力。在未来开放局域网或公网访问之前，需要重新评估认证与授权设计。

- Gateway 固定监听 IPv4 `127.0.0.1:18765`，WebSocket 路径为 `/ws`。
- 浏览器发送的 WebSocket Origin 必须是有效的 Chromium 扩展来源 `chrome-extension://<扩展 ID>`。HTTP 或 HTTPS 网页、`null`、畸形值和重复的 Origin 头都会被拒绝。
- 本机程序可以省略 Origin 并使用匿名会话。受信任的本机程序和已安装的扩展属于同一个信任边界，均可访问 Gateway 和已注册的 RPC。
- 网关检查消息格式、大小、并发、超时和队列上限。会话结束后释放动态方法、订阅、Provider 和挂起调用。
- 115 登录凭据留在浏览器内。现有 MCP 工具只返回在线状态和白名单内的文件、目录元数据。所有目录请求继续由 Cloud115 发出。
- OpenAI Secure MCP Tunnel 的上游认证由已有 Tunnel 管理。本机 Gateway 保持回环监听。
