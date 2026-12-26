/* Phone-only localization for the Tianshu web application. No network, no translation service. */
(() => {
  "use strict";
  if (window.top !== window || window.desktopBridge || /^\/pocket(?:\/|$)/.test(location.pathname))
    return;
  const ua = navigator.userAgent || "";
  if (!/Android/i.test(ua) || !/\bwv\b|Version\/4\.0.+Chrome\//i.test(ua)) return;

  // The web client's own persisted language drives both GT and customLocale.
  // Do this before bootstrap, without replacing any other preferences or malformed data.
  const settingsKey = "t3code:client-settings:v1";
  try {
    const stored = localStorage.getItem(settingsKey);
    const settings = stored === null ? {} : JSON.parse(stored);
    if (
      settings &&
      typeof settings === "object" &&
      !Array.isArray(settings) &&
      settings.language !== "zh"
    ) {
      settings.language = "zh";
      localStorage.setItem(settingsKey, JSON.stringify(settings));
    }
  } catch (_) {
    /* No storage access: leave the client's settings intact. */
  }
  document.documentElement.lang = "zh-CN";

  // Exact strings only. Keep each class of labels confined to its matching UI surface.
  const dict = (pairs) => new Map(Object.entries(pairs));
  const ui = dict({
    Collaborate: "协作",
    Collaboration: "协作",
    "Collaboration room": "协作室",
    "Collaboration rooms": "协作室",
    "New collaboration room": "新建协作室",
    "Open in collaboration room": "在协作室中打开",
    "Back to collaboration room": "返回协作室",
    "New room": "新建协作室",
    "Open the room": "开启协作室",
    "Remove this room": "移除协作室",
    "Add a member": "添加成员",
    "Remove member": "移除成员",
    "Room name": "协作室名称",
    Member: "成员",
    Members: "成员",
    "Good at": "擅长",
    Presets: "预设模板",
    "Plan & Build": "规划与执行",
    "Cross-check": "交叉核查",
    "Plan · Build · Review": "规划、执行与复核",
    "Turns after one message at most": "每条消息最多触发的轮数",
    "Message to the room": "发给协作室的消息",
    Send: "发送",
    "Copy message": "复制消息",
    Orchestrate: "编排",
    Workflow: "工作流",
    Workflows: "工作流",
    Swarm: "蜂群",
    "Sub-session": "子会话",
    "Side chat": "侧聊",
    "New chat": "新对话",
    "New thread": "新建会话",
    "New conversation": "新建对话",
    "Add project": "添加项目",
    "New project": "新建项目",
    "Open project": "打开项目",
    "Project settings": "项目设置",
    "Thread settings": "会话设置",
    Settings: "设置",
    General: "通用",
    Appearance: "外观",
    Language: "语言",
    Providers: "智能体提供方",
    Agents: "智能体",
    Agent: "智能体",
    agent: "智能体",
    Model: "模型",
    Models: "模型",
    "Model options": "模型选项",
    "Change model": "切换模型",
    "Select model": "选择模型",
    "Select a model": "选择模型",
    "Edit model options": "编辑模型选项",
    "Thinking level": "思考强度",
    "Reasoning effort": "推理强度",
    "Thinking effort": "思考强度",
    Permissions: "权限",
    "Permission mode": "权限模式",
    Access: "访问权限",
    "Open provider settings": "打开提供方设置",
    "No provider available": "暂无可用提供方",
    "Show more": "显示更多",
    "Show less": "收起",
    "More options": "更多选项",
    "More actions": "更多操作",
    "Pull request": "合并请求",
    "Pull requests": "合并请求",
    Issues: "问题",
    "API token": "接口令牌",
    "Webhook URL": "回调网址",
    "Git URL": "Git 仓库地址",
    "Vibe Learning": "沉浸学习",
    "AI 与 Agent": "人工智能与智能体",
    "模型、提示词、MCP 与 agent 的配置": "模型、提示词、MCP 与智能体的配置",
    "自动更新 Agent": "自动更新智能体",
    "将自动更新 Agent 恢复默认": "将智能体自动更新设置恢复为默认值",
    "让当前 Agent 设计动态工作流": "让当前智能体设计动态工作流",
    "让当前 Agent 设计蜂群编队": "让当前智能体设计蜂群编队",
    "上一个 agent": "上一个智能体",
    "我处理好了，告诉 Agent": "我处理好了，通知智能体",
    "给 Agent 的话": "给智能体的话",
    "Agent 会接着做。": "智能体会继续处理。",
    "请打开会话手动告诉 Agent。": "请打开会话，直接告诉智能体。",
    Retry: "重试",
    Reconnect: "重新连接",
    Refresh: "刷新",
    Dismiss: "关闭",
    Close: "关闭",
    Cancel: "取消",
    Confirm: "确认",
    Continue: "继续",
    Next: "下一步",
    Previous: "上一步",
    Back: "返回",
    Done: "完成",
    Save: "保存",
    "Save changes": "保存更改",
    Apply: "应用",
    "Discard changes": "放弃更改",
    Delete: "删除",
    Remove: "移除",
    Archive: "归档",
    Unarchive: "取消归档",
    Rename: "重命名",
    Edit: "编辑",
    Copy: "复制",
    Paste: "粘贴",
    "Copy link": "复制链接",
    "Copy path": "复制路径",
    "Copy code": "复制代码",
    "Copy as Markdown": "复制为 Markdown",
    Pin: "置顶",
    Unpin: "取消置顶",
    Stop: "停止",
    Resume: "恢复",
    Start: "开始",
    Run: "运行",
    "Run now": "立即运行",
    Restart: "重新启动",
    "Stop generation": "停止生成",
    Open: "打开",
    "Open settings": "打开设置",
    "Sign in": "登录",
    "Sign out": "退出登录",
    Search: "搜索",
    "Clear search": "清空搜索",
    Filter: "筛选",
    Reset: "重置",
    Expand: "展开",
    Collapse: "收起",
    "View details": "查看详情",
    "Show details": "显示详情",
    "New task": "新建任务",
    "Scheduled tasks": "定时任务",
    "Daily notes": "每日笔记",
    "No matching models": "没有匹配的模型",
    "No favorites yet": "暂无收藏",
    "Show the question and its options": "显示问题和选项",
    "Hide the question and its options": "收起问题和选项",
    "Dismiss question without answering": "关闭问题，暂不作答",
    "Submit answer": "提交回答",
    "Submit answers": "提交回答",
    "Answer questions": "回答问题",
    "Waiting for approval": "等待批准",
    "More approval options": "更多审批选项",
    "Open approval": "查看审批",
    "Full command or path": "完整命令或路径",
    "Show full command or path": "显示完整命令或路径",
    "Hide details.": "收起详情",
    "Finish typing to respond to this request.": "结束输入后即可处理此请求。",
    "The provider exited. Interrupt or restart it before responding.":
      "提供方已停止。请先中断或重启，再处理请求。",
  });
  const description = dict({
    "各个 agent 在这里平等交流。用 @名字 把话交给某一位，它也可以再交给另一位，没有谁指挥谁。":
      "各个智能体在这里平等协作。输入“@成员名”指定下一位发言者，成员也能将任务交给其他成员。",
    "Agents talk here as equals. Hand a message to one with @name; it can hand it on to another. Nobody directs anybody else.":
      "各个智能体在这里平等协作。输入“@成员名”指定下一位发言者，成员也能将任务交给其他成员。",
    "说点什么吧。用 @名字 开头，把话交给某位成员。": "输入“@成员名”指定由谁接手。",
    "Say something. Start a line with @name to hand it to a member.": "输入“@成员名”指定由谁接手。",
    "有个 agent 暂时没有可选的模型。": "有位智能体暂时没有可选模型。",
    "An agent has no model to pick yet.": "有位智能体暂时没有可选模型。",
    "一个 agent 做计划，另一个执行，规划方验收结果、不通过就打回，直到通过。":
      "一位智能体制订计划，另一位执行。规划方验收结果，未通过就交回修改。",
    "agent 进程已不在，停止或重启这位成员后才能回应。":
      "智能体进程已结束，请先停止或重启这位成员，再作答。",
    "还没有计划。多步任务里 agent 会在这里维护计划，你也可以先写。":
      "还没有计划。多步任务中，智能体会在这里更新计划，你也可以先写。",
    "本会话 agent 维护的计划，你和其他 agent 都按它对齐。":
      "本会话的智能体会更新计划，方便你和其他智能体协调工作。",
    "未运行任何 Agent 步骤。": "没有运行任何智能体步骤。",
    "关键词没对上的会话，会把标题、所在文件夹和 agent 交给模型归类；模型也会建议新分类。":
      "未匹配关键词的会话将按标题、文件夹和智能体交给模型归类。模型也会建议新分类。",
    "只发送标题、文件夹名和 agent。勾选的会话在你确认后移动。":
      "只发送标题、文件夹名和智能体。确认后才会移动勾选的会话。",
  });
  const placeholders = dict({
    "Search…": "搜索…",
    "Search...": "搜索…",
    "Search models…": "搜索模型…",
    "Search models...": "搜索模型…",
    "Search projects…": "搜索项目…",
    "Search projects...": "搜索项目…",
    "Search threads…": "搜索会话…",
    "Search threads...": "搜索会话…",
    "Search conversations…": "搜索对话…",
    "Search conversations...": "搜索对话…",
    "Ask anything": "想问点什么？",
    "Ask anything…": "想问点什么？",
    "Ask anything...": "想问点什么？",
    "Type a message…": "输入消息…",
    "Type a message...": "输入消息…",
    "Describe your task": "描述你要完成的任务",
    "Write a reply…": "输入回复…",
    "Write a reply...": "输入回复…",
    "Write an answer…": "输入回答…",
    "Type your answer": "输入回答",
    "Type your answer…": "输入回答…",
    "Enter your answer": "输入回答",
    "Add a note (optional)": "补充说明（可选）",
    "Other (please specify)": "其他（请说明）",
    "Message the room. @name hands it to a member.": "给协作室发消息，用“@成员名”指定接手人。",
    "给协作室发消息，@名字 交给某位成员。": "给协作室发消息，用“@成员名”指定接手人。",
    "e.g. thorough, good at planning": "例如，考虑周全，擅长规划",
    "写一句哪里要改，Agent 才知道怎么改。": "请说明要修改的地方，方便智能体调整。",
    "写下你的决定（会发给 Agent，可不填）": "写下你的决定（会发给智能体，可不填）",
    "补充一句（会发给 Agent，可不填）": "补充说明（会发给智能体，可不填）",
  });
  const options = dict({
    Low: "低",
    Medium: "中",
    High: "高",
    Minimal: "最低",
    Max: "最高",
    Maximum: "最高",
    "Extra High": "极高",
    "Extra high": "极高",
    "Very high": "很高",
    XHigh: "极高",
    Ultra: "超高",
    low: "低",
    medium: "中",
    high: "高",
    xhigh: "极高",
    minimal: "最低",
    max: "最高",
    Auto: "自动",
    "Auto (recommended)": "自动（推荐）",
    Default: "默认",
    "Default (recommended)": "默认（推荐）",
    None: "无",
    Disabled: "已关闭",
    Enabled: "已开启",
    Off: "关闭",
    On: "开启",
    Fast: "快速",
    Standard: "标准",
    Balanced: "均衡",
    Deep: "深入",
    Inherit: "沿用现有设置",
    "Read only": "只读",
    "Read-only": "只读",
    "Workspace write": "工作区可写",
    "Full access": "完全访问",
    "Full Access": "完全访问",
    Supervised: "需审批",
    "Auto-accept edits": "自动接受编辑",
    "Ask before edits": "编辑前询问",
    "Ask every time": "每次询问",
    "Always ask": "始终询问",
    Plan: "规划",
    Chat: "对话",
    Thinking: "思考",
    Reasoning: "推理",
  });
  const approvals = dict({
    "Allow all edits this session": "本次会话内允许所有编辑",
    "Allow for this conversation": "本次对话内允许",
    "Allow for this thread": "本次会话内允许",
    "Allow for this run": "本次运行期间允许",
    "Allow this command": "允许执行这条命令",
    "Always allow for this project": "本项目内始终允许",
    "Allow and remember": "允许并记住本次选择",
    "Untrusted files could re-run this action without asking.":
      "不受信任的文件可能在未经询问的情况下再次执行此操作。",
    "Applies to future requests": "此选择也适用于后续请求",
    "Why am I being asked this?": "为什么需要我授权？",
    Allow: "允许",
    "Allow once": "仅允许本次",
    "Allow this time": "仅允许本次",
    "Allow for this session": "本次会话内允许",
    "Allow this session": "本次会话内允许",
    "Allow for session": "本次会话内允许",
    "Always allow this session": "本次会话内始终允许",
    "Allow always": "始终允许",
    "Always allow": "始终允许",
    "Always Allow": "始终允许",
    "Allow all": "全部允许",
    "Allow for this project": "本项目内允许",
    Approve: "批准",
    "Approve once": "仅批准本次",
    "Approve for this session": "本次会话内批准",
    "Approve session": "批准本次会话",
    "Approve all": "全部批准",
    Accept: "接受",
    "Accept once": "仅接受本次",
    "Accept for session": "本次会话内接受",
    "Accept for this session": "本次会话内接受",
    Reject: "拒绝",
    Decline: "拒绝",
    Deny: "拒绝",
    "Deny once": "仅拒绝本次",
    "Deny always": "始终拒绝",
    "Always deny": "始终拒绝",
    "Never allow": "永不允许",
    "Do not allow": "不允许",
    "Don't allow": "不允许",
    "Don’t allow": "不允许",
    "Yes, proceed": "是，继续",
    "Yes, proceed (y)": "是，继续（y）",
    "No, and tell Codex what to do differently": "否，并告诉 Codex 怎样调整",
    "Approve and run": "批准并运行",
    "Run command": "运行命令",
    "Apply changes": "应用更改",
    "Request changes": "要求修改",
    "Reject and send feedback": "拒绝并发送反馈",
    "Yes, implement the plan": "是，执行计划",
    "No, stay in Plan mode": "否，留在规划模式",
    "Permission required": "需要授权",
    "Approval required": "需要批准",
    "Command approval": "命令执行审批",
    "File read approval": "文件读取审批",
    "File change approval": "文件更改审批",
    "↩ Approve · Esc Deny": "↩ 批准 · Esc 拒绝",
  });
  const questions = dict({
    Yes: "是",
    No: "否",
    OK: "确定",
    Okay: "确定",
    "Yes (Recommended)": "是（推荐）",
    "Yes (recommended)": "是（推荐）",
    "No (Recommended)": "否（推荐）",
    "No (recommended)": "否（推荐）",
    "Continue (Recommended)": "继续（推荐）",
    Recommended: "推荐",
    "(Recommended)": "（推荐）",
    Continue: "继续",
    Proceed: "继续",
    "Go ahead": "继续",
    Cancel: "取消",
    Stop: "停止",
    "Try again": "重试",
    Retry: "重试",
    Skip: "跳过",
    "Skip for now": "暂时跳过",
    "Not now": "暂时不要",
    Other: "其他",
    "Other...": "其他…",
    "Other…": "其他…",
    "Something else": "其他选项",
    "None of the above": "以上都不选",
    "All of the above": "以上全部",
    "Select all": "全选",
    "Select one": "请选择一项",
    "Select an option": "请选择一项",
    "Choose an option": "请选择一项",
    "Select all that apply": "可选择多项",
    Submit: "提交",
    "Submit answers": "提交回答",
    Question: "问题",
    Questions: "问题",
    Confirmation: "确认",
    Confirm: "确认",
    Next: "下一步",
    "How would you like to proceed?": "你希望接下来怎么做？",
    "How should I proceed?": "接下来该怎么做？",
    "Do you want to proceed?": "是否继续？",
    "Do you want to continue?": "是否继续？",
    "Would you like to proceed?": "是否继续？",
    "Would you like to continue?": "是否继续？",
    "Should I proceed?": "要继续吗？",
    "Should I continue?": "要继续吗？",
    "Continue?": "是否继续？",
    "Are you sure?": "确定吗？",
    "Are you sure you want to continue?": "确定要继续吗？",
    "Which option do you prefer?": "你更倾向于哪个选项？",
    "What would you like to do?": "你想怎么做？",
    "Do you want to run this command?": "是否运行这条命令？",
    "Would you like to run the following command?": "是否运行以下命令？",
    "Do you want to allow this action?": "是否允许此操作？",
    "Do you want to apply these changes?": "是否应用这些更改？",
    "Do you want to approve these changes?": "是否批准这些更改？",
    "Would you like to implement this plan?": "要执行这份计划吗？",
    "Do you want to implement this plan?": "要执行这份计划吗？",
    "Discard changes?": "要放弃更改吗？",
    "Delete this conversation?": "要删除此对话吗？",
    "Remove? The sessions of the members stay.": "确定移除吗？成员的会话会保留。",
    "Rotate this webhook URL? The current URL stops working.": "要更换回调网址吗？当前网址将失效。",
  });

  // Text and metadata inside user material, code, titles, file and model pickers stay untouched.
  const content = [
    "script",
    "style",
    "template",
    "noscript",
    "pre",
    "code",
    "kbd",
    "samp",
    "svg",
    "canvas",
    "iframe",
    "[data-message-id]",
    "[data-message-role]",
    "[data-user-message-bubble]",
    "[data-user-message-body]",
    "[data-original-message]",
    "[data-collab-room-message]",
    "[data-collab-room-member-chip]",
    "[data-collab-room-title]",
    "[data-collab-room-mention]",
    "[data-collab-room-custom-playbook]",
    "[data-inbox-thread]",
    "[data-inbox-done-thread]",
    "[data-thread-item]",
    "[data-project-item]",
    "[data-thread-title-chevron]",
    "[data-file]",
    "[data-file-browser-panel]",
    "[data-file-breadcrumbs]",
    "[data-file-content-focus]",
    "[data-file-info]",
    "[data-file-crumb]",
    "[data-model-slug]",
    "[data-model-picker-provider]",
    "[data-markdown-copy]",
    "[data-approval-detail]",
    '[data-slot="menu-shortcut"]',
    '[data-slot="context-chip"]',
    ".monaco-editor",
    ".cm-editor",
    ".xterm",
  ].join(",");
  const textContent = [
    "input",
    "textarea",
    '[contenteditable]:not([contenteditable="false"])',
    '[role="textbox"]',
    "[data-sidebar-row]",
    "[data-thread-plan-panel]",
    "[data-collab-room-staged-attachments]",
    "[data-model-picker-content]",
    "[data-chat-provider-model-picker-label]",
    "[data-model-picker-sidebar]",
    '[data-slot="select-value"]',
    '[data-slot="select-item"]',
    '[role="option"]',
    "[data-markdown]",
    ".chat-markdown",
    ".markdown-body",
    "[data-lexical-editor]",
  ].join(",");
  const decision =
    "[data-decision],[data-approval-shortcuts] .trail-approval-actions," +
    "[data-approval-shortcuts] .trail-approval-heading,[data-approval-shortcuts] > small," +
    '[data-composer-banner-layout="approval"],[data-slot="composer-banner-actions"],' +
    '[data-v2-item-type="approval_request"] button,[data-chat-composer-floating-layer] [data-slot="menu-item"],' +
    'section[aria-label^="Approval from "] button,section[aria-label*="审批"] button,section[aria-label*="批准"] button';
  const effort =
    "[data-effort-level],[data-effort-row],[data-cosmic-tier-scale]," +
    "[data-v9-cosmic-tier-pill],[data-composer-permission-option],[data-orchestration-permissions]," +
    "[data-composer-perm-mode],[data-composer-plan-mode],[data-model-picker-effort]";
  const chrome = [
    '[data-slot="dialog-title"]',
    '[data-slot="dialog-description"]',
    '[data-slot="dialog-footer"]',
    '[data-slot="alert-dialog-title"]',
    '[data-slot="alert-dialog-description"]',
    '[data-slot="alert-dialog-footer"]',
    '[data-slot="menu-item"]',
    '[data-slot="menu-label"]',
    '[data-slot="menu-sub-trigger"]',
    '[role="menuitem"]',
    '[data-slot="menu-checkbox-item"]',
    '[data-slot="label"]',
    "[data-composer-control-label]",
    "[data-collab-room-form] label",
    "[data-collab-room-preset]",
    "[data-collab-room-open]",
    "[data-collab-room-add-member]",
    "[data-collab-room-playbooks]",
    '[data-slot="composer-banner-actions"]',
    '[data-slot="button"]',
    "[data-sidebar-quick-action]",
    "[data-chat-composer-footer] button",
    '[data-slot="dialog-panel"] label',
    '[role="tab"]',
  ].join(",");
  const dialog =
    '[data-slot="alert-dialog-popup"],[data-slot="dialog-footer"],[data-slot="dialog-description"],' +
    '[data-slot="dialog-title"],[role="alertdialog"]';
  const choice =
    '[data-pending-user-input-toggle],[data-slot="collapsible-panel"] button[aria-pressed]';
  const candidate = new Set(
    [ui, description, options, approvals, questions].flatMap((map) => Array.from(map.keys())),
  );
  const attrs = [
    "placeholder",
    "data-placeholder",
    "aria-placeholder",
    "aria-label",
    "aria-description",
    "title",
  ];
  const blocked = (el) => !!el.closest(content);
  const reserved = (el) => !!el.closest(textContent);

  // In a Base UI select the menu is portalled, so only localize options when its own
  // trigger identifies a reasoning / access selector. Never infer this from the option text.
  function effortSelect(el) {
    let trigger = el.closest('[data-slot="select-trigger"]');
    if (!trigger) {
      const popup = el.closest('[role="listbox"],[data-slot="select-popup"]');
      if (!popup || !popup.id) return false;
      trigger = document.querySelector(
        '[data-slot="select-trigger"][aria-controls="' + CSS.escape(popup.id) + '"]',
      );
    }
    return (
      !!trigger &&
      (trigger.hasAttribute("data-orchestration-permissions") ||
        /(?:思考强度|思考程度|推理强度|Thinking level|Reasoning effort|Permissions|权限)$/.test(
          trigger.getAttribute("aria-label") || "",
        ))
    );
  }
  function isQuestion(el) {
    const region = el.closest('[data-slot="collapsible"]');
    if (!region || !region.querySelector("[data-pending-user-input-toggle]")) return false;
    if (el.closest(choice)) return true;
    // The active question alone is a direct markdown block. Option previews are nested under rows.
    return (
      el.tagName === "P" &&
      !!el.closest('[data-slot="collapsible-panel"] .chat-markdown:first-child') &&
      !el.closest("button,a,li,blockquote")
    );
  }
  function patchText(n) {
    const original = n.data;
    if (!original || original.length > 210) return;
    const key = original.trim();
    if (!candidate.has(key)) return;
    const el = n.parentElement;
    if (!el || blocked(el)) return;
    let zh;
    if (options.has(key) && (el.closest(effort) || effortSelect(el))) zh = options.get(key);
    else if (questions.has(key) && isQuestion(el)) zh = questions.get(key);
    else if (reserved(el)) return;
    else if (el.closest(decision)) zh = approvals.get(key) || questions.get(key) || ui.get(key);
    else if (
      approvals.has(key) &&
      el.closest('[data-slot="menu-item"],[data-slot="inline-button"],[data-slot="button"]')
    )
      zh = approvals.get(key);
    else if (el.closest(dialog))
      zh = questions.get(key) || approvals.get(key) || description.get(key) || ui.get(key);
    else if (
      description.has(key) &&
      el.closest(
        '[data-slot="dialog-panel"],[role="alert"],[role="status"],[data-collab-room-composer],[data-collab-room-problem],[data-slot="tooltip-viewport"]',
      )
    )
      zh = description.get(key);
    else if (el.closest(chrome)) zh = ui.get(key);
    if (zh && zh !== key) n.data = original.replace(key, zh);
  }
  function patchAttr(el, name) {
    const from = el.getAttribute(name);
    if (!from || from.length > 210) return;
    const placeholder = name.endsWith("placeholder");
    const to = placeholder
      ? placeholders.get(from)
      : ui.get(from) || questions.get(from) || approvals.get(from);
    if (!to || blocked(el)) return;
    if (placeholder) {
      // The room-name field uses the current project name as its placeholder.
      if (el.closest("[data-collab-room-form] > .grid:first-child")) return;
    } else if (
      reserved(el) ||
      el.closest(
        '[data-chat-provider-model-picker],[data-slot="select-trigger"],[data-model-picker-provider]',
      ) ||
      !el.matches(
        'button,[data-slot="button"],[role="button"],[role="menuitem"],[role="tab"],[data-decision],[data-pending-user-input-toggle]',
      )
    )
      return;
    el.setAttribute(name, to);
  }
  function scan(node) {
    if (node.nodeType === 3) {
      patchText(node);
      return;
    }
    if (node.nodeType !== 1 || blocked(node)) return;
    const visit = (el) => {
      for (const attr of attrs) if (el.hasAttribute(attr)) patchAttr(el, attr);
    };
    visit(node);
    if (node.matches('input,textarea,[contenteditable]:not([contenteditable="false"])')) return;
    const cursor = document.createTreeWalker(node, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(item) {
        if (item.nodeType === 3) return NodeFilter.FILTER_ACCEPT;
        if (item.matches(content)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    while (cursor.nextNode()) {
      const item = cursor.currentNode;
      if (item.nodeType === 3) patchText(item);
      else visit(item);
    }
  }

  // Batch newly mounted branches once per frame. Never replace elements or rewrite innerHTML.
  const pending = new Set();
  let frame = 0;
  function flush() {
    frame = 0;
    const batch = Array.from(pending);
    pending.clear();
    for (const node of batch) if (node.isConnected) scan(node);
  }
  const observer = new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === "attributes") {
        patchAttr(r.target, r.attributeName);
        continue;
      }
      if (r.type === "characterData") {
        if (r.target.length <= 210 && candidate.has(r.target.data.trim())) pending.add(r.target);
        continue;
      }
      for (const node of r.addedNodes) {
        if (node.nodeType === 3 && (node.length > 210 || !candidate.has(node.data.trim())))
          continue;
        if (node.nodeType !== 1 && node.nodeType !== 3) continue;
        if (!pending.has(node.parentNode)) pending.add(node);
      }
    }
    if (pending.size && !frame) frame = requestAnimationFrame(flush);
  });
  observer.observe(document.documentElement, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: attrs,
  });
  if (document.body) scan(document.body);
})();
