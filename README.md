# RedRed

**English** · [简体中文](README.zh-CN.md)

RedRed is a visual desktop app for designing and running multi-agent workflows. Each project has its own pannable, zoomable canvas, while built-in examples live in a separate Playground. Zoom in to edit Input, Agent, Condition, and Output nodes, then configure a model, instructions, plugins, and project knowledge for each Agent.

## Get started

The packaged macOS app includes the Elixir backend and starts it when you open RedRed. Closing the main window or quitting the app stops the backend and any running workflows. [macOS build instructions](RUN_LOCALLY.md#构建)

To run from source, install Node.js, Rust, Elixir, Erlang/OTP, and the system dependencies for Tauri development. From the repository root, run `npm ci`. [Development prerequisites](RUN_LOCALLY.md#准备环境)

Start the Elixir backend in one terminal.

```sh
cd backend
mix local.hex --force
mix local.rebar --force
mix deps.get
mix run --no-halt
```

Run `npm run tauri:dev` from the repository root in a second terminal. [Local development guide (简体中文)](RUN_LOCALLY.md)

RedRed defaults to English. Use the language menu in the top toolbar to switch to Simplified Chinese. RedRed remembers your choice. Built-in examples follow the selected language, and copied examples keep the language used when you copied them. [Interface language](RUN_LOCALLY.md#界面语言)

In **Settings → Model Providers**, enter the Base URL and API key for a Chat Completions-compatible provider and fetch its model list. If you already run Magpie on the same computer, you can choose **Connect local Magpie**. In the **Playground**, open **Quick Summary**, select an available model, and run it with the sample text. [Model setup](RUN_LOCALLY.md#获取模型和测试连接) · [Magpie setup](RUN_LOCALLY.md#连接-magpie)

## Build and run workflows

Try **Meeting Minutes** to see parallel branches merge into one result. **Code Review** can install its bundled review plugin with one click. [Example plugin](examples/plugins/code-review/) · [Meeting Minutes workflow](examples/parallel-notes.workflow.json) · [Code Review workflow](examples/code-review.workflow.json)

**Trial Launch Checklist** demonstrates automatic review and revision. A reviewer checks the tasks, owners, and deadlines, then sends feedback to the writing Agent when changes are needed. When the checklist passes review, the workflow outputs the approved version. If it reaches the review limit, RedRed keeps the latest draft and review feedback. [Run the trial launch checklist](RUN_LOCALLY.md#运行试用发布行动清单)

Open **Run history** to inspect failed or interrupted runs. When **Retry and continue** is available, RedRed resumes with the original workflow and inputs, reuses completed nodes, and continues unfinished branches and review rounds. [Resume a workflow run](RUN_LOCALLY.md#并行条件分支和运行历史)

Workflow inputs can load local UTF-8 text, Markdown, CSV, or JSON files. Save results from individual nodes, or export them as Markdown or JSON from the live run panel or run history. [File inputs and result exports](RUN_LOCALLY.md#使用本地文件输入工作流)

Choose **Copy to my projects** to edit a Playground example. Use the project tree to create projects, add workflows, and switch project canvases. RedRed saves each project's workflow layout and canvas view and restores them on the next launch. [Project canvases](RUN_LOCALLY.md#工作区画布)

Choose **Plan with AI** to generate a workflow draft from a natural-language goal. Review the graph, reuse project roles, keep generated Agents independent, or save generated Agents as new project roles. Add the draft to the canvas and test it before including it in a project run. [Plan a workflow with AI](RUN_LOCALLY.md#用-ai-规划工作流)

Open the **Role library** to create, edit, or copy Agent roles at the project level. In a workflow, pick a role from the node menu and click **Add node**. You can also save an existing Agent's settings as a project role. Nodes that share a role pick up subsequent changes. [Reuse project roles](RUN_LOCALLY.md#复用项目角色)

Import UTF-8 text or Markdown into a project's knowledge base and choose which documents each Agent can use. You can explicitly share individual documents with other projects. RedRed sends the selected content to the Agent's configured model service at runtime. [Project knowledge](RUN_LOCALLY.md#项目知识库)

Project settings support daily scheduled runs with saved inputs, workflow handoffs, and project scheduling rules while RedRed is open. Schedules use the computer's local time, and run history records the trigger type. [Daily project schedules](RUN_LOCALLY.md#设置项目每日定时运行)

## Architecture

- **Project** owns an independent canvas, a set of workflows, and reusable Agent roles. The canvas loads the workflows for the selected project. During a project run, handoff connections can pass upstream outputs to downstream inputs. Projects can schedule ready tasks in arrival order or prioritize ready tasks from higher-priority workflows.
- **Workflow** is a directed graph of nodes and connections. Independent nodes can run in parallel. Condition nodes read a top-level Boolean field from upstream JSON and route results through a Yes or No branch. When review loops are enabled, a failed review can send work back to a writing Agent for a configured number of rounds. Nodes that combine inputs receive results in connection order.
- **Agent nodes** have their own names and can store their settings directly or reference a project role. They can return text or JSON objects validated locally against a JSON Schema.
- **Agent roles** store the model, role description, system instructions, output format, enabled plugins, and selected knowledge for nodes that share those settings. Removing a role turns its linked nodes into independent Agents with their current settings. Moving a workflow to another project copies its required roles as needed, and new role copies start with an empty knowledge selection.
- **Project knowledge** consists of local UTF-8 text documents. Users choose which documents in the current project, or shared with it, each Agent can read. Selected knowledge is sent to the configured model service at run time.
- **Plugin** is an installable directory package that can contain `SKILL.md` skills and MCP connections. Skills provide task instructions. MCP connections expose tools provided by external servers. [Plugin design and format](docs/AGENT_PLUGINS_DESIGN.md)

React, TypeScript, and React Flow power the interface and canvas. Rust provides the Tauri desktop bridge, including native windows, file dialogs, workflow import and export, Elixir process startup and shutdown, and local communication between the interface and backend. Elixir runs workflows and Agents, tests model connections, manages plugins and project knowledge, dispatches scheduled runs, and stores the workspace and run history. [Plugin runtime](docs/AGENT_PLUGINS_DESIGN.md#agent-运行)

Workflows can be imported from and exported to JSON. Imports go into the current project or the default **My Workflows** project. An export includes nodes, internal connections, output schemas, model references, plugin IDs, and the portable settings for referenced roles. On import, RedRed reuses matching roles or creates local copies. Knowledge documents and their IDs, model credentials, and MCP connection credentials stay with the local installation. The local workspace also stores project placement, handoffs, and canvas views. At runtime, RedRed sends input and output schemas to the selected model and tool-call arguments to the corresponding MCP server.

## Contributing

See the [local development guide](RUN_LOCALLY.md), [contribution guide](CONTRIBUTING.md), and [roadmap](TODO.md).

RedRed is licensed under the MIT License. Licenses for React Flow, MCP, and the YAML parsing dependencies are available under **Settings → About**. [MIT License](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.txt)
