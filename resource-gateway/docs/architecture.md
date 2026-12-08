# Cloud115 生产架构

Caddy 把 `/mcp/cloud` 转给本机 `cloud-server` 的 Streamable HTTP 入口。HTTP 入口校验 Authelia Access Token，然后直接调用同进程的 PRG Router。Router 复用既有 WAMP Dealer 和 Provider 注册表，通过另一监听器接收 WireGuard 上的 Chromium 扩展连接。没有中间 HTTP 请求、内部 WebSocket、子进程或 stdio 服务器。

115 扩展负责调用网盘接口，保留浏览器原生登录。限速由 Router 发放统一请求许可，浏览器每次受服务调度的 115 请求在发出前领许可。失败重试也重新领许可。文件网盘写入串行，明确风控触发全局冷却，断连后的已发出操作给出结果不明。原生页面流量和 Explorer 独立界面的请求由各自客户端处理。

Edge 的右键入口经同一个私有 PRG 发起离线任务，由 115 Provider 执行。MCP 入口的外部 OAuth 与 WireGuard 的访问边界见 [安全说明](security.md)。
