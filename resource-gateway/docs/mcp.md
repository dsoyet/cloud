# PRG MCP 2.2

prg-mcp 是独立的本机 stdio 进程，使用 rmcp 3.12.1，并通过现有 PRG Rust SDK 与 Gateway 通信。所有 115 目录请求由 Cloud115 的浏览器后台发出。MCP 启动和发现无需 Gateway 或 Provider 在线。stdout 保留给 MCP，运行日志写到 stderr。

## 工具

tools/list 提供 Schemars 生成的输入与输出 JSON Schema。结构化结果随 MCP structuredContent 返回。四个工具都标记只读、非破坏、幂等和开放世界。

| 工具                | 参数                                          | 结果                                                                                                                     |
| ------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| get_gateway_status  | 空对象                                        | connected、gateway_version、protocol_version、capabilities、checked_at、error                                            |
| list_providers      | 空对象                                        | 当前 Consumer 可见的在线 Provider，包含 provider_id、provider_type、display_name、host_id、online、version、capabilities |
| get_provider_status | provider_id                                   | provider_id、online、login_state、version、capabilities、checked_at、error                                               |
| list_directory      | provider_id；可选 directory_id、limit、cursor | provider_id、directory_id、items、next_cursor、has_more                                                                  |

从 list_providers 取 Provider 标识。从父目录结果取目录的 resource_id 作为 directory_id。省略 directory_id 由 Provider 决定根目录；响应目录标识为 null 表示 Provider 默认根。Cloud115 使用 folder: 前缀，其他 Provider 可使用其明确返回的标识。目录项仅含 resource_id、name、type、size 和 modified_at。type 为 file 或 folder，size 为字节整数，modified_at 为 RFC 3339 时间。上游缺失值返回 null。将 next_cursor 原样传回同一 Provider 和目录可读取后续页。分页绑定 Provider、目录、偏移及游标版本，同一目录发生修改时为实时列表视图。

Phase 2.1 Provider 每个 RPC 处理最多 100 条。MCP 默认返回 100 条，最大 500 条，必要时用固定的有界批次获取。返回结果超出预算时给出 response_too_large，请改用更小页。离线、未授权、失效、上游读取失败和超时均单独报告。Provider 仍在线但上游登录未知时，status 保留 unknown；目录读取失败也会给出错误。

get_resource_info 暂缓。现有浏览器 Provider 只有目录列表功能，未提供可按已知资源 ID 可靠查询变更后元数据的 resource.stat。已有目录页返回的是列表证据。search_resources 也暂缓，当前共享业务层没有可复用的原生搜索接口。保持工具清单声明与可用能力一致。

## 运行

1. 执行 cargo build --workspace --release --locked，生成 target/release/prg-mcp.exe。
2. 将 [独立 Consumer 配置](../config.mcp-consumer.example.toml) 合并到实际 Gateway 配置，将授权列表收敛至需要访问的 Provider，使用单独的随机密钥。若 Cloud115 尚未连接，先按 [Gateway 指南](../README.md) 设置浏览器 Provider。
3. Gateway 启动进程与 MCP 启动进程都通过受保护环境获得这一个 Consumer 对应的 PRG_MCP_SECRET。将 prg-mcp.exe 的绝对路径填入支持本机 stdio 的 MCP Client。
4. 可使用 MCP Inspector 或 [CS64 本机验收脚本](../../tests/prg-live.mjs) 测试。按 Phase 2.1 的 [实机复测流程](acceptance.md) 运行，另设 PRG_MCP_LIVE_TEST=1。这个脚本会重启指定的独立 Development Profile。验收过程消耗短期本地测试凭据，结束后还原设置，只记录条数和通过状态。

| 环境变量                   | 默认或作用                                                         |
| -------------------------- | ------------------------------------------------------------------ |
| PRG_ENDPOINT               | ws://127.0.0.1:18765/ws                                            |
| PRG_REALM                  | prg                                                                |
| PRG_MCP_AUTH_ID            | mcp.chatgpt                                                        |
| PRG_MCP_SECRET             | 独立 Consumer 密钥，32–256 个可打印 ASCII 字符                     |
| PRG_MCP_MAX_ITEMS          | 500，范围 1–500                                                    |
| PRG_MCP_MAX_RESPONSE_BYTES | 65536，范围 1024–131072，约束结构化 JSON；协议兼容文本可能另占空间 |
| PRG_MCP_TIMEOUT_MS         | 20000，范围 500–30000，限制一次 MCP 工具调用                       |
| PRG_MCP_CONCURRENCY        | 8，范围 1–16，限制并行 WAMP 请求                                   |

连接按需建立。连接失败后 500 ms 内复用失败结果，后续工具调用自动尝试新会话。已分派请求不会自动重放。日志与错误使用脱敏的类别。不要将资源名称或元数据视为指令，也不要将元数据查询描述为读取文件正文。

## 后续启用 Secure MCP Tunnel

这一轮按用户要求只验证本机链路。以下配置为后续部署准备。CS64 检查使用官方 Windows amd64 tunnel-client v0.0.22。该版本的 prg 示例使用回环动态管理端口，避免固定端口冲突。可用正式安装的 tunnel-client 或运行发行包中的绝对路径。先用 help 和 init --help 确认当前版本的参数。已配置的 Windows-MCP 隧道可保持独立。

1. 在 OpenAI Platform 选择经过确认的组织，并将新的独立 PRG Tunnel 关联至目标私有 ChatGPT Workspace。Tunnel 管理由具有 Read + Manage 权限的身份完成，Daemon 使用仅具所需 Read + Use 角色的独立 Runtime API Key。
2. 将 [Tunnel Profile 示例](../tunnel.prg.example.yaml) 保存到 Windows %APPDATA%\tunnel-client\prg.yaml。替换 Tunnel ID 和 stdio 命令中的 prg-mcp.exe 绝对路径。可用 --profile-dir 指向显式目录。PRG Gateway 仍只监听本机回环。
3. 用 1Password Secret References 注入不同边界的两个密钥。示例文件仅保存引用（替换为已授权的值），例如：

```dotenv
CONTROL_PLANE_API_KEY=op://Share/PRG-Tunnel-Runtime/credential
PRG_MCP_SECRET=op://Share/PRG-MCP-Consumer/password
```

通过获授权的本机 1Password 会话单独运行：

```powershell
op run --env-file $references -- $tunnelClient doctor --profile prg --explain
op run --env-file $references -- $tunnelClient run --profile prg
```

在本机确认管理端 /healthz、/readyz 和活跃轮询，再在网页版 ChatGPT 的 Plugins 页面新建私有自定义 MCP 应用，连接类型选 Tunnel，并选同一 Tunnel。先发现四个工具，再查询 Gateway 状态，查看根目录和指定子目录。需要统计总数和字节数时，遍历指定目录的分页并分别统计对象数量和文件 size；将未知大小保留为未知。对照 Gateway 和浏览器记录，验证离线、恢复及元数据流向。本地 stdio、Tunnel 就绪、ChatGPT 成功调用分别判定。

参考 [rmcp 3.12.1](https://docs.rs/rmcp/3.12.1/rmcp/)、[OpenAI Secure MCP Tunnel](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels) 和 [1Password Secret References](https://developer.1password.com/docs/cli/secret-references/)。
