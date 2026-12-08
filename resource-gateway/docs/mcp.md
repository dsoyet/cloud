# MCP 接入

使用 Streamable HTTP 地址 `https://sha.dsoleaf.top/mcp/cloud`。OAuth 发行方为 `https://dsoleaf.top/auth`，公开客户端 ID 为 `cloud-chatgpt`，使用 PKCE S256 和 `cloud115:manage offline_access`。Authelia 管理授权、访问令牌和刷新令牌。

| 功能     | 工具                                                                                                                                                                |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 状态     | `get_gateway_status`、`list_providers`、`get_provider_status`                                                                                                       |
| 查询     | `get_account_info`、`get_storage_info`、`list_files`（兼容名 `list_directory`）、`search_files`、`get_file_info`、`get_directory_path`、`get_directory_stats`       |
| 文件管理 | `create_folder`、`copy_files`、`move_files`、`rename_files`、`delete_files`、`set_file_star`、`list_recycle_bin`、`restore_files`、`list_labels`、`set_file_labels` |
| 离线任务 | `add_offline_tasks`、`list_offline_tasks`、`remove_offline_tasks`、`get_offline_quota`                                                                              |
| 分享     | `list_shares`、`create_share`、`cancel_share`                                                                                                                       |

使用 `provider_id` 指定浏览器。目录分页使用 `next_cursor`，搜索、标签、回收站和分享使用 `offset` 与 `limit`，离线列表使用 `page`。修改工具的批量上限为 10，每项有单独状态。遇到结果不明，直接检查网盘当前状态。

HTTP 认证与受保护资源元数据遵循 [OpenAI MCP OAuth 接入说明](https://developers.openai.com/plugins/build/auth)。浏览器端 Web API 路径参考 [p115client 接口文档](https://p115client.readthedocs.io/en/latest/reference/module/client.html)，真实账号兼容性以 [验收记录](acceptance.md) 为准。
