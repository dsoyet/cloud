# 验收

- Windows 用 `cargo test --workspace --locked` 和 `cargo clippy --workspace --locked --all-targets -- -D warnings` 验证路由、并发、断连、生命周期、工具与批量结果。
- `pnpm test:server` 运行单一发布程序，验证 JWT、拒绝无权限请求、MCP 调用、两个 Provider 共享限流与冷却、批量部分失败和停止重放。
- 扩展使用 `pnpm typecheck`、`pnpm lint`、`pnpm test`、`pnpm zip` 和 `pnpm test:browser` 复测 Explorer。
- 生产验收检查 systemd `ExecStart`、进程树、包的唯一可执行文件、两套监听地址、健康检查、MCP 元数据及未认证请求。真实 OAuth、浏览器重连和账号操作的实测结论应单独记录。
- 真实修改仅用于专用测试目录。云盘接口没有公开稳定契约，各类回收站、分享、标签与离线上游响应以实际账号验证为准。
