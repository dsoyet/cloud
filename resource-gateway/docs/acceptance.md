# PRG 验收

## 自动化检查

- 在 `resource-gateway` 运行 `cargo fmt --all --check`、`cargo clippy --workspace --locked --all-targets -- -D warnings`、`cargo test --workspace --locked`、`cargo build --workspace --locked --release`。
- Gateway 回归覆盖网页 Origin 被拒绝、扩展来源直接收到 WELCOME、RPC 动态注册和注销、并发关联、生命周期和业务事件、非法参数、超时、容量、断线清理及重启。
- MCP 测试覆盖 stdio 初始化、四个只读工具、分页、返回字段限制、非法参数、超时和 Gateway 重启。
- 在 Cloud115 根目录运行 `pnpm format`、`pnpm typecheck`、`pnpm lint`、`pnpm test`、`pnpm zip`、`pnpm test:browser`，回归 Explorer 网格、导航、深色主题、目录树、页内播放与官方回退。

## CS64 实测结果

2026-12-08，使用发布版 PRG 0.3.0、Cloud115 0.3.0 与已登录 115 的专用 App Mode Profile。

- 直接运行 Gateway，无需配置文件或认证环境变量。Windows 只报告 `127.0.0.1:18765` 监听。CLI 的 ping、info 和 provider list 正常。
- Cloud115 的设置数据库完成升级。页面仅保留启用、地址和 Provider ID 三个输入字段。匿名登记成功，CLI 读取真实 115 目录并得到 2 条元数据。浏览器对应发出 1 次目录请求。
- 发布版 MCP 通过真实 stdio 初始化并发现 4 个只读工具。根目录前两页各返回 1 条，子目录返回 2 条，浏览器对应发出 3 次目录请求。
- 断开 CDP 并空闲 32 秒后 Provider 仍在线。Gateway 重启后恢复了浏览器登记和 MCP 连接。关闭浏览器时 MCP 报告 Provider 离线，重启浏览器后自动恢复。Explorer 保持可用。
- 现有 Tunnel 拉起 MCP 和网页版 ChatGPT 端到端查询由用户验收。

## CS64 复测

1. 用已登录 115 的独立 Development Profile 启动 115 App Mode，加载发布版 `.output/chrome-mv3`，为该 Profile 开启本机 CDP。用同一路径覆盖解压版后，在扩展管理页重新加载 Cloud115，以便新版 Service Worker 生效。
2. 确保端口 18765 空闲，以便脚本用发布版程序启动和重启 Gateway。将 `CLOUD115_BROWSER`、`CLOUD115_DEV_PROFILE` 指向该浏览器及 Profile，`CLOUD115_CDP_PORT` 默认 9335。仅在测试进程传入 `PRG_LIVE_TEST=1` 和 `PRG_MCP_LIVE_TEST=1`，运行 `node tests/prg-live.mjs`。脚本会重启该 Profile，并在结束时还原扩展设置。
3. 在 Gateway 运行时，用 `Get-NetTCPConnection -LocalPort 18765 -State Listen` 核对监听地址为 `127.0.0.1`。测试只记录真实目录的条数和通过状态。
4. 如果已有 Tunnel Profile 在线，从网页应用分别调用 `get_gateway_status`、`list_providers` 和 `list_directory`，对照本机 CLI 的目录查询结果。分别记录本机 MCP、Tunnel 拉起和网页版 ChatGPT 三段的结果。
