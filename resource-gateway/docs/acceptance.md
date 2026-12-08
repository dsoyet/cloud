# Phase 2.1 验收

## 自动化

- cargo fmt --check、cargo clippy --locked --all-targets -- -D warnings、cargo test --locked、cargo build --locked --release。
- Windows x86-64 的发布版 prg-server.exe 和 prg-cli.exe 经 PE 导入检查，仅依赖 Windows 系统 DLL。
- Rust 集成用例通过真实回环 TCP 使用与 115 无关的 Mock Provider。覆盖认证失败、错误 Origin、非法 URI/参数、身份冒充、越权调用/注册/发布、可见性过滤、RPC 注册与注销、并发关联、事件订阅与取消、超时和大小限制、调用中断、Provider 重连及 Gateway 优雅停止和重启。
- 扩展执行 Prettier、TypeScript、ESLint、单元测试、MV3 打包与 115 App Mode 回归。回归覆盖 Explorer 网格、导航、深色主题、目录树、页内播放、SRT、官方回退、在 iframe 内正确注入以及扩展重载。

## CS64 实机

使用 Chromium 125 的 115 App Mode、已登录的独立 Development Profile、Cloud115 发布构建与 Windows Rust Gateway。网关仅绑定本机临时端口。测试凭据各自随机生成。只记录下列脱敏结果。

- CLI 连到 Gateway，扩展经 WAMP-CRA 完成认证，Provider 列表可见。Provider ping 与 status 成功，status 返回 authenticated。
- resource.list 真实请求返回两条资源元数据，浏览器 Service Worker 的 /files 请求记录增加一次。Gateway 执行转发，HTTP 请求由浏览器发出。
- 使用错误密钥被拒绝，普通 Consumer 请求注册 Provider 被拒绝。WAMP REGISTER 的越权测试由 Rust 集成用例覆盖。
- 脱离 CDP 后保持空闲 32 秒，Provider 仍能应答。独立浏览器关闭后 Provider 离线，重新开启后分配新实例并恢复调用。Gateway 重启后浏览器自动重新登记并恢复调用。
- 测试使用 CDP 观察和关闭、重启开发浏览器。所有业务操作经过 WAMP。正式部署无需 CDP。

## 复测

使用 [配置与构建说明](../README.md) 进行手工验收。自动复测入口为项目根目录的 tests/prg-live.mjs。该脚本会关闭再启动指定的开发浏览器实例。启动 115 App Mode 时加载发布版 .output/chrome-mv3 并只为独立 Development Profile 打开本机 CDP。在本次启动参数中指定可执行文件路径和 Profile 目录，然后在测试进程设置 CLOUD115_BROWSER、CLOUD115_DEV_PROFILE、CLOUD115_CDP_PORT 和 PRG_LIVE_TEST=1，再执行 node tests/prg-live.mjs。该 Profile 需登录 115 且尚未配置 PRG 身份。默认使用 release 下的 Rust 二进制，PRG_TEST_BIN 可临时指定其他构建目录。

## 待验证与后续

Linux/NixOS 运行、多家第三方 WAMP 客户端的互通、115 会话失效时所有业务错误变体、Windows 锁屏或系统休眠后的恢复未做实机验收。未协商远程取消、事件持久化或 TLS。跨机访问和独立数据平面另行设计。第三方库评估与选择理由见 [架构](architecture.md)。

## Phase 2.2 MCP

- **自动化**：使用与 115 无关的 Mock Provider 验证 MCP 消息与 JSON Schema、目录分页、非法参数、权限不足、Gateway 和 Provider 离线、超时、响应预算、重启恢复。验证响应会去除 Provider 附带的认证字段和私有下载地址。Phase 2.1 Rust 与浏览器回归也通过。
- **CS64 本地实机**：独立客户端通过发布版 prg-mcp.exe 的 stdin/stdout 初始化并发现 4 个工具。Gateway 状态及 Cloud115 登录状态均可查询。读到根目录前两页（各 1 条）和一个子目录（2 条）。三个 MCP 目录调用对应 Service Worker 的 3 次真实目录请求。独立 MCP Consumer 请求未授权的写入接口被 Gateway 拒绝。Gateway 重启后 MCP 自动恢复，115 浏览器关闭时 MCP 报告 Provider 离线，重新启动后恢复。实机过程仅保留脱敏计数。
- **Tunnel 配置**：官方 tunnel-client v0.0.22 在临时 profile 目录导入示例成功。本轮授权范围是本地实现和验收，Tunnel 健康、活跃轮询及 ChatGPT Web 的真实调用尚未验收。
- **接口范围**：仅发布四个只读工具。资源详情和搜索暂缓，现有 Provider 缺少可验证的资源详情和原生搜索接口。详见 [MCP 接入与复测流程](mcp.md)。
