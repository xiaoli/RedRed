# RedRed

RedRed 是一款可视化多 Agent 工作流桌面应用。你可以在画布上连接输入、Agent、条件和输出节点，让每个 Agent 使用自己的模型、指令和插件。

## 快速开始

安装 Node.js 22.12 或以上版本、Rust 1.90 或以上版本，以及当前系统的 Tauri 开发依赖。在仓库根目录运行下面两条命令。 [本地运行指南](RUN_LOCALLY.md)

```sh
npm ci
npm run tauri:dev
```

RedRed 默认使用英文。通过顶部工具栏的语言菜单即可切换为简体中文，应用会记住选择。内置示例随界面切换，复制后按复制时的语言保存在「我的工作流」。 [界面语言](RUN_LOCALLY.md#界面语言)

从左侧「示例工作流」打开「会议纪要整理」或「代码审查流程」。在运行面板选择已配置的兼容模型。代码审查流程可以一键安装随应用提供的审查插件。 [示例插件](examples/plugins/code-review/) · [会议纪要示例](examples/parallel-notes.workflow.json) · [代码审查示例](examples/code-review.workflow.json)

点击「复制为我的工作流」可以在个人列表中编辑示例。「我的工作流」也可以新建、重命名、复制和删除工作流。画布会自动保存到本机，重启后恢复上次打开的工作流。工具栏的「运行历史」可以回看本机的运行结果。 [本地运行指南](RUN_LOCALLY.md)

## 架构

- **Workflow** 是由节点和有向连线构成的图。独立节点可以并行运行。条件节点读取上游 JSON 的顶层布尔字段，沿「是」或「否」出口传递结果。汇合节点按连线顺序接收实际到达的结果。
- **Agent** 保存模型、角色、系统指令、输出格式和零到多个已启用的插件。输出可以是文本，也可以是经本地 JSON Schema 校验的 JSON 对象。多个 Agent 可以引用同一个已安装的插件包。
- **Plugin** 是从目录安装的扩展包，可以包含 `SKILL.md` 技能和 MCP 连接。技能提供工作说明，MCP 连接把服务器上的可调用工具提供给 Agent。 [插件设计与格式](docs/AGENT_PLUGINS_DESIGN.md)

工作流可以导入和导出为 JSON。导入会在「我的工作流」中新增一项。随工作流共享的是节点、连线、输出 Schema、模型引用和插件 ID。模型凭据与 MCP 配置存放在当前安装的应用中。运行时，RedRed 会把输入和输出 Schema 发给所选模型，并按工具调用把参数发给对应的 MCP 服务器。

## 参与开发

界面使用 React、TypeScript 和 React Flow，桌面应用和执行器使用 Tauri 与 Rust。参见 [贡献指南](CONTRIBUTING.md) 和 [路线图](TODO.md)。

RedRed 采用 [MIT 许可证](LICENSE)。React Flow 的致谢和许可见 [第三方声明](THIRD_PARTY_NOTICES.txt)，应用内也可在「系统设置 → 关于」查看。
