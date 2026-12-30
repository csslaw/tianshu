<p align="center">
  <img src="docs/images/tianshu-icon.png" width="112" alt="天枢应用图标" />
</p>

<h1 align="center">天枢 Tianshu</h1>

<p align="center">
  <strong>面向 macOS 的多智能体工作台</strong><br/>
  在同一个项目里用 Claude Code、Codex 等智能体讨论方案、分头执行、交叉验收。<br/>
  把讨论中的关键解释收进个人知识图谱，随时查阅和修订项目约定。
</p>

<p align="center">
  <a href="#支持的智能体" title="Claude Code"><img src="docs/images/agents/claude.svg" width="34" height="34" alt="Claude Code" /></a>&nbsp;
  <a href="#支持的智能体" title="Codex"><img src="docs/images/agents/codex.svg" width="34" height="34" alt="Codex" /></a>&nbsp;
  <a href="#支持的智能体" title="Cursor"><img src="docs/images/agents/cursor.svg" width="34" height="34" alt="Cursor" /></a>&nbsp;
  <a href="#支持的智能体" title="Grok"><img src="docs/images/agents/grok.svg" width="34" height="34" alt="Grok" /></a>&nbsp;
  <a href="#支持的智能体" title="Antigravity"><img src="docs/images/agents/antigravity.png" width="34" height="34" alt="Antigravity" /></a>&nbsp;
  <a href="#支持的智能体" title="ZCode"><img src="docs/images/agents/zcode.png" width="34" height="34" alt="ZCode" /></a>&nbsp;
  <a href="#支持的智能体" title="DeepSeek Harness (DSH)"><img src="docs/images/agents/deepseek.png" width="34" height="34" alt="DeepSeek Harness" /></a>&nbsp;
  <a href="#支持的智能体" title="MiniMax Code"><img src="docs/images/agents/minimax.png" width="34" height="34" alt="MiniMax Code" /></a>&nbsp;
  <a href="#支持的智能体" title="Alma"><img src="docs/images/agents/alma.png" width="34" height="34" alt="Alma" /></a>&nbsp;
  <a href="#支持的智能体" title="WorkBuddy"><img src="docs/images/agents/workbuddy.png" width="34" height="34" alt="WorkBuddy" /></a>&nbsp;
  <a href="#支持的智能体" title="OpenCode"><img src="docs/images/agents/opencode.svg" width="34" height="34" alt="OpenCode" /></a>&nbsp;
  <a href="#支持的智能体" title="Pi"><img src="docs/images/agents/pi.svg" width="34" height="34" alt="Pi" /></a>&nbsp;
  <a href="#支持的智能体" title="Kiro"><img src="docs/images/agents/kiro.svg" width="34" height="34" alt="Kiro" /></a>&nbsp;
  <a href="#支持的智能体" title="Muse Code"><img src="docs/images/agents/muse.svg" width="34" height="34" alt="Muse Code" /></a>&nbsp;
  <a href="#支持的智能体" title="fx"><img src="docs/images/agents/fx.svg" width="34" height="34" alt="fx" /></a>
</p>

<p align="center">
  <sub>原生聊天（Herdr）· SDK / 原生直连 · 另兼容 Oh My Pi、Amp、Devin、Hermes 及 ACP Registry</sub>
</p>

<p align="center">
  <a href="#快速上手">🚀&nbsp;快速上手</a>&ensp;
  <a href="#支持的智能体">🧩&nbsp;支持的智能体</a>&ensp;
  <a href="#选择协作方式">🤝&nbsp;选择协作方式</a>&ensp;
  <a href="#知识库">📚&nbsp;知识库</a>&ensp;
  <a href="#每日工作">📅&nbsp;每日工作</a>&ensp;
  <a href="#安装与构建">📦&nbsp;安装与构建</a>&ensp;
  <a href="README.en.md">🌐&nbsp;English</a>
</p>

**两位读者同时下单，最后一本书卖给谁？** 在「松林书店」的协作室里，开发建议「下单时预留，核销时出库」。选中这句话，右键打开 Vibe Learning，就能分三步看清库存怎么变，再把解释合并到已有的「库存预留」条目。

![在协作室选中一句话，右键打开 Vibe Learning，翻看库存变化并合并进知识库](docs/images/vibe-learning.gif)

_本页动图录自天枢实际界面。松林书店是虚构项目，智能体回复与图解为预设样例，等待过程已缩短。_

## 🚀&nbsp;快速上手

天枢基于 [T3 Code](https://github.com/pingdotgg/t3code)，在它的会话、项目和工具调用能力上，加入了协作室、编排、蜂群、动态工作流和个人知识库。主要使用和测试环境为 Apple Silicon Mac。首次使用请先[从源码启动](#安装与构建)。

1. **接入一个智能体。** 先安装并登录对应的客户端或命令行工具。在「设置 → 智能体提供方」中查看状态，按需添加实例，确认能选到模型。部分智能体依赖本机应用，出现提示时可点「后台启动」。
2. **打开项目文件夹。** 新建会话，检查输入框下方的项目和工作目录。先从一项只读任务开始，例如「读一下自提规则，列出目前还没说清的三个问题」。
3. **决定下一步。** 点「对话」切换到「规划」，先把方案想清楚。想听另一份意见，可以从会话顶部点「拉进协作室」。已有明确验收标准，可以直接用「编排」。

### 工作台与双通道接入

桌面和网页默认使用 Alma 布局，聊天右侧可打开文件、变更、计划、终端或浏览器。侧栏底部「… → 切回经典布局」和「设置 → 外观 → Alma 布局」都能切换。会话和草稿共用，分组偏好分别保存。

新建对话的输入框顶部固定提供双通道切换，切换时双向保留草稿文字：

- **原生聊天 (Herdr)**　桌面版内置并零配置自动启停专用 [Herdr Core](https://github.com/herdrdev/herdr-core)，自动发现本机已安装的 CLI（`claude`、`codex`、`agy`、`grok`、`opencode`、`pi`、`omp`、`amp`、`devin`、`hermes`）。直接走你自己的 CLI 账号与额度，支持按会话选择**模型（带搜索与分组）**、**思考等级**、**权限模式（询问确认 / 自动放行）**以及 `/` 斜杠命令与技能补全。
- **SDK 接入**　通过工作台 SDK 和原生直连驱动调用各类智能体，支持协作室、编排、蜂群、动态工作流、独立 Worktree 与多模型并发。

需要直接查看和接管原生终端会话时，从工具菜单或命令面板进入「原生终端」（`/herdr`），不再占用一级侧栏。

**试用 Alma Go 布局**　点侧栏底部「… → 试用 Alma Go 布局」，或打开「设置 → 外观 → Alma Go 布局」。工具移到会话顶栏，放不下的收进右上角「…」。会话、审批、协作室、笔记、知识库和执行仍由天枢处理，无需安装 Alma 或迁移资料。点「… → 返回原布局」即可恢复试用前的选择。也可以在搜索框输入 `>试用 Alma Go 布局` 或 `>返回原布局` 执行切换。

装有 [Alma 阅读模块](docs/operations/upstream.md#编译-alma-阅读模式)的版本中，等回复结束后，点工具栏的书本图标，用 Alma 的原版气泡和 Markdown 阅读最近 200 条文字消息。在「设置 → 外观」开启「优先使用 Alma 阅读模式」，空闲会话会自动进入阅读模式。点「返回完整会话」可查看工具、附件和更早的内容。回复中或需要审批时自动显示完整会话。第一次打开会按需加载模块。

## 🧩&nbsp;支持的智能体

天枢支持两条接入通道，优先复用各家原生客户端与会话存储：

| 通道                 | 已支持的智能体                                                                                                                                 | 说明                                                                                           |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| **原生聊天 (Herdr)** | Claude Code、Codex、Antigravity (`agy`)、Grok、OpenCode、Pi、Oh My Pi (`omp`)、Amp、Devin、Hermes                                              | 内置 Herdr Core 自动管理，零配置发现本机 CLI；支持模型、思考等级、权限模式与 `/` 命令/技能补全 |
| **SDK / 原生直连**   | Claude Code、Codex、Cursor、Grok、Antigravity、ZCode、DeepSeek Harness (DSH)、MiniMax Code、Alma、WorkBuddy、OpenCode、Pi、Kiro、Muse Code、fx | 驱动完整协作室、编排、蜂群、动态工作流、Worktree 与多模型任务                                  |
| **通用扩展**         | ACP Registry、OpenAI-Compatible 接口                                                                                                           | 接入其他兼容 ACP 或 OpenAI 协议的智能体与自定义模型端点                                        |

- **Alma** 会自动复用运行中的本机服务（默认 `http://127.0.0.1:23001`），未启动时按需拉起无头 `alma-server`，通过 WebSocket `/ws/threads` 实时流式同步，会话直接写入 Alma 原生存储。
- **WorkBuddy** 直接调用随 `/Applications/WorkBuddy.app` 内置的 CLI（`--print --output-format stream-json`），读取 `~/.workbuddy/models.json` 自定义模型与技能，会话保留在 `~/.workbuddy/projects/`。

## 🤝&nbsp;选择协作方式

| 协作方式                  | 什么时候用               |
| ------------------------- | ------------------------ |
| [规划](#规划与子会话)     | 范围没定，先把计划谈清楚 |
| [子会话](#规划与子会话)   | 分派子任务，结果自动回传 |
| [协作室](#协作室)         | 听取独立意见，或依次交接 |
| [编排](#编排)             | 让一方执行，另一方验收   |
| [蜂群](#蜂群)             | 多项任务并行，随时协调   |
| [动态工作流](#动态工作流) | 按模板重复执行一套流程   |

### 🧭&nbsp;规划与子会话

**规划**适合还没定下来的问题。比如「取书期限从付款开始，还是从店员备好书开始？」先让智能体列出两种选择对读者和门店的影响。你可以继续补充条件，把方案送进协作室复核，或把定稿交给编排，直接进入执行与验收。

**子会话**适合范围明确的委派。点输入框旁的「新建子会话」，选择智能体、模型和思考等级，写明任务，点「填入输入框」后发送。子会话看不到父会话的完整历史，交代任务时带上必要的文件位置和交付要求。

> 只读检查门店手册和自提规则。逐条列出取书期限不一致的地方，附文件名和原句。先不要改文件。

子会话完成后，回复会唤醒父会话。开启「子会话派发前确认」，还可以在智能体自行派发前调整人选、模型和任务，或拒绝这次派发。

### 💬&nbsp;协作室

从侧栏「协作室」旁的 `+` 新建，或把已有会话拉进来。为每位成员命名、填写擅长的事，再分配模型和权限。每位成员都有自己的会话，讨论集中在一处。

- **并行听意见**　同时点选 `@开发` 和 `@测试`，切到「并行」。开发考虑两笔订单如何争用库存，测试补出核销与超时恰好同时发生的情况。
- **按顺序交接**　先让门店给出取书规则，再交给开发落实。成员也能另起一行用 `@名字` 交棒。没有继续点名时，回复交还给提问的一方。
- **跟进结果**　右侧协作面板可以查看成员、改动、计划和产物，也能打开成员会话。用「协作剧本」复用盲审、接力和汇总流程，设定一条消息最多引出几轮发言。

![在协作室依次点名开发和测试，切换为并行，查看双方独立给出的风险](docs/images/collaboration-room.gif)

### 🎼&nbsp;编排

选择「编排 → 经典先批后干」，提出目标和验收标准。规划方先写计划。你可以继续修改，点「开始实施」后，执行方在单独的会话里工作，完成后由规划方检查结果。

验收发现可修正的问题，会带着具体意见退回执行方。达到轮数上限仍未通过，天枢会停下来等你决定。遇到缺文件、缺权限等阻碍时，可以补齐条件后继续。执行过程中也能插话，追加刚刚确认的要求。

![选择先确认计划的编排预设，审阅两项验收用例，点击开始实施并查看验收结果](docs/images/orchestration.gif)

另有两组预设可用。**主力 + 探索 + 顾问**适合要翻大量文件的工作，探索者负责检索，主力负责实施，顾问负责把关。**跨厂双保险**适合希望不同模型分别执行和复核的项目。启动前核对实际选中的模型、权限、验收轮数，以及是否需要你先确认计划。

### 🐝&nbsp;蜂群

要讨论「取书期限怎么定」，用协作室。规则定好后，订单设计和异常复核可以同时开工，这时在项目会话中打开「蜂群」。可以让当前智能体先提议编队，再逐项修改，也可以手动填写共同目标和每个成员的职责。

两位成员都能看共享留言板，回复会同步到板上。用 `@成员ID` 追问一项结果，用 `@all` 通知全体，或打开某个成员的会话查看过程。

同读一批材料可以用共享目录。多人会改同一份代码时，可在 Git 项目里给成员选「独立 Worktree」，各自在独立工作目录修改。最后检查各分支的差异，再决定合并哪些改动。

<details>
<summary>🎬&nbsp;看演示 · 给订单设计分配独立工作目录，启动蜂群并查看两位成员的回复</summary>

![为蜂群成员选择独立 Worktree，启动后在共享留言板查看订单设计和异常复核的结果](docs/images/swarm.gif)

</details>

### 🔀&nbsp;动态工作流

如果每周都要重复同一套检查，可以保存为模板。比如每周五开店前，先并行检查两个容易出错的场景，再把结果整理成店员能照做的清单。

打开「工作流」，让当前智能体设计流程，或选「新建工作流」。每个角色可以单独指定智能体、模型、最大并发数和工作区。运行时能查看阶段、各步结果和日志，也能打开对应的子会话。

<details>
<summary>🎬&nbsp;看演示与可运行示例 · 两项并行检查，一份门店清单</summary>

![运行已保存的动态工作流，检查角色和 Python 脚本，查看三个步骤与汇总结果](docs/images/dynamic-workflow.gif)

在项目会话里新建工作流，保留默认的扫描员（`scanner`）和汇总员（`synthesizer`），选好可用模型。将下面的内容粘贴到「工作流脚本（Python）」中，填写标题并保存，再从模板列表运行。

```python
phase("分项检查")
cases = ["两人抢最后一本书", "核销和到期同时发生"]
checks = await parallel(cases, lambda case: agent(
    f"为“{case}”写一条验收用例，给出操作和预期结果。",
    slot="scanner", role=case,
))

phase("汇总验收清单")
print(await agent(
    f"把这些用例整理成店员可以照做的清单。\n{checks}",
    slot="synthesizer", role="整理门店清单",
))
```

`phase`、`agent` 和 `parallel` 由天枢提供。示例会发起两次检查和一次汇总，实际消耗取决于所选模型。运行环境需要 `python3`。脚本以本机账号权限运行，请先审阅脚本内容和工作目录，再确认执行。

</details>

## 📚&nbsp;知识库

在侧栏打开「知识图谱」。想弄懂**为什么预留库存时书还在店里**，看个人知识图谱。想确认**门店承诺替读者保留多久**，查共享记忆库里的现行约定。

### 🌌&nbsp;个人知识图谱

1. **从一句话开始。** 在会话或协作室里选中智能体的回复，右键选择「Vibe Learning」。原文留在左边，右侧可以看图解、逐步翻页和继续追问。学习模型可以跟随对话，也可以单独指定。
2. **把解释整理成条目。** 检查概念名、领域和一句话摘要，按需编辑。新概念点「收进知识库」，已有概念可以合并。条目保留学习来源，方便回到当时的讨论。设置里也可开启自动入库。
3. **沿着关系查。** 在「星图」里选中「到店自提」，点「局部图谱」。先看直接关联的概念，再把范围从一层扩到两层，点开「库存预留」查看核心规律和常见误区。点「全局图谱」回到全貌。
4. **用自己的话验证。** 点「复述检验」，说明下单、核销、取消分别改变了什么。对照反馈再复习。「体检与盲区」列出尚未复述、缺少关联和疑似重复的概念。

![从到店自提切入局部图谱，展开两层关联，查看库存预留，再切到领域卡片](docs/images/knowledge-graph.gif)

条目多了，用「定位节点」跳到某个概念，或按领域和掌握程度筛选。局部图谱可以展开一到三层。「图谱设置」里可以按领域、自动聚类或掌握度着色，调节标题密度、节点大小和连线粗细。

「领域卡片」可以生成一个领域的全景图，给出学习顺序和待补的知识。习惯在笔记软件里阅读，可以先在 Vibe Learning 设置中指定 Markdown 目录，再点「同步 Markdown」，把概念和 `[[双链]]` 写到本机。

### 🧠&nbsp;共享记忆库

同一条规则可能在多份文档里出现。打开「知识图谱 → 共享记忆库」，按标题、实体或现行结论搜索。在「记忆图谱」里也能切换全局和局部，沿反向链接找到引用这条规则的文档。用「实体冲突簇」对照可能矛盾的说法，用「健康与陈旧」找需要复核的条目。这些提示供你逐条核实。

假设书店新增了一条例外，取书期限碰上闭店就顺延到次日开门后两小时。打开「到店自提」，点「纠正一条」，选中原来的 24 小时规则，补上例外并写明原因。先预览新旧差异，核对后再点「提交更新」。预览后原文有变动，需按最新版本重新核对。

<details>
<summary>🎬&nbsp;看演示 · 找到现行条目，选择原句，预览取书期限的变更</summary>

![在共享记忆库里选择到店自提条目，修订闭店规则并预览差异，停在提交前](docs/images/wiki-memory.gif)

</details>

> **可选依赖**　共享记忆库需要在运行天枢服务的电脑上另行安装 `wiki-engine` 并准备好资料库。默认程序路径为 `~/.local/bin/wiki-engine`，可用 `TIANSHU_WIKI_ENGINE_BIN` 指定。有写入权限时，可修改工作记忆库中的现行条目。学习库在这里仅供查阅。个人知识图谱可以独立使用。

## 📅&nbsp;每日工作

### 📝&nbsp;从笔记派发任务

用 `⌥⌘D` 打开「每日笔记」，按天记下待办，缩进拆成子项。输入 `@` 引用一个会话或协作室。要开始做时，打开节点菜单，点「转换为任务」，检查项目、模型和要带入的上级内容，再点「开始任务」。这行笔记会指向新会话，之后可从当天记录回到结果。

<details>
<summary>🎬&nbsp;看演示 · 引用上线评审，把起草取书短信的笔记交给智能体</summary>

![每日笔记中提及协作室，将子节点转换为新任务，查看笔记中的会话链接和侧栏的新结果](docs/images/daily-notes.gif)

</details>

### 🔎&nbsp;找回进度和交付文件

- 💬 **会话与协作室**　侧栏分开显示运行中和待你处理的工作。用 `⌘K` 搜索项目、会话或协作室。长期项目可以置顶协作室，结束后归档，需要时再恢复。
- 📂 **产物与改动**　在本机连接中打开「产物」，按本会话、本项目或文件类型筛选。需要检查代码时，打开改动查看具体差异。协作室也可以从成员面板进入原会话。
- 📱 **手机接手**　装好可选的[天枢随行](tianshu-pocket/README.md)后，从 Mac 左下角的「手机连接」配对自己的 Android 手机。电脑保持运行，手机可以看进度、查协作室、接收提醒、回答问题和处理审批。配对会授予文件读取和任务操作权限，请妥善保管配对码。

### 🧩&nbsp;模型、用量与权限

Claude Code、Codex、Grok、ZCode、DeepSeek Harness (DSH)、MiniMax Code、Antigravity、Alma、WorkBuddy 等均优先走原生直连或 SDK 驱动，直接复用各自登录状态与原生会话存储，无需经过 ACP。其他兼容工具仍可通过 ACP Registry 或自定义 OpenAI-Compatible 接口接入。原生会话能否导入、续接或在原客户端显示，取决于具体工具。

对能读取用量的服务，顶栏和「用量」页会显示套餐剩余额度与重置时间。派发子会话时，天枢会优先推荐剩余额度充足、较快重置的选项。

🪐 **思考强度**　拖动天体滑块切换档位。完整六档依次为星尘、小行星、行星、恒星、黑洞和星系。实际可选档位随模型变化，不同角色可以分别配置。

<p align="center">
  <img src="docs/images/thinking-slider.gif" width="420" alt="在输入框的模型菜单中拖动天体滑块，切换思考强度" />
</p>

🌐 **单独设置代理**　在「智能体提供方」的实例设置里展开「代理」，填写代理地址并开启「使用代理」。重启该智能体后生效，天枢为它读取额度时也会使用相应的代理配置。

🔐 **数据与授权**　桌面版默认把运行数据放在 `~/.tianshu`，启动本机后端时关闭产品使用统计。智能体仍会按各自配置把请求发往模型服务，使用现有订阅或 API 额度。并行任务、重试和多轮验收都会增加调用。处理敏感材料前，请核对模型、工作目录和授权范围，尤其是「完全访问」。

## 📦&nbsp;安装与构建

本项目主要在 **macOS / Apple Silicon** 上开发和验证。准备 Git、[Vite+](https://viteplus.dev/guide/) 的 `vp` 命令，以及至少一个已经登录的智能体。仓库固定了 Node.js 和 pnpm 版本，由 Vite+ 管理。构建桌面版还需要 Xcode 命令行工具和 Rust 工具链。

### 💻&nbsp;从源码启动

```bash
git clone https://github.com/doctorllll/tianshu.git
cd tianshu
vp install
vp run dev --home-dir "$PWD/.t3" --no-seed
```

打开终端打印的本机地址，按提示完成配对。上面的命令将开发数据放在当前目录的 `.t3`，跳过导入已有的 T3 数据。配对链接带有访问凭据，请勿分享。

### 🍎&nbsp;构建 Mac 桌面版

在仓库根目录执行以下命令。生成的 DMG 位于 `release/`，打开后将 Tianshu 拖入「应用程序」。本机构建默认不带 Apple 开发者签名和公证。未配置自动更新源时，升级需要重新构建。

```bash
vp run dist:desktop:dmg:arm64
```

<details>
<summary>🧰&nbsp;开发者入口 · 客户端、服务端、模型适配与品牌资源</summary>

| 目录                                                                                    | 内容                                                                    |
| --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| [apps/web](apps/web/) · [apps/desktop](apps/desktop/)                                   | 工作台界面与 Electron 桌面外壳                                          |
| [apps/server](apps/server/) · [packages/contracts](packages/contracts/)                 | 会话、协作、知识服务及通信协议                                          |
| [packages/provider-direct](packages/provider-direct/)                                   | ZCode、DSH、MiniMax Code、Antigravity CLI、Alma、WorkBuddy 原生直连驱动 |
| [integrations/herdr-core](integrations/herdr-core/)                                     | 内置 Herdr Core 版本锁定、平台包校验与暂存                              |
| [packages/provider-acp-registry](packages/provider-acp-registry/) · [bridges](bridges/) | ACP 实例、模型探测和历史桥接兼容                                        |
| [tianshu-pocket](tianshu-pocket/)                                                       | 安卓随行客户端和 Mac 连接服务                                           |
| [assets/tianshu](assets/tianshu/)                                                       | 天枢字标、图标和天体素材                                                |

改动前先看[架构分层](docs/architecture.md)与[上游更新](docs/operations/upstream.md)。更多开发选项见[开发指南](docs/operations/development.md)。涉及界面文案时，请同步更新各语言译文并运行 `vp run i18n:check`。

</details>

## 💙&nbsp;致谢与许可

- [T3 Code](https://github.com/pingdotgg/t3code) 提供了天枢的服务端、客户端和智能体驱动框架。
- 天枢始于小新的 [T3 星尘版](https://github.com/zds-xiaoxin/stardust-legacy)，沿用了它的中文化、界面设计和多项交互改进。
- 工作台复用 [Alma](https://github.com/yetone/alma) 的部分界面、设计参数和终端显示逻辑，保留 [MIT 许可](apps/web/src/alma/upstream/LICENSE)。Herdr Core 作为独立程序运行。
- 「每日笔记」的大纲模型与交互移植自 [Lody](https://github.com/LodyAI/Lody) 的 Today，采用 Loro 和 Lexical。相关源文件保留了出处与修改说明。

天枢是独立开源项目，与 T3 及各智能体厂商无隶属关系。项目采用 [MIT 许可](LICENSE)，保留 T3 Code 原有版权声明。来自 Lody 的部分遵循 Apache-2.0。
