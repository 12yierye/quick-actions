# quick-actions

DSH 插件：在会话标题栏右侧加一个快捷操作按钮。

- 「在终端中打开项目」使用当前工作区目录。
- 每个工作区有自己的命令列表（例如 Build、Dev），在对应目录打开终端执行。
- 菜单中的齿轮打开编辑对话框：增加、修改、删除、恢复默认。
- Windows 优先用 Windows Terminal，回退到 PowerShell；macOS / Linux 使用系统终端。
- 可选：若装有待办插件，菜单可以直接打开待办面板。

命令列表写作插件 `Config` 的 `quickActions` 字段（volatile），保存在 profile 的 `cordis.patch.yml`，没有额外的设置页。

## 安装

Windows 下双击 `install.cmd`，选择 DSH Desktop 或 web profile；或运行 `powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -Target desktop`。手动安装：把本目录复制到 `~/.dsh/profiles/<profile>/plugins/dsh-quick-actions`，在 profile 的 `package.json` 加入 `"dsh-quick-actions": "link:plugins/dsh-quick-actions"` 并把它加入 `dsh.profile.bundles`，再运行 `pnpm install`、重启 DSH。

内部包名和 Loader id 仍是 `dsh-quick-actions`，用于兼容已有 profile。

## 限制

- 按钮只出现在已打开会话的标题栏；空白的新会话页面没有。
- 工作区以持久 workspace id 为键；未登记目录回退为 `path:<目录>`。
- 面向 DSH 0.3 系列（当前 0.3.0-rc.5）；Host / Client 文件更新后可能需要重启或刷新。

## 文件

`index.js`（Host：Config、路由、终端启动）、`client.js`（按钮、菜单、编辑对话框）、`package.json` / `cordis.patch.yml`、`locale/*.json`、`icon.svg`、`install.ps1` / `install.cmd` / `uninstall.cmd`、`LICENSE`。
