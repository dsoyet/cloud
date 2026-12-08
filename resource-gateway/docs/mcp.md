# MCP 接入

使用 Streamable HTTP 地址 `https://sha.dsoleaf.top/mcp/cloud`。OAuth 发行方为 `https://dsoleaf.top/auth`，公开客户端 ID 为 `cloud-chatgpt`，使用 PKCE S256 和 `cloud115:manage offline_access`。Authelia 管理授权、访问令牌和刷新令牌。

| 功能     | 工具                                                                                                                                                                |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 状态     | `get_gateway_status`、`list_providers`、`get_provider_status`                                                                                                       |
| 查询     | `get_account_info`、`get_storage_info`、`list_files`（兼容名 `list_directory`）、`search_files`、`get_file_info`、`get_directory_path`、`get_directory_stats`       |
| 文本文件 | `write_text_file`、`read_text_file`、`update_text_file`                                                                                                             |
| 文件管理 | `create_folder`、`copy_files`、`move_files`、`rename_files`、`delete_files`、`set_file_star`、`list_recycle_bin`、`restore_files`、`list_labels`、`set_file_labels` |
| 离线任务 | `add_offline_tasks`、`list_offline_tasks`、`remove_offline_tasks`、`get_offline_quota`                                                                              |
| 分享     | `list_shares`、`create_share`、`cancel_share`                                                                                                                       |

使用 `provider_id` 指定浏览器。目录分页使用 `next_cursor`，搜索、标签、回收站和分享使用 `offset` 与 `limit`，离线列表使用 `page`。修改工具的批量上限为 10，每项有单独状态。遇到结果不明，直接检查网盘当前状态。

## 文本文件

- `write_text_file` 接受 `provider_id`、`filename`、`content` 和可选的 `directory_id`。省略目录时写入根目录。同名文件或目录返回 `file_conflict`。
- `read_text_file` 接受 `provider_id` 和 `file_id`，返回 `file_id`、`filename`、`size` 和完整 `content`。保留 BOM 与原始换行，严格校验 UTF-8。
- `update_text_file` 接受 `provider_id`、`file_id` 和新的完整 `content`。结果中的 `file_id` 可能变化。内容相同会返回 `unchanged`。新内容先上传到同目录的临时文件，再用重命名替换，确认新文件后才把旧文件移到回收站。`updated_backup_retained` 表示新文件已生效，旧文件的回收站操作未获确认。遇到 `outcome_unknown` 时检查目录内的 `Cloud115-staged-*`、`Cloud115-backup-*` 和回收站，再决定是否重试。
- 单文件上限为 1,048,576 UTF-8 字节。工具不按扩展名过滤，支持中文文件名。文件名最多 255 字节。创建和替换会分页检查同名，最多扫描约一万条目录项。115 没有提供已验证的原子替换接口，同时从别处编辑同目录仍可能产生冲突。

浏览器通过 `POST https://uplb.115.com/3.0/sampleinitupload.php` 获取上传表单，再向 `fhnfile.oss-cn-shenzhen.aliyuncs.com` 提交内存中的文本。读取使用 `GET /files/get_info` 和 `GET /files/download` 获取元数据与短效下载链接，再从 115 的 CDN 读取。替换与回收使用已存在的 `POST /files/batch_rename` 和 `POST /rb/delete`。上述请求共用 PRG 限速，上传授权与下载链接保留在浏览器。关于上传表单和下载接口，可参考 [p115client 参考文档](https://p115client.readthedocs.io/en/latest/reference/module/client.html)。

HTTP 认证与受保护资源元数据遵循 [OpenAI MCP OAuth 接入说明](https://developers.openai.com/plugins/build/auth)。浏览器端 Web API 路径参考 [p115client 接口文档](https://p115client.readthedocs.io/en/latest/reference/module/client.html)，真实账号兼容性以 [验收记录](acceptance.md) 为准。
