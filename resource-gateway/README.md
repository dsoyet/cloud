# Cloud115 服务端

阿里云 NixOS 运行一个 `cloud.service`。唯一生产二进制为 `cloud-server`，HTTP MCP 直接调用同一进程内的 PRG Router。目录和文件的业务请求在已连接的 115 浏览器中完成。

| 入口            | 地址                                         |
| --------------- | -------------------------------------------- |
| ChatGPT MCP     | `https://sha.dsoleaf.top/mcp/cloud`          |
| CS64 浏览器 PRG | `ws://192.168.64.1:18765/ws`，使用 WireGuard |
| 本机服务健康    | `http://127.0.0.1:18868/healthz`             |

安装 Cloud115 0.4 后会自动连接。选项页可查看状态、改地址或停用。已有 Profile 从原默认本机地址迁移到 WireGuard 地址，保留已分配的 Provider ID。多个浏览器 Profile 使用不同的 Provider ID，从 `list_providers` 确认目标。使用文本文件工具需要 Cloud115 0.4.2 或更新版本。

Edge 可解压加载项目中的 `edge` 目录。连接同一个 WireGuard 后，右键磁力链接并选择「发送磁力链接到 115 网盘」，在扩展按钮查看结果。多个 115 浏览器在线时，在 Edge 扩展选项填写目标 Provider ID，该值可从对应浏览器的「PRG 设置」复制。提交结果不明时，检查 115 已有离线任务再重试。

## 构建和运维

```sh
cd resource-gateway
cargo test --workspace --locked
cargo build --release --locked -p prg-mcp --bin cloud-server
```

在项目根目录执行 `pnpm test:server`，使用自签名的测试 JWT 和模拟 Provider 验证 HTTP 认证和内部调用。发布时按固定提交在部署仓库更新 `cloud.nix`，先构建 `nixosConfigurations.aliyun.config.system.build.toplevel`，再确认 `dry-activate` 的服务差异和回滚代次。

| 环境变量          | 默认或生产设置                                       |
| ----------------- | ---------------------------------------------------- |
| `CLOUD_HTTP_BIND` | `127.0.0.1:18868`，由 Caddy 转发                     |
| `CLOUD_PRG_BIND`  | 本机构建默认回环，生产为 `192.168.64.1:18765`        |
| `CLOUD_PRG_PEERS` | 生产设置为 CS64 的 WireGuard 地址                    |
| `CLOUD_API_RPS`   | 默认 10，范围 1–19                                   |
| `CLOUD_JWKS_URL`  | 本机 Authelia `http://127.0.0.1:9091/auth/jwks.json` |

服务端用 `systemctl status cloud.service` 和 `journalctl -u cloud.service` 查状态。用 `systemctl show cloud.service -p ExecStart -p MainPID -p ControlGroup` 核对唯一程序与进程树。升级回滚走 NixOS 代次。浏览器退出或登录失效时，MCP 仍可初始化并报告状态。

- [工具和 OAuth](docs/mcp.md)
- [进程和网络边界](docs/architecture.md)
- [协议](docs/protocol.md)
- [验收和已知限制](docs/acceptance.md)
