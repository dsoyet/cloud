# Windows 开发环境

Windows 11 Enterprise 上已通过内置 Node.js 24.22.3、pnpm 11.25.0、WXT 0.21.5、Vite 8.4.1、SolidJS 1.9.20、UnoCSS 66.13.1 和 TypeScript 5.9.3 验证。Shell 可以运行内置 Node 并由 Node 再启动子进程。当前 Shell 未提供 npm、npx 或 Corepack。Setup.ps1 从当前命令和 Codex 暴露的 Node 路径发现运行时，不固化安装路径。

普通 Windows PowerShell 也可直接启动。脚本查询已安装的 Codex 运行时包来定位内置 Node 和 pnpm，已验证在没有 Codex 注入的 PATH 和 Node 路径变量时仍可启动 App Mode。

`Setup.ps1` 优先复用内置 Node 和可用 pnpm，找不到匹配的 pnpm 时从官方 GitHub Release 验证 SHA256 后解压独立版。脚本兼容用户已配置的 pnpm 管理 Node（由 PATH 解析）和便携式 Node，完全缺失时从 Node.js 官方发布目录校验并解压固定版本。下载回退分支有实现，在本机实际使用的是内置工具。锁文件、engines、packageManager 及 frozen-lockfile 用于复现。安装到 WindowsApps、注册表或永久 PATH 的步骤均未使用。

| 内容                             | 默认位置                                                   |
| -------------------------------- | ---------------------------------------------------------- |
| pnpm 工具与备用 Node             | `%LOCALAPPDATA%\Cloud115\Tools`                            |
| pnpm store、工具缓存、截图       | `%LOCALAPPDATA%\Cloud115\Cache`                            |
| 开发、正式浏览器 Profile         | `%LOCALAPPDATA%\Cloud115\Profiles\Development` 与 `Client` |
| 正式扩展安装目录                 | `%LOCALAPPDATA%\Cloud115\Extension`                        |
| 工程依赖、产物与临时测试 Profile | 项目 `node_modules`、`.output` 以及 Windows 临时目录       |

WXT Solid 模板采用官方 Solid 模块和 UnoCSS 模块。从 Node 24.22.3 开始接受同一 LTS 大版本内更新的 Node，pnpm 固定精确版本。PowerShell 下载缓存临时目录由系统提供。WXT 开发与浏览器发布走同一份应用源代码。

参考 [WXT 安装](https://wxt.dev/guide/installation.html)、[WXT 框架](https://wxt.dev/guide/essentials/frontend-frameworks.html)、[WXT UnoCSS](https://wxt.dev/unocss.html) 和 [pnpm 安装](https://pnpm.io/installation)。
