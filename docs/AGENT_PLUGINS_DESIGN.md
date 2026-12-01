# Agent 与插件

一个工作流包含节点和有向连线。Agent 节点配置模型、角色、系统指令和已启用的插件 ID。插件在应用内安装一次，可以分配给多个节点。

| 术语 | 在 RedRed 中的作用 |
| --- | --- |
| Plugin | 可安装和卸载的目录包，包含技能、MCP 连接或两者。 |
| Skill | `SKILL.md` 中的可复用工作说明。 |
| MCP 连接 | 一个 MCP 服务器的连接配置。 |
| Tool | MCP 服务器暴露的可调用操作，有名称、说明和参数结构。 |

## 插件目录

RedRed 使用 Agent Plugins 1.0.0 的目录格式。`plugin.json` 必须存在，`skills/` 和 `mcp.json` 按需提供。首版从每个 `SKILL.md` 读取名称、说明和 Markdown 正文，MCP 连接支持 Streamable HTTP。 [Agent Plugins 规范](https://agent-plugins.org/specification) · [Agent Skills 规范](https://agentskills.io/specification)

```text
code-review/
├── plugin.json
├── skills/
│   └── review-checklist/
│       └── SKILL.md
└── mcp.json
```

`plugin.json` 声明插件 ID、版本和说明。`name` 是工作流保存的稳定插件 ID。

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
  "name": "code-review",
  "version": "0.1.0",
  "description": "使用统一清单审查代码并整理审查意见。"
}
```

技能的 YAML 前置元数据须包含 `name` 和 `description`。名称使用小写字母、数字和连字符，并与目录名一致。可以直接安装仓库附带的技能插件。 [代码审查插件](../examples/plugins/code-review/)

如插件需要调用外部能力，可在同一目录加入 `mcp.json`。下面的地址指向一个需另外运行的本机 MCP 服务。远程连接使用 HTTPS，本机回环地址也可使用 HTTP。 [MCP 传输规范](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports)

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
  "mcpServers": {
    "review-lint": {
      "type": "streamable-http",
      "url": "http://127.0.0.1:3101/mcp"
    }
  }
}
```

## Agent 运行

1. Elixir 后台在运行开始时按节点的 `pluginIds` 读取已安装插件，并按项目授权读取节点所选的知识资料。缺少插件时，应用会在模型请求发出前结束本次运行，并在历史中显示相关 ID。
2. Elixir 将已启用插件的技能说明加入相应 Agent 的模型上下文。它通过 `tools/list` 读取该 Agent 可用的工具，并为同名工具分配各自的模型调用名。 [MCP 工具规范](https://modelcontextprotocol.io/specification/2026-07-28/server/tools)
3. Agent 先校验一批调用的 ID、工具名称和参数，整批通过后才向对应的 MCP 服务器发出 `tools/call`。工具结果按调用 ID 回传给模型。完成后的节点记录显示技能和工具名称。 [Chat Completions 工具调用](https://cookbook.openai.com/examples/how_to_call_functions_with_chat_models)

单节点试跑、手动工作流和定时项目都由 Elixir 执行。Elixir 读取 Streamable HTTP 的 JSON 和事件流响应，也可续接旧版 Streamable HTTP 的 GET 事件流。构建时对锁定的 ExMCP 1.8.1 应用一处兼容修复，保留连接地址路径及查询字符串末尾的斜杠。

工作流先检查连线和环路，再按依赖关系执行节点。单个上游的输出直接传给下游，多个上游的输出按连线顺序附上节点名称后合并。运行失败时会保留已完成节点的结果。

本地安装记录保存解析后的技能文本与连接配置。技能附带的脚本与资料、OAuth、插件更新和独立工具节点留待后续版本。卸载后，引用该 ID 的 Agent 会提示缺少插件，可以重新安装同 ID 的包或取消启用。
