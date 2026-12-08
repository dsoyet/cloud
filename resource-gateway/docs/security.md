# 网络与凭据

- Caddy 提供公网上的 TLS 和 MCP 路由。服务端逐个 HTTP 请求校验 Authelia RS256 Access Token 的签名、issuer、Cloud115 audience、客户端、用户、时间和 scope。MCP 监听回环。
- PRG 绑定 WireGuard IPv4 地址，在 NixOS 防火墙仅向该接口开放端口。应用只接受配置的 WireGuard peer 来源以及 Chromium 扩展 Origin。WireGuard 内的指定 peer 属于同一个信任边界，PRG Session 使用匿名 WAMP。
- 网盘 Cookie 由浏览器附加给指定 115 API 域。RPC 与 MCP 只传输类型化参数和经过字段筛选的结果。分享码本身能用于识别分享，按用户请求处理。
- 文件删除进入回收站。工具不会永久删除文件、清空回收站、执行脚本或向调用方提供可自行组合的 HTTP 请求能力。
