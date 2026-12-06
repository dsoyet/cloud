# Explorer 源码分析

迁移基线为原 Explorer 的 `2b01bb4` 及工作树中的 5 处未提交修改（App、FileCard、VideoPlayer、api、coverCache）。同时审阅源码、产物头、README、构建地基、依赖锁和历史。提交历史用于解释功能演进，迁移以工作树为准。

| 模块                            | 实现与去向                                                                                                                                                                                                                                                                           |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| App                             | Solid 信号保存当前目录、列数、分页、全屏、目录面板及播放状态。createResource 请求每页 100 项，显示目录和视频。复用状态与加载结构，目录和列数改用扩展 Storage。                                                                                                                       |
| Breadcrumb、Grid、FileCard      | 路径跳转、根目录打开目录树、2–10 列控制、角标请求数、16:9 封面、文件名省略、目录导航及点击播放。复用 JSX 和样式。原 Grid 的分页计算读取响应式 props 时固化为常量，改为响应式派生。                                                                                                   |
| Fullscreen                      | F 切换、Esc 退出、深色自适应缩略图面板。原末尾普通三元表达式在组件初始化后可能不响应；原目录检测对常见 cid 布局也不可靠。复用样式并改为 Show 与浏览器 fullscreenchange。                                                                                                             |
| TreePanel、tree                 | 根目录下最多三层目录树，逐个发请求、间隔至少 300 ms、localStorage 永久快照及手动刷新。复用树面板，按需展开子目录，限制自动请求，扩展本地缓存支持刷新。                                                                                                                               |
| api、coverCache、requestCounter | 带会话的目录列表、封面生成 POST、原图或 SHA 回退、串行预取 IndexedDB 封面、失败回退、网络次数及缓存诊断。工作树新增每批 5 个自动补封面、异常图片清理及失败回退。改用固定 Worker 消息、保留有界缓存。                                                                                 |
| VideoPlayer、player、subtitle   | Babylon SBS 180°/2D 与 WebXR、HLS，镜头与缩放，音量/静音、暂停、快进、F/V、Esc/Q、自动搜字幕，ASS 候选及 SRT 解析。工作树新增进度、按名自然排序的目录播放列表、上下首、A 连播、Delete/Enter 移出当前播放队列及长按快进。此组依赖私有取流和自研播放器，交给官方播放器，详见迁移差异。 |
| Toolbar、awesome-script         | Toolbar 是未引用的早期工具栏，Ctrl+滚轮只是提示。awesome-script 是未进入 Rollup 的示例，展示 toast 和拖动 Panel，使用 GM_addStyle 及 CSS Modules。无须迁移。                                                                                                                         |

入口匹配 115.com 全站，每 500 ms 等待 .h-screen.flex，隐藏站点根节点并挂独立 UI。全局 CSS 同时隐藏侧栏、sticky、广告与滚动区，有误伤原生登录、上传和转码入口的风险。没有 SPA 监听、iframe 去重和完整卸载。原 player 将部分 onCleanup 放入异步初始化，另有未移除的键盘监听、并发字幕查找及对象 URL 泄漏风险。新入口只增强网盘文件页，使用隔离世界和独立样式，保留切回官方界面的入口。

Rollup 打包 IIFE 并注入 UserScript metadata，把 VM DOM/UI 映射到远程 require；Babel 转换 Solid JSX、TypeScript 和 runtime helpers；PostCSS 做 calc、嵌套和 UnoCSS；UnoCSS presetUno 主要用于模板，业务样式大多是内联样式。package scripts 负责监听、clean、build 和 lint。ESLint flat config 使用 JS/TS 推荐规则和 Prettier，Husky 执行 lint-staged。保留核心规范与 .editorconfig，交由 WXT/Vite 和 UnoCSS 模块构建。

Explorer 正式入口未调用 @violentmonkey/dom / @violentmonkey/ui，元数据和构建配置仍声明它们。示例的 UI 包安装版本 0.7.9，其中全局样式分支以 typeof 检查 GM_addStyle，Shadow DOM 分支可使用标准 DOM。示例的 GM_addStyle 仍要迁移；新扩展使用 WXT 的 Shadow Root，因此不需该 UI 包。@violentmonkey/dom 的可卸载观察工具可以随扩展本地打包。未使用的 passportapi、hls.js 和 Babylon 远程代码不进入 MV3 包。

历史从 `7e2a7d6` 的 Solid API 文件管理起步，`d27a583` 增加过滤和图库，`91f4f3f`/ `f5fe934` 增加官方 HLS 数据上的自研播放器和 VR，`2ec88e0` 增加字幕，`fe0a488` 加入目录树、图片缓存和请求监控，`5697442` 至 `2b01bb4` 调整退出、FOV 和快进。
