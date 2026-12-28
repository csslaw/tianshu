<p align="center">
  <img src="docs/images/tianshu-icon.png" width="112" alt="Tianshu app icon" />
</p>

<h1 align="center">Tianshu 天枢</h1>

<p align="center">
  <strong>A multi-agent workspace for macOS</strong><br/>
  Bring Claude Code, Codex and other agents into one project. Assign work, review the results<br/>
  and save what you learn in a personal knowledge graph.
</p>

<p align="center">
  <a href="#get-started">🚀&nbsp;Get&nbsp;started</a>&ensp;
  <a href="#choose-a-collaboration-mode">🤝&nbsp;Collaboration</a>&ensp;
  <a href="#knowledge-and-memory">📚&nbsp;Knowledge&nbsp;and&nbsp;memory</a>&ensp;
  <a href="#daily-work">📅&nbsp;Daily&nbsp;work</a>&ensp;
  <a href="#build-from-source">📦&nbsp;Build&nbsp;from&nbsp;source</a>&ensp;
  <a href="README.md">🌐&nbsp;简体中文</a>
</p>

**Two customers order the last copy of a book. Who gets it?** The store, engineering and QA agents discuss the problem in a room. Select a line from their conversation and choose **Vibe Learning** from the context menu to see how a copy moves from available to reserved to collected. Save the explanation with related concepts for the next review.

![Select a room reply, open Vibe Learning, step through a stock diagram and merge it into the knowledge graph](docs/images/vibe-learning.gif)

_The recordings show the actual Chinese interface. The bookstore, agent replies and diagrams are staged examples. Waits have been shortened._

## 🚀&nbsp;Get started

Tianshu builds on [T3 Code](https://github.com/pingdotgg/t3code). It adds collaboration rooms, orchestration, swarms, reusable workflows and a personal knowledge graph. The primary development and testing platform is macOS on Apple Silicon. [Run it from source](#build-from-source) to try it.

1. Install and sign in to one supported agent. Open **Settings → Providers** and check that its instance and models are available. If the agent needs a native app, choose **Start in background** when prompted.
2. Open a project folder, start a thread and check the working directory. Try a read-only request such as “Read the pickup policy and list three questions a store clerk would still have.”
3. Switch to **Plan** to refine the scope. Invite another agent to review the proposal in a room, or use **Orchestration** when you have clear acceptance criteria.

### Workspace and terminals

Desktop and web open in the Alma layout. Switch between Tianshu and Herdr at the top of the sidebar. Open files, changes, the plan, a terminal or the browser from the tool rail. Use **… → Switch to classic layout** or **Settings → Appearance → Alma layout** to switch back. Both layouts share threads and drafts and remember their own grouping preferences.

**Try the Alma Go layout** from the **…** menu at the bottom of the sidebar or under **Settings → Appearance**. Conversation tools move to the title bar. Open **…** at the top right to reach tools that do not fit. Tianshu still handles your threads, approvals, rooms, notes, knowledge and agent runs. No Alma installation or data migration is needed. Select **… → Return to previous layout** in the sidebar to switch back. You can also type `>Try Alma Go layout` or `>Return to previous layout` in search.

In builds with the [Alma reader](docs/operations/upstream.md#编译-alma-阅读模式), select the book icon after a reply finishes. Alma’s own message bubbles and Markdown renderer show up to 200 recent text messages. Enable **Settings → Appearance → Prefer the Alma reader** to use it automatically for idle threads. Select **Return to full timeline** to see tools, attachments and older messages. The full timeline appears during replies and approval requests. The reader loads on first use.

To observe [Herdr Core](https://github.com/herdrdev/herdr-core), run `hc server start` on the machine hosting the Tianshu server. Open Herdr, choose a machine and select a terminal to see its status and recent output. This view requires terminal read permission on that machine. Use the original tool to send input or control a process. Herdr is optional.

## 🤝&nbsp;Choose a collaboration mode

| Mode                                   | When to use it                                                               |
| -------------------------------------- | ---------------------------------------------------------------------------- |
| [Plan](#plans-and-sub-sessions)        | Agree on scope and acceptance criteria before you start.                     |
| [Sub-session](#plans-and-sub-sessions) | Delegate a single question and bring the answer back to the original thread. |
| [Room](#collaboration-rooms)           | Ask for independent opinions or pass work from one member to the next.       |
| [Orchestration](#orchestration)        | Have a planner review an executor’s work and send it back for revisions.     |
| [Swarm](#swarms)                       | Split a project into parallel assignments and coordinate on a shared board.  |
| [Dynamic workflow](#dynamic-workflows) | Use a script to repeat a sequence of steps and combine the results.          |

### 🧭&nbsp;Plans and sub-sessions

In **Plan** mode, work through a decision such as whether a pickup deadline should start at payment or when a clerk sets the book aside. Revise the plan, send it to a room for review or take the approved plan straight into orchestration.

Use **New sub-session** for a self-contained assignment. Pick an agent and model and include the relevant paths, constraints and expected output in the brief. The child doesn’t receive the full parent history. Its reply wakes the parent thread. Enable **Confirm sub-sessions before they start** to edit or decline agent-initiated delegations.

### 💬&nbsp;Collaboration rooms

Create a room in the sidebar or bring an existing thread into one. Give each member a name, a specialty, a model and appropriate permissions. Each works in a separate session.

- Mention two members and choose **Parallel** to get independent answers. Engineering can check stock reservations while QA considers what happens if redemption and expiry coincide.
- Choose **Sequential** for a handoff. A member can pass the next turn on by starting a line with `@name`. A reply without a handoff goes back to the person or agent who asked.
- Check members, changes, plans and artifacts in the side panel. Reuse playbooks for a blind review, a handoff or a synthesis, and set a turn limit for each chain.

![Mention engineering and QA, choose parallel replies and compare the two risks](docs/images/collaboration-room.gif)

### 🎼&nbsp;Orchestration

Choose **Plan & approve first**. The planner writes the plan, you revise or approve it, and a separate executor carries it out. The planner then checks the result. You can send extra instructions to the executor while it works.

A failed review goes back with specific findings until the configured limit. If a file or permission is missing, resolve the blocker and continue. You can also use a **Builder + Explorer + Advisor** preset for search-heavy work or a **Cross-vendor pair** for independent review. Check the selected models, permissions, review limit and approval setting before you start.

![Select a preset, approve the acceptance plan, start execution and see the review verdict](docs/images/orchestration.gif)

### 🐝&nbsp;Swarms

Use a room to agree on the pickup policy. Once engineering and QA can work independently, launch a swarm. From a project thread, ask the coordinator to propose a team or assemble one manually. Set a shared goal and a brief for each member. Replies appear on the board. Use `@member_id` to wake one member, `@all` to reach everyone or open a member’s session for details.

Members can share a directory for reading. For concurrent edits in a Git repository, assign isolated worktrees and review the resulting branches before merging.

<details>
<summary>🎬&nbsp;Watch a team launch and compare two reports on the shared board</summary>

![Assign a worktree, launch a swarm and read the board](docs/images/swarm.gif)

</details>

### 🔀&nbsp;Dynamic workflows

Use a workflow for a recurring procedure. Ask the current agent to design one or create a template under **Workflows**. Each role can have a model, a concurrency limit and a workspace. Inspect the script before confirming a run. Open each step to check the underlying session and expand the logs to read the final result.

<details>
<summary>🎬&nbsp;Watch the weekly pickup check and try the script</summary>

![Review a saved Python workflow and inspect the results of two checks and one synthesis](docs/images/dynamic-workflow.gif)

Create a workflow in a project thread. Keep the default `scanner` and `synthesizer` slots, choose available models, add a title and paste this script into the editor. Save the template and run it from the list.

```python
phase("Check scenarios")
cases = ["Two orders for the last book", "Pickup at the exact expiry time"]
checks = await parallel(cases, lambda case: agent(
    f"Write one acceptance test for {case}. Include steps and expected results.",
    slot="scanner", role=case,
))

phase("Prepare a checklist")
print(await agent(
    f"Turn these tests into a checklist for store staff.\n{checks}",
    slot="synthesizer", role="Write the store checklist",
))
```

Tianshu supplies `phase`, `agent` and `parallel`. This example requests two checks and one synthesis. The host needs `python3`. Scripts run with the host account’s permissions, so review the code and working directory before you confirm.

</details>

## 📚&nbsp;Knowledge and memory

Use **Knowledge Graph** for ideas you want to understand, such as why reserving stock differs from handing over a book. Use **Wiki Memory** to check a current project rule, such as how long the store holds a reservation.

### 🌌&nbsp;Personal knowledge graph

1. Select a passage in an agent’s reply and choose **Vibe Learning** from the context menu. Step through the diagram, ask follow-ups or choose a dedicated learning model.
2. Review the proposed concept, domain and summary. Save a new entry or merge it into an existing one. The entry links back to its source conversation. Automatic saving is optional.
3. Select the pickup concept and open **Local graph**. Expand from one to two hops and inspect the stock reservation entry for rules and common mistakes. Choose **Global graph** to return to the full map.
4. Explain the idea in your own words with a **Teach-back check**. **Health & Gaps** highlights concepts without links, potential duplicates and topics awaiting a check.

![Explore two hops from store pickup, inspect stock reservation and switch to domain cards](docs/images/knowledge-graph.gif)

In a large graph, locate a node by name or filter by domain and mastery. A local graph shows up to three hops. In graph settings, color nodes by domain, community or mastery and adjust label density, node size and link thickness. Domain cards suggest a learning path and topics to explore next.

To read these notes in another app, configure a Markdown folder in Vibe Learning settings and choose **Sync Markdown**. The files use `[[wikilinks]]` for related concepts.

### 🧠&nbsp;Wiki Memory

Open **Knowledge Graph → Wiki Memory** and search by title, entity or current statement. Switch between the global and local graphs to follow backlinks to notes that reference the rule. Compare possible conflicts around an entity and check for stale notes or links to superseded entries.

Suppose the store extends pickup deadlines that fall outside opening hours. Choose **Correct a fact**, select the original statement and enter the revised rule with a short reason. Preview the diff before committing. If the underlying note changes, review its latest version first.

<details>
<summary>🎬&nbsp;Watch a correction up to the preview step</summary>

![Select the original 24-hour policy, add an exception and inspect the diff](docs/images/wiki-memory.gif)

</details>

Wiki Memory requires a separate `wiki-engine` installation and a configured vault on the server host. The default executable is `~/.local/bin/wiki-engine`. Override it with `TIANSHU_WIKI_ENGINE_BIN`. You can edit active, writable notes in the memory vault with the appropriate permissions. The learning vault is read-only here. The personal graph works independently.

## 📅&nbsp;Daily work

📝 **Daily notes.** Press `⌥⌘D` to open an outline for the day. Mention a thread or room with `@`. From a node’s menu choose **Convert to task**, review the project, model and prompt, then start the task. The note links back to the new thread.

<details>
<summary>🎬&nbsp;Watch a note become a task to draft a pickup reminder</summary>

![Reference a room, convert one outline item to a task and return to the new thread](docs/images/daily-notes.gif)

</details>

🔎 **Find the work.** Use `⌘K` to find projects, threads and rooms. Pin ongoing rooms and archive or restore them as needed. On a local connection, filter artifacts by thread, project or file type and open the relevant session to review changes.

📱 **Connect a phone.** The optional [Tianshu Pocket companion](tianshu-pocket/README.md) lets an Android phone follow rooms and tasks, receive notifications, answer questions and approve requests while the Mac stays awake. Use **Connect phone** to pair a trusted device. The pairing code grants access to files and actions on the host.

🧩 **Agents and usage.** Use existing logins for Claude Code, Codex, Grok and other agents. ZCode, Antigravity and DeepSeek Harness can connect through Agent Client Protocol (ACP) commands or local [bridges](bridges/). Native session import and resume support varies by provider. Changes to upstream apps can affect local bridges.

The header and usage view show remaining quota and reset times where supported. Sub-session suggestions consider both. The reasoning slider offers the levels supported by the selected model.

<p align="center">
  <img src="docs/images/thinking-slider.gif" width="420" alt="Changing model reasoning effort with the celestial slider" />
</p>

🔐 **Network and permissions.** Each provider instance can have its own proxy. Restart the agent for the change to apply, including its quota checks. The desktop app stores runtime data under `~/.tianshu` by default and disables product analytics when starting its local server. Agents send requests to the configured services and use their subscriptions or API credits. Parallel steps, revisions and retries can increase usage. Check the selected model, folder and permissions before working with sensitive material.

## 📦&nbsp;Build from source

On a Mac with Apple silicon, install Git and [Vite+](https://viteplus.dev/guide/). Vite+ manages the Node.js and pnpm versions pinned by the repository. Install and sign in to at least one agent.

```bash
git clone https://github.com/doctorllll/tianshu.git
cd tianshu
vp install
vp run dev --home-dir "$PWD/.t3" --no-seed
```

Open the local URL printed in the terminal. Keep the pairing link private. This command uses the local `.t3` directory and skips importing existing T3 data.

For a desktop build, install the Xcode command line tools and Rust. Run the following from the repository root.

```bash
vp run dist:desktop:dmg:arm64
```

Open the DMG in `release/` and drag Tianshu into Applications. Local builds do not include Apple Developer ID signing or notarization by default. Rebuild to upgrade unless you have configured an update feed.

Start with [architecture](docs/architecture.md) and [upstream updates](docs/operations/upstream.md) (in Chinese). See the [development guide](docs/operations/development.md) for additional options. The [web client](apps/web/) runs inside the [desktop shell](apps/desktop/). The [server](apps/server/) and [contracts](packages/contracts/) implement the underlying services. ACP integration lives in the [provider registry](packages/provider-acp-registry/).

## 💙&nbsp;Credits and licensing

- [T3 Code](https://github.com/pingdotgg/t3code) provides the client, server and agent framework.
- Tianshu began as a fork of [T3 Stardust](https://github.com/zds-xiaoxin/stardust-legacy) by Xiaoxin and retains its Chinese localization and interface improvements.
- The workspace adapts components, design tokens and terminal display logic from [Alma](https://github.com/yetone/alma) under its [MIT license](apps/web/src/alma/upstream/LICENSE). Herdr Core runs independently.
- Daily notes adapt the Today outline and interactions from [Lody](https://github.com/LodyAI/Lody), built with Loro and Lexical. The source retains attribution and modification notices.

Tianshu is an independent project unaffiliated with T3 or the agent vendors. It uses the [MIT license](LICENSE) and retains T3 Code’s copyright notice. The portions derived from Lody are licensed under Apache-2.0.
