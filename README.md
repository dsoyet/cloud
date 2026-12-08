# Cloud115

## 115 网盘接入 ChatGPT

1. 双击 `resource-gateway/target/release/prg-server.exe`。
2. 打开 115 浏览器，在 Cloud115 的「PRG 设置」勾选启用并保存。地址与 Provider ID 可使用默认值。
3. 使用已有的 OpenAI Secure MCP Tunnel。它会启动 `prg-mcp.exe`，随后即可在网页版 ChatGPT 调用已连接应用的只读工具。

首次从源码构建、配置已有 Tunnel 或使用 CLI，见 [Personal Resource Gateway](resource-gateway/README.md)。

PRG 是单用户、本机运行的实验性软件，不具备多用户安全隔离能力。在开放局域网或公网访问前，需要重新评估认证与授权设计。

## Explorer 界面

在 Windows 上以 115 浏览器 App Mode 运行网盘。Explorer 视图提供缩略图、目录树、分页和全屏图库。使用「115 官方界面」可继续使用原生文件管理、上传、下载和播放入口。

点击顶部路径中的「根目录」可以打开目录树。右侧的月亮按钮可开启深色主题，主题选择会在下次打开时保留。

封面优先从本地按文件读取，缺失的封面按至少 400 毫秒的间隔逐张下载。将鼠标移到顶部计数上可分别查看 115 接口请求、封面下载请求和本地封面命中。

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

WXT 自动监听源文件变化。开发中的完整扩展重载可用 Alt+R，或在浏览器扩展页点击「重新加载」。诊断默认记录结构、状态和控制台级别计数。需要图片时可显式传入 `pnpm inspect --screenshot`，截图保存在 Windows 本地应用缓存，可能包含可见文件信息。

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
