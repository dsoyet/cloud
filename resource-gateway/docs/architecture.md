# PRG 架构

```mermaid
flowchart LR
    Web["ChatGPT 网页"] <--> Tunnel["现有 OpenAI Secure MCP Tunnel"]
    Tunnel <-->|stdio| MCP["prg-mcp"]
    MCP <-->|本机 WAMP| Gateway["PRG Gateway"]
    CLI["Rust SDK / CLI"] <-->|本机 WAMP| Gateway
    Gateway <-->|本机 WAMP| Extension["Cloud115 Service Worker"]
    Extension <-->|115 原生登录会话| Drive["115 网盘"]
```

- Gateway 是 WAMP Basic Profile 的 Router，同时提供 RPC 路由和 PubSub。每个 WebSocket 连接对应一个匿名 Session。动态注册、订阅和 Provider 元数据随连接释放。
- Provider ID 是路由和发现用的业务标识，Instance ID 标识一次上线，Session ID 是网关为连接分配的标识。同一时刻同名 Provider 只能登记一次。
- Cloud115 Service Worker 建立连接并发布三个功能方法。Worker 复用已通过浏览器登录的 115 会话，用扩展内现有业务逻辑读取目录。
- Rust SDK 复用同一连接并关联并发调用的结果。Cloud115 会自动重连并重新登记，MCP 会在后续调用时重建连接。
- MCP 由 Tunnel 通过 stdio 启动，只有四个只读工具。响应使用明确的字段白名单和分页预算。

Gateway 与浏览器扩展之间通过本机回环连接。115 官方登录及现有 OpenAI Tunnel 的接入认证属于各自的系统。详见 [本机网络边界](security.md)。
