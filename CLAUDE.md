@AGENTS.md

# 天枢改动入口

天枢沿用 T3 的会话和驱动。共同约束见 [AGENTS.md](AGENTS.md)，跨层接口、数据归属与回退见[架构](docs/architecture.md)。

```text
apps/web/ + apps/desktop/            工作台交互和桌面外壳
  src/alma/ · src/herdr/             Web 布局适配、原生聊天和终端协作
integrations/remote-client/          桌面端远端工作台的上游版本、平台包和校验
integrations/herdr-core/             桌面端内置 Herdr Core 的上游版本、平台包和校验
integrations/alma/                   Go/MyGo 设计数据、可选消息视图的版本与构建入口
apps/mobile/ · tianshu-pocket/       两个独立的移动入口，后者另有连接服务
packages/client-runtime/             命令、连接与客户端状态
packages/contracts/src/              载荷、返回值、受保护操作，双方共同依赖
apps/server/src/
  ws.ts · auth/ · TianshuRpc.ts      连接、鉴权、扩展分发
  collab-rooms/ · swarms/            聊天协作和团队任务
  dynamic-workflows/ · orchestration-loops/ · plans/   工作流、编排与计划
  mcp/ · vibe-learning/ · dailyNotes/  工具入口、知识服务、每日笔记存储
  herdr/                             本机 Core 适配、原生记录与附件、团队恢复和回传核对
  orchestration-v2/ · provider/      事件提交与执行，调用原生驱动
packages/provider-direct/            远端 Claude、ZCode、DSH、MiniMax Code、Antigravity CLI、Alma 和 WorkBuddy 的原生会话、附件与旧 ID 转换
packages/provider-*/ · bridges/       按协议隔离不同运行时
scripts/                             测试、升级检查与同步工具
```

- 新增操作从 `contracts/src/tianshuRpc.ts` 定义契约，核对 `clientRpcPermissions.ts` 和服务端 `auth/RpcAuthorization.ts`。接入服务与 `TianshuRpc.ts`，客户端通过 client-runtime 调用。验证角色允许和拒绝、远程重连以及相关入口。
- 改协作先定位对应服务，查 WebSocket 和 MCP 是否共享实例。改驱动看[接入指南](docs/internals/adding-a-provider.md)，验证启动、续接、取消和错误回报。勿把驱动差异写进 UI 或协议包。
- `vp run sync:alma` 校验上游文件。`vp run build:alma --check-design` 复核 Go 设计数据和锁定的 Alma 会话函数。`vp run build:alma` 单独构建阅读模式。工具共用 `alma/ConversationTools.tsx`，验证原布局往返、审批和发送。Herdr 读取需 `terminal:read`，操控需 `terminal:operate` 且由宿主启用。保持启动参数和工作目录在服务端，验证断线、地址重用、冷启动、父子关系和回传隔离。带附件的操作另查 `orchestration:operate`。用 `vp run check:herdr` 验证真实协议。
- 新建单智能体聊天在未显式设置 `VITE_TIANSHU_HERDR_CHAT=0` 时默认优先走 Herdr 原生会话（同时支持 Alma 与 Alma Go 布局）。桌面端在 `herdr/desktopCore.ts` 中零配置自动启停内置 Core（保留可选 `desktop.json` 覆盖），自动发现本机已安装的 Alma 兼容 CLI（`claude`、`codex`、`agy`、`grok`、`opencode`、`pi`、`omp`、`amp`、`devin`、`hermes`），从工具菜单或命令面板进入「原生终端」（`/herdr`）。核对项目权限、工作目录及过期操作。测试普通新建、首条确认、父子协作、保留原有输入框及切回旧会话。消息只取已核实的原生记录，无记录解析器的 CLI 直接显示实时画面，不把终端屏幕当回复。
- 改每日笔记从 `apps/web/src/dailyNotes/` 的界面、编辑器或存储接口进入。上游算法在 `lody/`，由 `vp run sync:lody` 校验。升级先读[上游更新](docs/operations/upstream.md)，保留来源、锁定版本与回退点。
- 在隔离工作树执行 `vp test run <受影响的测试文件>` 和 `vp run check:changed <基线>`。涉及界面走真实客户端。禁止写正式库或公开私有配置、会话与凭据。调整边界时同步两个入口和架构文档。
