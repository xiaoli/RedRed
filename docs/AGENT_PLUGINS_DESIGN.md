# Agent 与插件

一个工作流包含节点和有向连线。Agent 节点配置模型、角色、系统指令和已启用的插件 ID。插件在应用内安装一次，可以分配给多个节点。

项目可以保存可复用的 Agent 角色，集中保存角色指令、模型、输出格式、插件和所选知识资料。Agent 节点引用项目角色时，修改会同步到同一项目中引用该角色的其他节点。工作流文件保留角色配置副本，供导入时恢复角色；项目知识资料和模型凭据仍按本机工作区规则管理。

| 术语 | 在 RedRed 中的作用 |
| --- | --- |
| Plugin | 可安装和卸载的目录包，包含技能、MCP 连接或两者。 |
| Skill | `SKILL.md` 中的可复用工作说明。 |
| MCP 连接 | 一个 MCP 服务器的连接配置。 |
| Tool | MCP 服务器暴露的可调用操作，有名称、说明和参数结构。 |

## 规范边界

RedRed 将插件打包、Skill 内容、外部资源与工具通信，以及项目权限和 Agent 挂载分别处理。前三类使用相应的开放规范，最后一类由 RedRed 定义。

| 层 | 参考规范 | 负责内容 |
| --- | --- | --- |
| Plugin 包 | [Agent Plugins 1.0.0](https://agent-plugins.org/specification) | 插件清单、目录结构，以及可选的 Skills 和 MCP 配置。 |
| Skill 内容 | [Agent Skills](https://agentskills.io/specification) | Skill 目录、`SKILL.md` 元数据和指令内容，以及可选的参考资料、脚本和资源文件。 |
| 外部资源与工具 | [Model Context Protocol](https://modelcontextprotocol.io/specification/2026-07-28) | MCP 服务器连接、Resources 读取和 Tools 调用等协议交互。 |
| 项目授权与 Agent 挂载 | RedRed 规则 | 项目资料访问、跨项目共享、Agent 选择及运行前授权检查。 |

这些规范互相配合，不把 Skill 指令、知识资料和可执行工具视为同一种权限。Skill 提供工作说明。知识资料提供任务上下文。MCP Tool 执行外部操作。能发现或读取某项内容，不自动代表获得其他类别的访问权限。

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

### RedRed 挂载规则

1. 插件安装到本机目录，表示它可供工作区引用，不会自动授权给所有 Agent。Agent 节点通过 `pluginIds` 引用已安装的插件包。引用的插件缺失时，应用会在模型请求发出前结束本次运行，并在运行记录中显示相关 ID。
2. 当前版本以插件包为挂载单位。Agent 引用一个插件时，该包中的全部 Skills 和 MCP 连接都会提供给这个 Agent。尚未支持单独选择插件内的 Skill 或逐个限制 Tool。之后增加细粒度选择时，仍以 Agent Plugins、Agent Skills 和 MCP 各自负责的格式和通信语义为基础。
3. 知识资料由项目拥有或明确共享。Agent 节点通过 `knowledgeIds` 选择资料。项目可访问性决定 Agent 是否有权引用，Agent 的显式选择决定资料是否进入该 Agent 的上下文。项目共享不会自动把资料挂载到项目内全部 Agent。
4. Elixir 在运行时重新检查所选资料的项目权限和用量限制。资料不可访问或已删除时，运行会在调用模型前失败。只有该 Agent 被授权并选择的资料会解析到模型上下文。
5. Skill 是模型使用的指令内容，不赋予文件系统、知识库或 MCP 工具权限。MCP 工具的可用范围来自 Agent 所引用插件中的 MCP 连接。细粒度工具授权和连接凭据管理仍在路线图中。
6. 本机项目知识资料以 RedRed `knowledgeIds` 和项目共享权限管理。远端 MCP Resource 使用其服务器提供的 URI 和访问机制。两者不能因内容形态相似而互换授权或持久化方式。

MCP 通过 `tools/list` 发现工具，并使用 `tools/call` 调用。RedRed 在发起调用前校验调用 ID、工具名称和参数，再将结果按调用 ID 返回给模型。运行记录会显示执行过的 Skill 和 Tool 名称。 [MCP Tools 规范](https://modelcontextprotocol.io/specification/2026-07-28/server/tools) · [Chat Completions 工具调用](https://cookbook.openai.com/examples/how_to_call_functions_with_chat_models)

当前版本使用 MCP Tools，尚未读取 MCP Resources。后续接入远端资料时，可用 MCP Resources 的 URI、枚举和读取机制访问服务器内容。资源如何呈现、何时读取以及是否进入 Agent 上下文，仍由 RedRed 的项目和 Agent 授权规则决定。MCP 连接本身不等于知识库共享授权。 [MCP Resources 规范](https://modelcontextprotocol.io/specification/2026-07-28/server/resources)

单节点试跑、手动工作流和定时项目都由 Elixir 执行。Elixir 读取 Streamable HTTP 的 JSON 和事件流响应，也可续接旧版 Streamable HTTP 的 GET 事件流。构建时对锁定的 ExMCP 1.8.1 应用一处兼容修复，保留连接地址路径及查询字符串末尾的斜杠。

工作流先检查连线和环路，再按依赖关系执行节点。单个上游的输出直接传给下游，多个上游的输出按连线顺序附上节点名称后合并。运行失败时会保留已完成节点的结果。

本地安装记录保存解析后的技能文本与连接配置。技能附带的脚本与资料、OAuth、插件更新和独立工具节点留待后续版本。卸载后，引用该 ID 的 Agent 会提示缺少插件，可以重新安装同 ID 的包或取消启用。
