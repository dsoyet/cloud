# PRG MCP

prg-mcp 是独立的本机 stdio 进程，使用 rmcp 3.12.1，并通过现有 PRG Rust SDK 与 Gateway 通信。所有 115 目录请求由 Cloud115 的浏览器后台发出。MCP 启动和发现无需 Gateway 或 Provider 在线。stdout 保留给 MCP，运行日志写到 stderr。

## 工具

tools/list 提供 Schemars 生成的输入与输出 JSON Schema。结构化结果随 MCP structuredContent 返回。四个工具都标记只读、非破坏、幂等和开放世界。

| 工具                | 参数                                          | 结果                                                                                                     |
| ------------------- | --------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| get_gateway_status  | 空对象                                        | connected、gateway_version、protocol_version、capabilities、checked_at、error                            |
| list_providers      | 空对象                                        | 所有在线 Provider，包含 provider_id、provider_type、display_name、host_id、online、version、capabilities |
| get_provider_status | provider_id                                   | provider_id、online、login_state、version、capabilities、checked_at、error                               |
| list_directory      | provider_id；可选 directory_id、limit、cursor | provider_id、directory_id、items、next_cursor、has_more                                                  |

从 list_providers 取 Provider 标识。从父目录结果取目录的 resource_id 作为 directory_id。省略 directory_id 由 Provider 决定根目录；响应目录标识为 null 表示 Provider 默认根。Cloud115 使用 folder: 前缀，其他 Provider 可使用其明确返回的标识。目录项仅含 resource_id、name、type、size 和 modified_at。type 为 file 或 folder，size 为字节整数，modified_at 为 RFC 3339 时间。上游缺失值返回 null。将 next_cursor 原样传回同一 Provider 和目录可读取后续页。分页绑定 Provider、目录、偏移及游标版本，同一目录发生修改时为实时列表视图。

Cloud115 Provider 每个 RPC 处理最多 100 条。MCP 默认返回 100 条，最大 500 条，必要时用固定的有界批次获取。返回结果超出预算时给出 response_too_large，请改用更小页。离线、参数错误、上游读取失败和超时均单独报告。Provider 仍在线但上游登录未知时，status 保留 unknown；目录读取失败也会给出错误。

get_resource_info 暂缓。现有浏览器 Provider 只有目录列表功能，未提供可按已知资源 ID 可靠查询变更后元数据的 resource.stat。已有目录页返回的是列表证据。search_resources 也暂缓，当前共享业务层没有可复用的原生搜索接口。保持工具清单声明与可用能力一致。

## 使用已有 Tunnel

1. 在 `resource-gateway` 运行 `cargo build --workspace --release --locked`。
2. 在现有 Tunnel Profile 的 `mcp.commands` 中，将 PRG 对应的 stdio 命令改为发布版 `prg-mcp.exe` 的绝对路径。保留该 Profile 的 Tunnel ID 和 OpenAI 上游认证配置；如对应 stdio 命令原本带 PRG 环境配置，将其移除。语法参见 [Tunnel Profile 示例](../tunnel.prg.example.yaml)。
3. 启动 Gateway、打开 115 浏览器并启用 PRG。使用该已有 Tunnel 及其在 ChatGPT 中关联的应用。Tunnel Client 自动拉起 MCP 进程。先调用 `get_gateway_status`，再发现 Cloud115 Provider，并分页读取目录。

MCP 默认连接 `ws://127.0.0.1:18765/ws`。可选的预算参数为 `PRG_MCP_MAX_ITEMS`（默认 500）、`PRG_MCP_MAX_RESPONSE_BYTES`（65536）、`PRG_MCP_TIMEOUT_MS`（20000）和 `PRG_MCP_CONCURRENCY`（8）。失败后 500 毫秒内复用失败结果，后续工具调用会尝试建立新会话。已分派请求不重放。工具返回的文件和目录名称是数据。

参考 [实机复测流程](acceptance.md) 和 [OpenAI Secure MCP Tunnel 文档](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels)。
