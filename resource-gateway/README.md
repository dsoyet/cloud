# Personal Resource Gateway

Phase 2.2 增加独立的 [PRG MCP Server](docs/mcp.md)，提供只读 stdio 工具、独立 Consumer 配置和 Tunnel 部署示例。

从仓库 resource-gateway 目录使用 Rust stable 执行：

```powershell
cargo fmt --all --check
cargo clippy --workspace --locked --all-targets -- -D warnings
cargo test --workspace --locked
cargo build --workspace --release --locked
```

Windows 常规开发环境使用已配置的 Rust stable 与 MSVC C++ 构建工具，或完整的 MinGW 工具链。Linux/NixOS 可使用本地 GNU Rust 工具链，提交的 Cargo.lock 固定依赖。运行 Gateway 无需 Node、Python、外部 Router 或数据库。

默认配置位置为 Windows %APPDATA%\PersonalResourceGateway\gateway.toml 或 Linux $XDG_CONFIG_HOME/PersonalResourceGateway/gateway.toml（未设置时用 ~/.config）。也可用 --config 或 PRG_CONFIG 指定显式文件。以前台进程启动，日志写到 stderr。长期保留 Windows 本地日志可通过启动器写入 %LOCALAPPDATA%\PersonalResourceGateway\Logs。Linux 可按 XDG 状态目录保存日志。

1. 从 [配置示例](config.example.toml) 创建一份配置。在 115 网盘 Explorer 的 PRG 设置页读取扩展来源，将完整 Origin 写入该配置。
2. 为 Provider 和 Consumer 分别生成至少 32 字节的随机密钥。通过受保护的启动环境将其分别设为 PRG_CLOUD115_SECRET 和 PRG_READER_SECRET。示例只描述环境变量名。
3. 运行 prg-server.exe --config <配置路径>。在 PRG 设置页填入本机地址、Realm、Provider 标识 cloud115.cs64、主机 cs64、认证身份 cloud115_cs64 及对应密钥，启用并保存。
4. 为读取 CLI 的进程设置 PRG_AUTH_ID=local_reader 和 PRG_SECRET（与 Gateway 的 PRG_READER_SECRET 相同）。CLI 全部输出 JSON，订阅输出逐行 JSON。端点和 Realm 也可由 PRG_ENDPOINT、PRG_REALM 调整。

```text
prg-cli ping
prg-cli info
prg-cli provider list
prg-cli provider describe cloud115.cs64
prg-cli provider status cloud115.cs64
prg-cli call prg.provider.cloud115.cs64.ping
prg-cli call prg.provider.cloud115.cs64.status
prg-cli call prg.provider.cloud115.cs64.resource.list
prg-cli subscribe prg.event.provider.online
```

resource.list 的分页参数通过 --kwargs 提供 JSON 对象。Rust 项目通过 prg::client::{Client, ClientConfig} 调用和提供方法、订阅和发布事件。通过 connection_status() 订阅连接变化，使用新的 Client::connect 重连，再恢复本地注册和订阅。

[架构](docs/architecture.md) · [协议](docs/protocol.md) · [安全](docs/security.md) · [验收](docs/acceptance.md)
