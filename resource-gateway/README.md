# Personal Resource Gateway

1. 双击 `target/release/prg-server.exe`。
2. 在 115 浏览器打开 Cloud115 的「PRG 设置」，启用 PRG 并保存。默认地址为 `ws://127.0.0.1:18765/ws`，默认 Provider ID 为 `cloud115.cs64`。
3. 使用已有的 OpenAI Secure MCP Tunnel，在网页版 ChatGPT 调用该应用的只读工具。Tunnel 负责启动 `prg-mcp.exe`。首次接上已有 Profile 时，将它的 stdio 命令指向发布版 MCP 程序。

PRG 是单用户、本机运行的实验性软件，不具备多用户安全隔离能力。在开放局域网或公网访问前，需要重新评估认证与授权设计。

## 构建和查询

从本目录运行以下命令。Gateway 默认使用 `127.0.0.1:18765`，Windows 发布版生成在 `target/release`。

```powershell
cargo build --workspace --release --locked
.\target\release\prg-server.exe
```

Gateway 启动后，可在另一个窗口检查状态或分页读取浏览器已登录会话中的 115 目录。

```powershell
.\target\release\prg-cli.exe ping
.\target\release\prg-cli.exe info
.\target\release\prg-cli.exe provider list
.\target\release\prg-cli.exe call prg.provider.cloud115.cs64.resource.list --kwargs '{ "limit": 10 }'
.\target\release\prg-cli.exe subscribe prg.event.provider.online
```

CLI 的调用结果为 JSON，订阅以逐行 JSON 输出。Rust 项目可用 `Client::connect(ClientConfig::default())`。用 `connection_status()` 观察状态，断线后重新连接并恢复动态注册、订阅。

可选 [TOML 示例](config.example.toml) 用于调整运行限额。默认位置为 `%APPDATA%\PersonalResourceGateway\gateway.toml`，也可传 `--config` 指定文件。该文件缺失时使用内置默认值。`--log-level` 设置日志级别。升级时，将旧版含客户端配置的 TOML 移出默认路径，有自定义的运行限额时可按新示例迁入。覆盖解压版扩展后，在扩展管理页重新加载 Cloud115。扩展会在本地删除已保存的旧配置字段。

- [架构](docs/architecture.md)
- [协议](docs/protocol.md)
- [本机网络边界](docs/security.md)
- [MCP 与已有 Tunnel](docs/mcp.md)
- [CS64 验收与复测](docs/acceptance.md)
