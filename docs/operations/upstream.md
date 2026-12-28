# 跟进上游

更新的单位取决于接口是否独立。能直接安装的包跟包版本，能独立运行的工具通过协议连接，需要移植的文件才进入源码同步。先看[架构和数据归属](../architecture.md)。

| 来源                                                             | 现在怎样复用                                                                                      | 升级入口与边界                                                                                                               |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| [T3 Code](https://github.com/pingdotgg/t3code)                   | 天枢与其共用 Git 历史，客户端、会话内核和驱动均有本地改动                                         | 用下方命令检查整树或单个提交。优先选连同测试可以独立落下的修复。扩展注册与处理放在 `tianshuRpc.ts` 和 `TianshuRpc.ts`        |
| [星尘历史版](https://github.com/zds-xiaoxin/stardust-legacy)     | 中文化、界面与交互的历史来源                                                                      | 后续改动由天枢维护。新功能按独立提交评估，避免和 T3 重复合并同一段历史                                                       |
| [Lody Today](https://github.com/LodyAI/Lody)                     | [锁定子集](../../apps/web/src/dailyNotes/lody/)含光标几何、提及键、快捷键、拖放、拖放测试和许可证 | `sync:lody` 根据[来源表](../../scripts/sync-lody.ts)生成。其余笔记代码仍是本地适配，尤其是会话引用、输入法接口、控制器和存储 |
| [OpenCode 预览代码](../../apps/web/src/components/files/office/) | T3 移植的 Office 预览实现，保留原许可                                                             | 优先跟进 T3 已集成的修复。独立 OpenCode 运行时走 provider，二者升级互不替代                                                  |
| Codex、Claude、ACP 等原生工具                                    | 由各自驱动和[桥接程序](../../bridges/)调用独立运行时                                              | 先测支持的协议和能力，再改适配器。生成协议的包用其自身生成脚本，检查协议差异及续接                                           |
| Loro、Lexical、Effect 等包                                       | 工作区依赖和 [pnpm 锁文件](../../pnpm-lock.yaml)                                                  | 核对[版本目录和补丁](../../pnpm-workspace.yaml)，同步验证受影响的包、原生构建和许可声明                                      |
| [只读参考仓](../../scripts/lib/reference-repos.ts)               | `.repos/` 内的 Effect、Alchemy 代码供开发时查阅                                                   | 按绑定依赖运行 `vp run sync:repos`。参考副本不进入产品依赖图                                                                 |

## 检查 T3 与 Lody

使用支持 `git merge-tree --write-tree --merge-base` 的 Git。首次在新克隆中先执行 `git remote -v`。没有 `upstream` 时运行 `git remote add upstream https://github.com/pingdotgg/t3code.git`，已有同名远程时先核对地址。保留完整 Git 历史，浅克隆可能缺少共同祖先。

```sh
vp run upstream:check --fetch
vp run upstream:check --recent 8 --path packages/shared/src
vp run upstream:check --pick 35bb4790b5
```

- `--fetch` 获取官方 T3 的 main 和独立的 Lody 裸仓缓存。后者放在 Git 公共目录的 `tianshu-upstreams/lody.git`，不混入天枢提交历史。需要自备 Lody 仓时传 `--lody <目录>`，读取其已提交的 HEAD。
- 无参数时先核对本地 Lody 文件，再用当前 `upstream/main` 试合并。部分克隆仍可能按需获取缺失对象。T3 只比较已提交的 HEAD，忽略本地草稿。Git 会写临时对象，工作区、索引和本地分支保持原样。
- `--recent` 每次检查 1 至 20 个非合并提交，逐个对照同一 HEAD。`--path` 筛选涉及该目录的提交，仍按整个提交试合并。`--pick` 接受上游历史中的单父提交。示例提交仅用于演示。
- `clean` 表示三方合并能产生有变化的结果，`unchanged` 表示结果和 HEAD 相同，`conflict` 表示需要人工处理。冲突返回非零，故障也会返回非零，须读具体报告。无匹配时不会列出候选。依赖前置提交、缺失测试和语义变化仍须审查。

接受某条候选时，在独立干净工作树先用 `git show <完整提交号>` 审查实现、测试、依赖和许可证，再用 `git cherry-pick -x <完整提交号>` 保留来源。先验证相关场景和 `vp run check:changed <原基线>`。发生冲突时可用 `git cherry-pick --abort` 撤销本次挑取。不要在有未保存改动的工作树中执行。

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
