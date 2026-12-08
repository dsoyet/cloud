# 验收

## 上海生产与 CS64 实测

2026-12-09，上海阿里云激活 NixOS 第 18 代。切换前以在用代次的原始配置为基线，预激活确认只修改 Cloud、Caddy 路由、WireGuard 防火墙规则和 Authelia 客户端。切换后 Caddy、Authelia、Mail MCP、Trading MCP 与 WireGuard Portal 仍在运行，Mail、Trading 和天勤的公网 MCP 入口均保持预期的 401。已将与第 18 代匹配的部署配置保存到服务器的 `/var/lib/nixos-deploy/aliyun-cloud`。

- Nix 安装包的 `bin` 只含 `cloud-server`，`cloud.service` 的 `ExecStart` 直接指向该文件。进程树只有一个进程。回环 HTTP 和 WireGuard WAMP 两个监听均归同一 PID。
- 公网保护资源元数据返回 200，缺少令牌的 MCP 请求返回带资源发现地址的 401。采用正式 Cloud115 客户端以及 ChatGPT 的回调地址发起 PKCE 授权，会进入现有 Authelia 登录页。发现文档声明支持刷新授权。
- CS64 上的 Cloud115 0.4.1 通过 WireGuard 自动登记。云服务重启和 115 App Mode 浏览器重启均已实测恢复。开发浏览器关闭时，PRG 对该 Provider 返回离线错误。真实账号、会员字段、容量、目录列表、搜索、详情、路径、目录统计、标签列表、分享列表、离线任务及额度已验证。清空状态下的回收站列表也已通过实测。
- 在专用测试目录 `Cloud115Acceptance_1796747185714` 内通过真实浏览器会话验证了目录创建、复制、重命名、移动、进入回收站和恢复。测试目录保留以便复核。
- 用户暂缓接入网页版，尚未创建 ChatGPT 插件或签发该插件的真实访问令牌。浏览器的真实 OAuth 授权、刷新周期和网页版调用待验收。Edge 已验证模拟 Provider 选择与提交流程，未执行真实磁力下载；标签修改、星标变更、创建或取消实际分享及移除真实离线任务也未执行。

## 自动化复测

- Windows 用 `cargo test --workspace --locked` 和 `cargo clippy --workspace --locked --all-targets -- -D warnings` 验证路由、并发、断连、生命周期、工具与批量结果。
- `pnpm test:server` 运行单一发布程序，验证 JWT、拒绝无权限请求、MCP 调用、两个 Provider 共享限流与冷却、批量部分失败和停止重放。
- 扩展使用 `pnpm typecheck`、`pnpm lint`、`pnpm test`、`pnpm zip` 和 `pnpm test:browser` 复测 Explorer。
- Nix 验证包括 `nix flake check --no-build`、隔离构建正式 Cloud 包及 OVH 配置、构建 Aliyun 目标并预激活。OVH 配置仅在隔离环境构建。
- 真实修改仅用于专用测试目录。云盘接口没有公开稳定契约，各类回收站、分享、标签与离线上游响应以实际账号验证为准。
