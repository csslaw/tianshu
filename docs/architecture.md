# 天枢的架构与改动边界

天枢维护用户能直接操作的工作台和多智能体协作。T3 提供会话、远程连接与执行框架，各运行时继续使用自己的协议和原生会话。定位改动时先确定谁拥有数据，再选入口。

```text
用户 → Web / 桌面 / 移动客户端 → client-runtime → WebSocket ─┐
                                                          ├→ 目标环境的授权与业务服务
智能体 → MCP 工具 → 工具权限与调用身份 ──────────────────────┘
                                              ├→ 会话命令 → 事件事务 → 执行队列 → 驱动 → 原生工具
                                              ├→ 领域服务 → 各自的持久化与订阅
                                              └→ Herdr 服务 → 本机 Core → 原生会话与父子协作
```

图中箭头表示调用。编译时客户端和服务端共同依赖 contracts。MCP 有独立的身份与工具权限检查，只有开放给工具的操作才走这个入口。随行客户端另有[连接服务](../tianshu-pocket/README.md)，需要单独核对支持范围。

## 找到负责的层

| 入口和实现                                                                                                                                    | 输入、输出和职责                                                                                     | 改动边界                                                                                             |
| --------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| [Web](../apps/web/src/) · [桌面](../apps/desktop/) · [移动](../apps/mobile/)                                                                  | 用户意图转为命令，快照和事件转为可操作的界面。桌面复用 Web，Electron 承接本机功能                    | 检查设置、快捷键、命令面板、深链接和返回路径。独立移动界面需另验。营销站只负责对外说明               |
| [客户端运行层](../packages/client-runtime/src/)                                                                                               | 指定目标环境，发送有类型的命令，把订阅和错误投影为客户端状态                                         | 跨客户端共用。连接、重连和授权反馈放这里，视图不持有远端凭据                                         |
| [协议](../packages/contracts/src/rpc.ts) · [扩展协议](../packages/contracts/src/tianshuRpc.ts)                                                | 声明方法名、输入、输出、错误和流。天枢扩展经同一个 `WsRpcGroup` 注册                                 | 协议包只依赖类型、校验与轻量辅助逻辑。保留方法名、兼容旧客户端，避免另一条传输协议                   |
| [WebSocket](../apps/server/src/ws.ts) · [权限](../apps/server/src/auth/RpcAuthorization.ts) · [扩展分发](../apps/server/src/TianshuRpc.ts)    | 识别连接、校验权限、把已解码请求交给服务，映射结果与错误                                             | 用户操作的最终授权在目标环境。扩展用同一组服务实例和中间件，连接断开不应创建另一套协作状态           |
| [协作室](../apps/server/src/collab-rooms/) · [蜂群](../apps/server/src/swarms/) · [子会话提案和工具](../apps/server/src/mcp/)                 | 成员、提案、发言和停止请求进入对应服务，输出协作状态与成员任务                                       | 聊天协作、团队分工各有状态。保留点名成员、不同运行时和独立会话的能力，避免把所有模式都强制建成父子树 |
| [编排循环](../apps/server/src/orchestration-loops/) · [动态工作流](../apps/server/src/dynamic-workflows/) · [计划](../apps/server/src/plans/) | 接受角色、执行条件、计划和用户决策，安排或停止任务                                                   | 执行前检查、确认、停止和恢复归业务服务。运行工作流脚本相当于执行本机代码                             |
| [知识](../apps/server/src/vibe-learning/) · [每日笔记](../apps/server/src/dailyNotes/)                                                        | 读写知识条目、图谱或笔记快照，返回内容、修订或冲突                                                   | 各自维护数据格式。知识操作还需遵守目标知识库的独立读写限制                                           |
| [会话内核](../apps/server/src/orchestration-v2/)                                                                                              | `Orchestrator` 决定事件，`EventSink` 事务保存事件、投影、回执和待执行项，`EffectWorker` 在提交后执行 | 会话状态有唯一写入路径。直接改投影或在决策期间执行外部命令会破坏回放和重试                           |
| [驱动](../apps/server/src/provider/) · [公共驱动接口](../packages/provider-core/) · [桥接](../bridges/)                                       | 把启动、续接、输入、取消翻译为原生协议，把结果转换为天枢事件                                         | 适配器处理版本、会话标识与能力差异。天枢线程和原生会话分别保存，不能靠解析显示文本推断全部执行状态   |

## 实际调用路径

**切换工作台。** [布局偏好](../apps/web/src/workbenchMode.ts)和侧栏分组保存在本地。现有 Alma 布局和经典布局保留。试用 Alma Go 时单独记住开关，关闭即恢复此前选择。三种布局共用聊天页、草稿、会话和工具。Web 与 Electron 共用渲染层，独立移动客户端沿用各自的布局。切换时无需转换用户数据。Alma 的[锁定文件](../apps/web/src/alma/upstream/)由同步工具生成，天枢的路由、翻译、工具栏绑定和主题适配留在外面。

**Alma Go 工作台。** 在构建时通过 [Go overlay](../integrations/alma/design.go) 调用上游 MyGo 控件。只把图标、配色、尺寸和按窗口宽度测出的布局规则存入[设计数据](../integrations/alma/workbench.json)。天枢用这些数据排版，保留 Web 和 Electron 的完整交互与无障碍语义。[标题栏](../apps/web/src/alma/GoTitleTools.tsx)与原工具栏共用[动作和权限状态](../apps/web/src/alma/ConversationTools.tsx)，折叠菜单沿用同一回调。新增能力接入天枢的命令或服务，避免引入 Alma 的账户、存储、路由或后台运行时。

**可选的 Go 阅读模式。** [阅读模式](../apps/web/src/alma/AlmaReader.tsx)按需加载从 [Alma 原生源码编译的 WebAssembly](../integrations/alma/)。界面复用上游的消息气泡、Markdown、日期分隔、主题和虚拟列表。Go 端接收当前会话已完成的用户与助手文字，最多 200 条，合计最多 100 万个 UTF-16 代码单元。独立的沙箱窗口只接收正文、角色、时间、界面语言和明暗偏好，不连接 Alma 服务或天枢 RPC。上游读不到工作台的浏览器存储。

草稿、实时输出、工具和审批仍由原聊天页管理。工作进行中或等待用户处理时始终显示完整时间线。构建时缺少模块或版本不符则隐藏入口，运行中加载失败仍可返回原会话。为避免升级牵连主应用，[Go 模块和外层布局分别升级](operations/upstream.md#编译-alma-阅读模式)。

**观察终端。** 「原生终端」页（`/herdr`，[Herdr 页](../apps/web/src/herdr/)）从工具菜单或命令面板进入，不再占一级侧栏。页面经[共享命令](../packages/client-runtime/src/state/herdr.ts)请求 [herdr.snapshot](../packages/contracts/src/herdr.ts)。目标环境检查 `terminal:read` 后，由[服务](../apps/server/src/herdr/)连接同一台机器上的 Core。先列出本地终端，选中后才读最近输出。每次读取都核对 Core 标识、地址与创建时间，防止旧地址被复用。视图隐藏或离开时停止刷新。

**单智能体原生聊天。** 构建和宿主开启后（未显式设置 `VITE_TIANSHU_HERDR_CHAT=0`，不限于 Alma Go 布局），[普通新建入口](../apps/web/src/herdr/NativeDraft.tsx)顶部提供明确的「原生聊天 (Herdr)」与「SDK 接入」双通道切换条（双向保留草稿）。Herdr 通道接管本地单智能体新会话，支持按会话选择模型、思考等级（effort）、权限模式（询问确认 / 自动放行）和斜杠命令（`/`），目录来自 [herdrCatalog.ts](../apps/server/src/herdr/herdrCatalog.ts)（异步后台探测 + 磁盘缓存 + 合并已就绪 Provider 模型，不阻塞快照），命令与技能来自 [herdrCommands.ts](../apps/server/src/herdr/herdrCommands.ts)（仅只读名称与一行简介）；选定的启动选项经服务端白名单校验后随会话索引持久化并在恢复时原样带回。「SDK 接入」通道保留远端账号、Worktree、PR 检出、多模型对比及原有工具链。已有线程不变更身份。原生会话跨已活跃项目统一聚合进侧栏「会话」列表、「待我处理」/「运行中」状态区及全局搜索，保留独立的 `/chat/$machine/$session` 路由与本地索引；`herdr.snapshot` 在指定 `projectId` 或启用 `chat` 时均需同时具备 `terminal:read` 与 `orchestration:read`。首条只在当前页面等到新 CLI 空闲才提交，碰到确认提示或离开后留作草稿。

[桌面宿主](../apps/server/src/herdr/desktopCore.ts)在桌面模式下零配置自动启停专用 Core（随包内置自 [integrations/herdr-core/](../integrations/herdr-core/)，并保留可选 `desktop.json` 覆盖）。未安装原生 CLI 时仍会启动 Core 供「原生终端」观察；已安装时自动从本机配置和常见安装目录发现 Alma 兼容的 CLI（`claude`、`codex`、`agy`、`grok`、`opencode`、`pi`、`omp`、`amp`、`devin`、`hermes`）。每次请求由服务端按项目 ID 读取现有项目目录，拒绝已删除和已归档的项目。项目读取和操作还分别检查 `orchestration:read` 和 `orchestration:operate`。发出操作时核对当前实例为该目录生成的绑定，防止切换或替换目录后把消息发错。应用重启后重新取得绑定，持久索引仍按项目独立保存。外部指定套接字的单项目方式继续可用。

[原生对话](../apps/web/src/herdr/NativeConversation.tsx)请求同一个快照，由[服务端](../apps/server/src/herdr/nativeChat.ts)根据受管进程和固定工作目录定位记录（`claude`、`codex`、`agy`、`grok`、`pi`、`omp` 读原生 JSONL，`opencode` 通过只读 `node:sqlite` 读 `opencode.db`）。返回用户与助手文字、工具名，按文件字节或消息序号分页。没有新内容时只回版本。正文留在 CLI。只有用户打开实时画面、CLI 需要处理或该 CLI 无记录解析器（`amp`、`devin`、`hermes`）时才请求屏幕。

**跨重启恢复。** 宿主可启用[独立索引](../apps/server/src/herdr/archive.ts)。每条会话单独保存首次及最新终端身份、父会话、结束标记、标题、附件引用及通过进程核实的原生记录位置和文件身份。范围（`v2-`）绑定到 Core、宿主标签、项目与工作区，首次打开时自动兼容迁移旧的 `v1-` 索引（仅复制，不删旧目录）。索引使用私有目录和原子替换。未开启时，只在服务进程内缓存已验证的文件。URL 和草稿仍按首次身份定位。操作必须匹配当前终端。

点击恢复后先核对原记录，再按父子顺序复用现有进程或用 Alma 的 `resumeArgs` 启动同一会话。已主动结束的旁支保持关闭。恢复只重建可继续对话的关系，未完成的派工、权限选择和自动回传都不重放。文件失效时保留索引，不按目录或时间猜另一份记录。

**原生附件。** 复用天枢的待上传文件、大小限制和授权预览。携带附件的消息还需 `orchestration:operate`。[服务](../apps/server/src/herdr/nativeFiles.ts)只接受待认领的 ID，在附件库保留原件，向固定工作区内的 `.tianshu-attachments/` 写入独立副本。CLI 接收相对路径。每条消息最多随附 8 KiB 的完整短文本或上传服务已生成的文档提取结果，超出预算的文件只传路径。图片、大文件及其他二进制文件由 CLI 按自身能力和权限打开。聊天按已登记的引用显示文件。未发送的本地文件和首次发送意图不写入草稿存储。

**远端 Claude 和本机客户端。** [原生驱动](../packages/provider-direct/)通过同一套会话命令接收来自工作台、协作室、蜂群、动态工作流、编排循环、移动端、定时任务和 MCP 的输入。远端工作台通过本机节点访问 Hub，在获授权的机器上运行 Claude Code。桌面端负责启动随包提供的客户端和处理账号输入，密码只在桌面 IPC 与本机节点之间传递。节点已有的登录和路由归节点管理。ZCode 走自身的 app-server，DSH 使用其本机服务，MiniMax Code 使用 `mcode exec --output-format stream-json`，Antigravity CLI 使用 `agy --output-format stream-json`，Alma 复用运行中的本地服务或按需拉起无头 `alma-server` 并通过 WebSocket `/ws/threads` 推流，WorkBuddy 调用随包内置的 CodeBuddy CLI（`--print --output-format stream-json --include-partial-messages`）。这些路径不要求本机 Core，也不会回退到 ACP。

[旧配置识别](../packages/provider-direct/src/settings.ts)保留实例 ID 和启用状态。仅转换已知的本地启动命令，其他自定义程序继续使用既有驱动。首次续接时须在执行记录写入前解析旧会话 ID，避免下一轮误判为原生历史丢失。远端会话同时核对 Hub、账号代次、机器和授权。失去访问权时保留本地对话记录，禁止转发到另一个账号。旧映射文件在尚有未迁移会话时仍需保留。

**原生协作。** [普通聊天和 Herdr 页](../apps/web/src/herdr/NativeSession.tsx)共用操作逻辑。`herdr.control` 另查 `terminal:operate` 和[宿主启动配置](../apps/server/src/herdr/native.ts)。[适配器](../apps/server/src/herdr/core.ts)把启动、发送、按键、中断和结束交给独立 Core。Core 持有终端和父子关系，各受管 CLI 自己执行、处理权限和保存记录。这个入口不经过 T3 的 provider 或 ACP。每次操作重新核对实例、创建时间、标签、程序参数和目录。客户端只选代理、终端和有限动作。禁止结束仍有活动子终端的父会话。

派工和回传均使用 Core 的 `caller`，只能在直接父子之间传递。默认由用户审阅再发送。单次勾选自动回传时，服务等待子轮结束，通过[上游解析函数](../apps/server/src/herdr/almaSessions.ts)定位当前进程记录。[回传核对](../apps/server/src/herdr/nativeReply.ts)只采用派工后精确匹配的最终文字，再查双方轮次和进程。超时、拦截、换轮或记录缺失时不猜测、不自动重发。原生 CLI 的权限提示交给用户。

工作区名只用于筛选，终端读取授权覆盖整台目标环境。Herdr 的终端文本不写入普通会话、执行事件、笔记或知识库。这里不开放 MCP 工具。原有协作室、蜂群、计划及工作流继续使用原有服务，历史会话、检查点和撤回逻辑不变。切回原布局只隐藏控制入口，关闭执行能力要撤下宿主配置，见[运行说明](operations/upstream.md#验证-herdr-core-升级)。

**保存每日笔记。** [页面](../apps/web/src/routes/_chat.daily-notes.tsx)进入编辑器。选区、键盘和拖放只改变本地编辑状态。[受版本控制的 Lody 代码](../apps/web/src/dailyNotes/lody/)给出编辑意图、光标位置和放置目标，控制器提供天枢的 DOM 几何、输入法接口和会话引用。Lody 代码不读服务器、业务凭据或项目目录。

[存储适配器](../apps/web/src/dailyNotes/store/rpc-repo.ts)把快照交给[共享命令](../packages/client-runtime/src/state/dailyNotes.ts)。服务端校验读或操作权限，扩展分发调用 [DailyNotes](../apps/server/src/dailyNotes/DailyNotes.ts)。日期对应 `<stateDir>/daily-notes/` 下的 `.loro` 快照、`.json` 修订和上一份 `.loro.prev`。服务端比较修订，客户端负责合并。替换键盘或拖放模块无需迁移笔记。

**启动一次智能体执行。** 跟踪 [Orchestrator](../apps/server/src/orchestration-v2/Orchestrator.ts) → [EventSink](../apps/server/src/orchestration-v2/EventSink.ts) → [EffectWorker](../apps/server/src/orchestration-v2/EffectWorker.ts) → [ProviderTurnStartService](../apps/server/src/orchestration-v2/ProviderTurnStartService.ts) → 对应 provider。回报作为命令进入同一条事件链。协作分工可以变化，线程、检查点和授权继续由宿主掌管。详见 [T3 内核](internals/overview.md)和[远程模式](internals/remote.md)。

## 典型改动

- **新增协作操作**。在所属服务实现行为，在扩展协议声明方法，核对[客户端权限表](../packages/contracts/src/clientRpcPermissions.ts)和服务端授权。扩展分发用 `RpcGroup.HandlersFrom<TianshuRpc>` 检查处理器覆盖。客户端用 `createEnvironmentRpcCommand`，若提供 MCP 工具则复用同一服务并单独校验工具权限。验证成功、拒绝、重复请求、取消和重连。
- **更换运行时**。优先复用运行时自带的客户端或服务，如 [Codex App Server](../packages/effect-codex-app-server/) 和[本机工作台客户端](../integrations/remote-client/)。新能力从[驱动入口](internals/adding-a-provider.md)接入，逐个标明支持范围。验证启动、原生续接、流式输出、中断和失败。UI 不直连进程。
- **改界面或跟进上游**。入口布局和视觉留在客户端。引入外部代码先按[上游更新指南](operations/upstream.md)区分包、协议、源码和历史移植。验证行为和交付许可，更新两个根入口与本页涉及的边界。

## 验收与交付

用隔离工作树和独立数据目录。协议或权限改动运行 `vp test run packages/contracts/src/rpc.test.ts apps/server/src/auth/RpcAuthorization.test.ts apps/server/src/ws.test.ts` 并加相关领域测试。笔记改动运行 `vp test run apps/web/src/dailyNotes apps/server/src/dailyNotes/DailyNotes.test.ts`，再到真实客户端验证。提交前对照改动基线运行 `vp run check:changed <基线>`。

对外只交付已核准的代码、构建产物和对应第三方声明。开发数据、缓存、真实会话、配对凭据、用户配置和测试录像都留在本机。修改存储或协议时，先验证旧客户端读写和旧版数据恢复，再安排升级。只要数据格式已经变化，单独回退程序可能无法恢复数据。

工作台改动按[上游复核步骤](operations/upstream.md#更新-alma-布局)验证布局往返、草稿、审批、协作和工具入口。终端改动需在隔离的 Core 中验证重连、只读权限与地址复用。详见[上游更新和复核方法](operations/upstream.md)。
