# Cloud115

## 115 网盘接入 ChatGPT

1. 在 CS64 连上现有 WireGuard，打开已登录的 115 浏览器并加载 Cloud115 0.4。扩展默认连接 `ws://192.168.64.1:18765/ws`。
2. 在 ChatGPT 中连接 `https://sha.dsoleaf.top/mcp/cloud`，用现有 Authelia 账号授权。连接后先调用 `list_providers`，再用其返回的 Provider ID 查询和管理文件。

生产侧只有一个 `cloud-server` 进程，同时处理 MCP 和 PRG。115 的登录状态由本机浏览器持有。部署、工具和 Edge 磁力链接接入见 [服务文档](resource-gateway/README.md)。

## Explorer 界面

在 Windows 上以 115 浏览器 App Mode 运行网盘。Explorer 视图提供缩略图、目录树、分页和全屏图库。使用「115 官方界面」可继续使用原生文件管理、上传、下载和播放入口。

点击顶部路径中的「根目录」可以打开目录树。右侧的月亮按钮可开启深色主题，主题选择会在下次打开时保留。

封面优先按文件 ID 从本地读取，115 更换封面地址时仍可复用。同一个浏览器 Profile 里旧 Explorer UserScript 的封面也可直接读取。缺失的封面按至少 400 毫秒的间隔逐张下载。将鼠标移到顶部计数上可分别查看 115 接口请求、封面下载请求和本地封面命中。

在 Explorer 中点击视频会在当前页打开旧 Explorer 播放器，关闭后回到原目录和分页。播放不可用时可在当前页切换至 115 官方播放器。

播放器沿用旧操作。空格播放或暂停，`M` 静音，`F` 全屏，`V` 切换 SBS 180° / 2D，`Q` 或 Esc 退出。上下箭头切换同目录视频，左右箭头长按快进或快退，`A` 开关自动连播，Delete 或 Enter 从本次播放队列移除当前视频。

## 开发

在项目目录内运行：

```powershell
./scripts/Setup.ps1
./scripts/Dev.ps1
pnpm inspect --port 9335
```

Setup 复用符合版本要求的内置 Node.js 和 pnpm。Dev 检测已安装的 115，使用本地开发 Profile，并自动加载 WXT 开发产物。第一次使用时在 App Mode 窗口人工登录。若 115 启动后停在首页，点击「存储」进入网盘文件页。可以用 `-BrowserPath` 指定浏览器，`-Port` 指定本地 CDP 端口。

WXT 自动监听源文件变化。开发服务使用本机 3000 端口。如果已有开发会话，在原终端按 Ctrl+C 结束后再启动。开发中的完整扩展重载可用 Alt+R，或在浏览器扩展页点击「重新加载」。诊断默认记录结构、状态和控制台级别计数。需要图片时可显式传入 `pnpm inspect --screenshot`，截图保存在 Windows 本地应用缓存，可能包含可见文件信息。

```powershell
pnpm typecheck
pnpm lint
pnpm format
pnpm test
pnpm build
pnpm test:browser
pnpm zip
```

浏览器自动化启动一个空白临时 Profile，使用模拟目录和播放路由。设置 `CLOUD115_BROWSER` 可指定用于自动化的 115 可执行文件。

## 安装和更新

运行 `pnpm build` 生成正式扩展，然后运行 `./scripts/Deploy.ps1 -Action Install`。安装脚本复制扩展至稳定目录、创建开始菜单中的 Cloud115 快捷方式，并为正式 Profile 打开扩展管理页。开启开发者模式，选择「加载已解压的扩展程序」，使用脚本输出的扩展目录。如果已经通过该目录加载，更新时重新构建、运行 `-Action Update`，然后在管理页重载 Cloud115 并刷新网盘。也可运行 `pnpm zip` 生成归档。

卸载时运行 `./scripts/Deploy.ps1 -Action Uninstall`，并在扩展页移除 Cloud115。正式 Profile、登陆状态和已有网盘文件保留。需要使用浏览器原默认 Profile 时，可在部署时显式传入 `-DefaultProfile`。正式快捷方式使用 App Mode，未开启调试端口。

## 文档

- [原项目分析](docs/legacy-analysis.md)
- [开发环境报告](docs/development-environment.md)
- [浏览器兼容性与测试结果](docs/browser-compatibility.md)
- [功能迁移清单](docs/migration-status.md)
