# Cloud115

- Codex Project 根目录由当前工作空间确定。Git 仓库可位于其子目录。执行任何 Git 命令时，在同一 Shell 设置 GIT_CONFIG_GLOBAL 为项目根目录的 .gitconfig 绝对路径，并设置 GIT_CONFIG_NOSYSTEM=1。项目配置缺失时停止 Git 写入。提交前核对生效的作者与提交者身份。保留仓库本地配置及已有远程历史。
- 旧 UserScript 仓库仅用于读取参考。遵循当前 Codex Project 的原生目录及 smolvm 指引。
- 运行时用户数据使用 Windows LocalAppData 下的 Cloud115。缓存、工具、开发资料和正式资料分开。使用系统临时目录做测试。浏览器资料、凭据、缓存及构建产物禁止提交。
- 保留 115 原生认证、传输和播放器。真实文件删除、移动、覆盖和大规模传输须经用户授权。
- 使用固定的 Node、pnpm 和锁文件。运行类型检查、生产构建、单元测试和浏览器冒烟测试，并在文档记录仍待确认的真实账号场景。
