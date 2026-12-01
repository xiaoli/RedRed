# 贡献指南

先按本地运行指南准备环境。提交变更时说明它解决的问题、涉及的节点或插件行为，以及实际验证过的平台和流程。 [本地运行指南](RUN_LOCALLY.md)

## 运行检查

```sh
npm ci
npm run build
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo test --locked --manifest-path src-tauri/Cargo.toml
(cd backend && mix test)
```

修改插件或工作流后，可以从代码审查示例验证内置插件安装、Agent 启用和整条工作流执行。复制到「我的工作流」后，可检查编辑和单节点测试。 [代码审查示例](RUN_LOCALLY.md#运行代码审查示例)

修改调度或运行界面后，可以从示例列表打开「会议纪要整理」，检查条件的两个出口、汇合、取消和历史回看。修改工作区存储后，检查复制示例、切换流程及重启恢复。Elixir 回归测试使用本机模拟的模型和 MCP 服务。 [会议纪要示例](RUN_LOCALLY.md#并行条件分支和运行历史)

## 代码位置

- [src](src/) 包含画布、系统设置、节点属性、工作流导入导出和状态管理。
- [src-tauri/src](src-tauri/src/) 包含 Tauri 桌面命令、文件对话框及导入导出、Elixir 进程管理和本机请求转发。
- [backend/lib/redred](backend/lib/redred/) 包含模型和 MCP 连接、Agent 与工作流执行、项目调度、工作区及运行记录。
- [examples](examples/) 包含应用内置的工作流示例和插件目录。
- [src/locales](src/locales/) 维护英中文案和示例的英文文本。修改界面文案时同步两套语言表，示例用原节点 ID 对应译文。桌面桥接和后台诊断使用操作发起时的语言。

报告问题时请带上操作系统、Node.js 和 Rust 版本、复现步骤、预期行为与实际行为。发布日志或样例前，请检查模型密钥、连接凭据和个人目录路径。
