# PRG 2.1 架构

Rust workspace 使用一个包，提供通用路由库、异步客户端 SDK、prg-server 与 prg-cli。网关没有供应商适配代码或上游 HTTP 客户端。仅通过 WAMP Dealer 路由调用、通过 Broker 转发事件，使用内存记录身份、会话、注册、订阅和进行中的调用。

Cloud115 将 WAMP 连接放在 MV3 Service Worker。浏览器 Provider 复用 UI 的限速目录服务，只将资源元数据返回给网关。在扩展选项页启用连接，授权内容与正式的 115 登录独立。关闭网盘标签页仍可使用该浏览器进程内的后台 Provider。浏览器进程退出后，路由清理会话。浏览器启动、重连和网关重启后，Provider 恢复方法、登记和预先配置的订阅。每次重连建立新 Session 和 instance_id，发送中的业务调用不重放。

## 库选型

- battler-wamp 0.6.1 提供 Dealer、Broker 及策略扩展。该版 RealmAuthConfig 公开支持的认证与 AutobahnJS 可直接互通的 WAMP-CRA 不一致，且该版 Rust Peer 用无界 mpsc 暂存调用响应。将认证和队列需求作为选型门槛，使用 tokio-tungstenite 实现项目所需的标准 WAMP v2 JSON 消息及 WAMP-CRA。参考 [battler-wamp 文档](https://docs.rs/battler-wamp/0.6.1/battler_wamp/) 和 [0.6.1 源码](https://docs.rs/crate/battler-wamp/0.6.1/source/)。
- AutobahnJS 支持 WAMP-CRA，可作为另一端的互通客户端。扩展需要的协议范围较小，使用 Service Worker 原生 WebSocket 和 Web Crypto，无运行时 JavaScript 第三方库或远程脚本。参考 [AutobahnJS 协议参考](https://github.com/crossbario/autobahn-js/blob/master/docs/reference.md)。
- 115 实际内核为 Chromium 125。Chrome 116 起，活跃的 WebSocket 可延长扩展 Service Worker 的生命周期。正常连接每 8 秒一次 WAMP 心跳。失败后以带抖动的指数退避重连，最多约 20 秒；0.5 分钟的 Alarm 在休眠后唤醒 Worker。系统休眠、用户退出浏览器和扩展停用仍会结束连接。参考 [Chrome 扩展 WebSocket 生命周期](https://developer.chrome.com/docs/extensions/how-to/web-platform/websockets)。

二进制数据、HTTP Range 和 WebDAV 后续独立设计。后续数据连接可以绑定经认证的 Provider 与当前 Session。

## Phase 2.2 的 MCP 适配

独立的 prg-mcp 进程使用官方 rmcp 3.12.1，作为受限 Consumer 通过现有 SDK 调用 Gateway。MCP 暴露四个固定的只读工具。Gateway 和浏览器 Provider 沿用 Phase 2.1 协议，后续接入 Tunnel 使用 MCP stdio 边界。数据面仍独立设计。详见 [MCP 接入](mcp.md)。
