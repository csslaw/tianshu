# 跟进上游

更新的单位取决于接口是否独立。能直接安装的包跟包版本，能独立运行的工具通过协议连接，需要移植的文件才进入源码同步。先看[架构和数据归属](../architecture.md)。

| 来源                                                             | 现在怎样复用                                                                                      | 升级入口与边界                                                                                                               |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| [T3 Code](https://github.com/pingdotgg/t3code)                   | 天枢与其共用 Git 历史，客户端、会话内核和驱动均有本地改动                                         | 用下方命令检查整树或单个提交。优先选连同测试可以独立落下的修复。扩展注册与处理放在 `tianshuRpc.ts` 和 `TianshuRpc.ts`        |
| [星尘历史版](https://github.com/zds-xiaoxin/stardust-legacy)     | 中文化、界面与交互的历史来源                                                                      | 后续改动由天枢维护。新功能按独立提交评估，避免和 T3 重复合并同一段历史                                                       |
| [Alma](https://github.com/yetone/alma)                           | [锁定子集](../../apps/web/src/alma/upstream/)含原生设计参数、图标和早期 React 组件与逻辑          | `sync:alma` 按[来源表](../../scripts/sync-alma.ts)提取。保留天枢自己的路由、编辑器、工具入口和会话                           |
| [Herdr Core](https://github.com/herdrdev/herdr-core)             | [服务端适配器](../../apps/server/src/herdr/)直接连接目标环境上的 Core                             | 按协议代际和所需方法协商。天枢不内置 Core 二进制，只操作按宿主配置启动的终端                                                 |
| [Lody Today](https://github.com/LodyAI/Lody)                     | [锁定子集](../../apps/web/src/dailyNotes/lody/)含光标几何、提及键、快捷键、拖放、拖放测试和许可证 | `sync:lody` 根据[来源表](../../scripts/sync-lody.ts)生成。其余笔记代码仍是本地适配，尤其是会话引用、输入法接口、控制器和存储 |
| [OpenCode 预览代码](../../apps/web/src/components/files/office/) | T3 移植的 Office 预览实现，保留原许可                                                             | 优先跟进 T3 已集成的修复。独立 OpenCode 运行时走 provider，二者升级互不替代                                                  |
| Codex、Claude、ACP 等原生工具                                    | 由各自驱动和[桥接程序](../../bridges/)调用独立运行时                                              | 先测支持的协议和能力，再改适配器。生成协议的包用其自身生成脚本，检查协议差异及续接                                           |
| Loro、Lexical、Effect 等包                                       | 工作区依赖和 [pnpm 锁文件](../../pnpm-lock.yaml)                                                  | 核对[版本目录和补丁](../../pnpm-workspace.yaml)，同步验证受影响的包、原生构建和许可声明                                      |
| [只读参考仓](../../scripts/lib/reference-repos.ts)               | `.repos/` 内的 Effect、Alchemy 代码供开发时查阅                                                   | 按绑定依赖运行 `vp run sync:repos`。参考副本不进入产品依赖图                                                                 |

## 检查 T3、Alma 和 Lody

使用支持 `git merge-tree --write-tree --merge-base` 的 Git。首次在新克隆中先执行 `git remote -v`。没有 `upstream` 时运行 `git remote add upstream https://github.com/pingdotgg/t3code.git`，已有同名远程时先核对地址。保留完整 Git 历史，浅克隆可能缺少共同祖先。

```sh
vp run upstream:check --fetch
vp run upstream:check --compare "$(git rev-parse HEAD^)"
vp run upstream:check --recent 8 --path packages/shared/src
vp run upstream:check --pick 35bb4790b5
```

- `--fetch` 获取官方 T3 的 main，以及 Git 公共目录 `tianshu-upstreams/` 下独立的 `alma.git` 和 `lody.git` 裸仓缓存。也可传 `--alma <目录>` 或 `--lody <目录>`，读取自备仓已提交的 HEAD。
- 无参数时先核对本地 Lody 和 Alma 文件，再用当前 `upstream/main` 试合并。部分克隆仍可能按需获取缺失对象。T3 只比较已提交的 HEAD，忽略本地草稿。Git 会写临时对象，工作区、索引和本地分支保持原样。
- `--compare` 传入改版前的天枢提交号。它将这个提交和当前 HEAD 分别跟同一个 T3 版本试合并，列出新增和消失的冲突路径。示例对照上一提交。两次冲突总数相同时，具体文件也可能发生变化。
- `--recent` 每次检查 1 至 20 个非合并提交，逐个对照同一 HEAD。`--path` 筛选涉及该目录的提交，仍按整个提交试合并。`--pick` 接受上游历史中的单父提交。示例提交仅用于演示。
- `clean` 表示三方合并能产生有变化的结果，`unchanged` 表示结果和 HEAD 相同，`conflict` 表示需要人工处理。冲突返回非零，故障也会返回非零，须读具体报告。无匹配时不会列出候选。依赖前置提交、缺失测试和语义变化仍须审查。

接受某条候选时，在独立干净工作树先用 `git show <完整提交号>` 审查实现、测试、依赖和许可证，再用 `git cherry-pick -x <完整提交号>` 保留来源。先验证相关场景和 `vp run check:changed <原基线>`。发生冲突时可用 `git cherry-pick --abort` 撤销本次挑取。不要在有未保存改动的工作树中执行。

## 更新 Alma 布局

**内置布局与公共组件。** 配色、首页、气泡和工具栏尺寸及 Herdr 图标从 [alma.lock.json](../../apps/web/src/alma/upstream/alma.lock.json) 所指版本提取。切换条、消息边距、终端状态排序和输出跟随逻辑来自[移除 React 前的版本](https://github.com/yetone/alma/tree/0638cf75e8b56e1f0549473e4e60572a103a3b91)，后续原生版更新不会替换这部分。组件保留上游结构，路由、键盘操作、翻译和部分样式按天枢接口适配。

`vp run sync:alma` 校验本地摘要。`vp run sync:alma --fetch` 预览上游变更。使用已有仓可改为 `vp run sync:alma --from <目录> --ref <提交或分支>`，该仓须同时有上述历史版本。上游只有无关变化时保留原锁。审查差异、授权文件、导入和调用方后，在干净的独立工作树中用预览里的 40 位提交号更新。使用自备仓时写入和复核都加相同的 `--from <目录>`。

```sh
vp run sync:alma --ref <完整提交号> --write
vp run sync:alma --ref <完整提交号>
vp test run scripts/check-upstream.test.ts apps/web/src/alma apps/web/src/herdr apps/web/src/components/chat/canvasStore.test.ts
vp run scenarios scenarios/alma-workbench.e2e.ts --target web
vp run scenarios scenarios/alma-chat-width.e2e.ts --target web
```

同步工具只写清单内的文件及锁。天枢的本地样式和行为放在 `upstream/` 之外。遇到令牌缺失、许可变化或本地摘要不一致，先核对来源和转换脚本。验收时确认明暗主题、窄屏、经典布局、草稿和原有协作面板均可用。用宽窗口切换「适中」「宽」「全宽」，核对消息、阅读区与输入框是否一起变化。

### 复核 Alma Go 工作台

工作台使用已提交的 [workbench.json](../../integrations/alma/workbench.json)。普通开发和打包无须 Go。升级时用 [build:alma](../../scripts/build-alma-reader.ts) 在临时 Git 归档里通过 Go 的 `-overlay` 加入[提取入口](../../integrations/alma/design.go)。构建会在本机运行被选中版本的 Go 代码，先审查版本、依赖和许可。输入仅为示例控件，不启动 Alma 服务。天枢的命令、权限、项目和会话不进入生成物。

```sh
vp run build:alma --check-design
vp test run apps/web/src/alma
vp run scenarios scenarios/alma-go-workbench.e2e.ts scenarios/alma-go-actions.e2e.ts scenarios/alma-go-collaboration.e2e.ts --target web
```

已有本地 Git 仓库时可追加 `--from <目录>`。复核会用锁定版本重画控件并与生成物逐字节比较。检查窄屏工具、审批、会话面板、协作室和笔记。启动时保留原来的选择。试用入口在侧栏底部菜单和设置的外观页，退出试用应回到原布局。

### 编译 Alma 阅读模式

阅读器直接使用 [Alma 桌面版](https://github.com/yetone/alma/tree/main/desktop-native)的 Go 代码和它随附的 MyGo。需要 Go 工具链、Git 和 tar。首次构建会取源码和 Go 依赖，已备好仓库时用 `--from <目录>` 指向含锁定提交的 Git 仓库。实际读取已提交的源文件。先编译，再启动开发服务器或打包 Web 与桌面端。

```sh
vp run build:alma
T3_REQUIRE_ALMA_READER=1 vp run scenarios scenarios/alma-workbench.e2e.ts --target web
T3_REQUIRE_ALMA_GO=1 T3_REQUIRE_ALMA_READER=1 node scripts/smoke-desktop-app.ts --executable "$TIANSHU_EXECUTABLE"
```

桌面包要单独验收。Electron 会暂停隐藏窗口里的首次绘制，即使网页测试通过，桌面版仍可能无法显示。打包后将 `TIANSHU_EXECUTABLE` 指向桌面程序的可执行文件，再运行最后一行。测试用独立目录打开旧版示例库，切到新布局，进入阅读模式并等到 Go 完成绘制，再验证原布局、会话和草稿。

[构建脚本](../../scripts/build-alma-reader.ts)核对[独立版本](../../integrations/alma/source.json)和许可，从 Git 归档取出 `desktop-native`，用 Go 的 `-overlay` 指定阅读入口和消息适配。生成的压缩模块、运行时、第三方声明和版本标记在 `apps/web/src/alma/compiled/`，不进 Git。修改 Go 适配后要重建。跳过这一步仍可使用全部工作台布局、完整会话和 Herdr。

`vp run sync:alma --fetch` 还会检查 `desktop-native` 目录的 Git 对象。该目录变化时，单独审查 Go 依赖、许可及适配接口，即使外层布局文件没变。用 `vp run build:alma --update <已审查的完整提交号>` 同时更新 `source.json` 和 `workbench.json`，并编译可选阅读模块。检查生成物差异，重新运行工作台和阅读模式的复核命令。若上游改变接口或布局规则，先在隔离工作树内调整提取入口。回退时成对恢复两份 JSON，重建阅读模块即可，无需迁移数据。

## 验证 Herdr Core 升级

桌面安装包从[锁定清单](../../integrations/herdr-core/upstream.json)选取对应平台的发行文件，由[打包脚本](../../integrations/herdr-core/stage.mjs)在解压前核对 SHA-256，并在桌面端零配置自动启停（可用 `TIANSHU_HERDR_CACHE` 走离线缓存）。可用 `vp run sync:herdr-core` 校验清单、`vp run sync:herdr-core --fetch` 预览上游更新、`vp run sync:herdr-core --fetch --write` 在协议代际不变时更新清单。侧栏不再保留 Herdr 一级切换按钮，用户从工具菜单「原生终端」或命令面板进入 `/herdr`。参考[第 1 代协议](https://github.com/herdrdev/herdr-core/blob/v0.1.23/schema/README.md)。天枢服务连接本机 Core，使用非分帧 JSON-RPC。默认只调用 `hello`、`terminal.list` 和 `terminal.read`。普通终端请求最近 200 行，受管的活动终端只请求当前屏，避免回滚原生界面。输出上限为 64 Ki 个 UTF-16 代码单元。终端标题和输出可能含敏感信息，核对能读取该环境终端的所有客户端。

- 默认读取 `HC_SESSION` 所指会话或 `default`。Unix 依次采用 `XDG_RUNTIME_DIR`、可用的 `/run/user/<uid>`，再回到 `XDG_STATE_HOME` 或 `~/.local/state` 下的会话目录。Windows 使用命名管道。若在 Core 配置中指定了其他套接字，显式设置天枢服务进程的 `HC_SOCKET`。客户端无法传入路径。
- `vp run check:herdr` 使用本机 `hc` 启动独立的临时 Core，用本地样例检查观察、父子启动、单轮自动回传、双向发送、按键、退出、冷启动和再次派工，最后停止测试 Core。候选版本可用 `vp run check:herdr --binary <候选程序路径>` 验证。只使用可信的本机程序。
- 运行 `vp test run apps/server/src/herdr apps/server/src/auth/RpcAuthorization.test.ts`。在 Herdr 页用独立测试会话确认切换终端不串内容，隐藏页面停止刷新，断线清空，恢复后旧地址不会指向新进程。再验证已结束的终端、目标机器无权限、未启用 Core 时的行为。
- 不兼容时恢复原先可用的 Core 与配置。天枢常规会话独立工作，无需迁移或回写。测试用目录和终端输出不进入构建产物。

### macOS 桌面按项目启用原生聊天

先构建 Go 阅读器。打包时设置 `VITE_TIANSHU_HERDR_CHAT=1`，可同时设置 `VITE_TIANSHU_ALMA_GO_TRIAL=1` 作为首次布局。升级保留已有的布局选择，已有线程和待发送的旧草稿使用原通道。先用隔离数据核对两个项目的启动、切换、重开和附件，再在应用停止后备份旧包与资料。

在目标天枢数据目录的 `userdata/herdr/` 下准备 `desktop.json`。目录、文件只能由当前用户读写，分别使用 `0700` 和 `0600`，使用真实路径。示例中的路径、唯一归属标记及模型都需要按本机实际情况填写，至少开启一种 CLI，不要写入凭据。

```json
{
  "version": 1,
  "owner": "replace-with-unique-id",
  "core": "/path/to/hc",
  "codex": {
    "program": "/path/to/codex",
    "sessions": "/path/to/codex-home",
    "model": "local-model"
  },
  "claude": { "program": "/path/to/claude", "sessions": "/path/to/claude-home", "model": "haiku" }
}
```

宿主提供 `HC_SOCKET` 时优先采用下方单项目方式。否则桌面服务按私有配置启动专用 Core，使用独立的套接字、索引与状态。两种 CLI 仍使用本机账号和工具权限。不会扫描项目树，只有查看或操作当前项目时才核对目录。新建聊天右侧可切换项目。历史和附件在对应项目内打开。不要从客户端传入目录或 CLI 命令。

停用时先结束运行中的工作并退出应用。保留目录及原生记录，把 `desktop.json` 移到独立安全位置再重启，或切回旧包。可在界面切回原布局，也可在新聊天中选「更多模型与工具」。两者都不删除数据。

### 启用独立原生会话

仅在独立实例中启用。为每个试用实例新建私有目录、工作区和 Core，分别隔离 Core 的状态目录和天枢的用户数据。同一实例重启要复用这些目录及其归属标签。Core 使用本机受保护的 CLI 入口及其账号。原生执行可能消耗额度，CLI 可能保留会话、信任和配置记录。工作目录不限制本机账号的全部访问能力。勿在测试中导入实际资料、凭据或生产数据库。

| 天枢服务进程的设置                                            | 用途                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `HC_SOCKET`、`TIANSHU_HERDR_OWNER`、`TIANSHU_HERDR_WORKSPACE` | 专用套接字、试用实例固定且唯一的标签和工作目录绝对路径。标签用于核对归属，权限仍由服务端检查。                                                                                                                                                                                                                                                                                       |
| `TIANSHU_HERDR_CLAUDE`、`TIANSHU_HERDR_CODEX`                 | 至少一个受信任的启动器绝对路径。Core 必须同时支持 `terminal.run/send/keys/interrupt/kill`。                                                                                                                                                                                                                                                                                          |
| `TIANSHU_HERDR_CHAT_PROJECT_ID`                               | 可选。仅把试用库中的指定本地项目接入普通新建聊天。工作区须与该项目的根目录一致，移动后要重新核对绑定。                                                                                                                                                                                                                                                                               |
| `TIANSHU_HERDR_HISTORY_DIR`                                   | 可选。原生聊天专用的绝对路径，使用真实目录，权限 `0700`。与工作区分开。开启后可恢复已核实的原生会话，配置附件库后支持上传。                                                                                                                                                                                                                                                          |
| 启动器变量加 `_MODEL`、`_ROUTED_MODEL`                        | 可选。传给 CLI 的模型名和宿主已知的实际路由显示名。后者不参与选模。                                                                                                                                                                                                                                                                                                                  |
| 启动器变量加 `_HOME`                                          | 普通聊天和自动回传需要。允许按本机 PID 和目录定位记录。Claude Code 读取会话登记与项目记录；Codex 通过 `/usr/sbin/lsof` 定位唯一交互 rollout；Antigravity（`agy`）通过 `presence/*.lock` 和 `brain/*/transcript.jsonl` 定位；Grok、Pi、Oh My Pi 读各自会话 JSONL；OpenCode 只读 `opencode.db`。无记录解析器的 CLI（`amp`、`devin`、`hermes`）直接展示实时屏幕。未配置时仍可手工回传。 |

独立试用可设置 `VITE_TIANSHU_ALMA_GO_TRIAL=1`，没有布局选择时初次进入 Alma Go。保留已有布局选择。在独立测试 Core 上配置两个本地样例入口，给上述打包启动检查加 `T3_REQUIRE_HERDR_TRIAL=1`，校验首选布局和两个入口，不启动模型。

普通聊天额外设置构建变量 `VITE_TIANSHU_HERDR_CHAT=1`。给服务进程指定项目和两个 CLI 的记录目录。在上述桌面示例测试中项目 ID 为 `launch-check-project`，加入 `T3_REQUIRE_HERDR_CHAT=1` 检查从聊天侧栏新建、选择双方、转交未发草稿和重开旧会话。关闭普通聊天只需移除服务端的项目绑定并重启，原有工作台继续可用。

验证恢复时，发送样例文档和图片，主会话与助手各完成一轮后退出程序并停止试用 Core。用同一份试用资料重开。检查标题、旧消息、附件和父子分组，确认查看记录不启动模型。点恢复后核对双方轮数，再进行一次派工和回传。若记录或身份不符，保留原文件并检查 CLI 目录和 Core 状态。Core 声明支持 `terminal.get` 时，查看试用版历史可核对本次退出原因。若启动失败，点「最后一屏」查看退出前的提示，排除问题后再点恢复。关闭此能力前备份独立资料和原生记录，移除历史目录配置不会清理文件。

在 Alma Go 点「新建聊天」，选定主会话后发消息，再从对话邀请另一方。用无敏感内容的小任务分别验证两个方向，确认子会话收到带来源的任务，主会话收到子会话的最终答复。不要自动应答权限提示。核对失败时先看两边的原生屏幕，避免重复发送。结束时先子后父，关闭独立 Core，撤下上述服务进程配置后重启试用实例即可恢复只读。

[同步工具](../../scripts/build-alma-reader.ts)从与 Go 设计相同的锁定提交提取 Alma 的会话识别、恢复参数和文字处理函数，保留许可。用 `vp run build:alma --sync-sessions` 重新生成，`vp run build:alma --check-design` 同时核对设计数据和源码。升级时检查差异，用 `vp test run apps/server/src/herdr` 验证记录格式、会话隔离及丢失回复的处理，保持天枢的安全策略和路由在生成文件之外。

## 更新远端工作台客户端

桌面包从[锁定清单](../../integrations/remote-client/upstream.json)选取对应平台的发行文件。[打包脚本](../../integrations/remote-client/stage.mjs)在解压前核对 SHA-256，并带上上游许可和声明。升级时核对发行标签、源提交和各平台发布摘要，单独提交清单变更。客户端随桌面包分发，服务端 Hub 独立维护。

- `vp run sync:remote-client` 校验本地清单；`vp run sync:remote-client --fetch` 查询上游最新发行（含预发行版本）；`vp run sync:remote-client --fetch --write` 在校验发布摘要后更新锁定清单。`vp run upstream:check --fetch` 会一并检查该清单和 Herdr Core 清单。
- 在线构建从锁定的发行页下载。离线构建把 `TIANSHU_CLIENT_CACHE` 指向存放原名归档的目录。缓存缺失或摘要不符时先核对来源。
- 私有构建可通过 `TIANSHU_WORKBENCH_HUB` 预填公开可达的主机和端口。该值会写入安装包，不能包含密钥。公开构建留空。账号和口令由用户在桌面端输入。
- 用空白目录复核首次登录、拒绝错误口令、按账号选机、重启恢复、退出、完整工作台和本机已有节点的共存。用隔离会话验证原生回复、附件校验、审批、断线补读和撤权。再从旧实例连续续接两轮，核对原生会话数量和 ID。
- 旧实例和历史按需转换。部署前备份应用配置与会话库，并保留旧客户端的会话映射。回退时一起恢复配套备份。旧驱动不认识已写回的原生配置。

## 更新 Lody 的锁定文件

```sh
vp run sync:lody
vp run sync:lody --fetch
```

第一条只核对本地锁和文件摘要。第二条取得候选并预览差异，只有所选文件变化时才产生补丁。在已有 Lody 仓上可用 `vp run sync:lody --from <目录> --ref <提交或分支>`。工具从已提交的 Git 对象读取源码，不安装或运行 Lody。部分克隆需能取到所需对象。

审查预览里的完整提交号、上游差异和调用方。确认后在同一个独立工作树运行以下命令，将占位符替换为预览中的 40 位提交号。用自备仓预览时，写入和复核也加上同一 `--from <目录>`。

```sh
vp run sync:lody --ref <完整提交号> --write
vp run sync:lody --ref <完整提交号>
vp test run scripts/check-upstream.test.ts apps/web/src/dailyNotes apps/server/src/dailyNotes/DailyNotes.test.ts
```

同步会重写已知导入、收窄未使用的导出、缩短两处说明并按仓库格式化。每次都先检查本地摘要、祖先关系、根许可证与 NOTICE、已选文件类型和模块导入。检查失败时保留旧版，先审查来源和适配接口，勿手改锁文件消除报错。上述检查不能判断代码是否可信，应用补丁前仍需读差异。

调用方负责传入真实的行坐标、键盘状态和会话引用。即使上游增加的是带默认值的参数，也要核对调用处，避免编译通过却没有用上修复。运行 `vp run scenarios scenarios/daily-note-only-row.e2e.ts --target web` 验证拖放。当天只有一行时，插入线应落在行上沿。再验证中文输入、保存和重新打开。版本、源码、测试和必要的调用方改动一起交付。

## 回退与发布

单独提交一次来源更新，保留原许可证、修改声明和[发布声明配置](../../third-party-licenses.config.json)。核对目标端生成的声明，勿提交本地缓存或测试用户数据。检查命令不发布、不推送、不替换安装包。

已合入的独立升级用 `git revert <升级提交>` 回退，并重跑同一组验证。涉及持久化格式时先在副本上测试向后读取或恢复备份。无法安全恢复时，先保留现有应用与数据版本。
