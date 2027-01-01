import type {
  EnvironmentId,
  HerdrControlInput,
  HerdrTarget,
  HerdrTerminal,
  HerdrConversation,
} from "@t3tools/contracts";

export const trialChat = import.meta.env?.VITE_TIANSHU_HERDR_CHAT !== "0";

export function asTarget(coreId: string, row: HerdrTerminal): HerdrTarget {
  return { coreId, address: row.address, createdAt: row.createdAt };
}

export function sessionKey(target: HerdrTarget) {
  return [target.address, target.createdAt, target.coreId].join(".");
}

export function sessionTarget(value: string | undefined): HerdrTarget | null {
  if (!value) return null;
  const match = /^(t[0-9a-z]{1,31})\.(0|[1-9]\d{0,15})\.([^/\p{Cc}]{1,128})$/u.exec(value);
  if (!match?.[1] || !match[3] || !Number.isSafeInteger(Number(match[2]))) return null;
  return { address: match[1], createdAt: Number(match[2]), coreId: match[3] };
}

export function draftKey(environmentId: EnvironmentId, target: HerdrTarget, mode: string) {
  return [environmentId, sessionKey(target), mode].join("/");
}

export function appendOlder(page: HerdrConversation, older: HerdrConversation) {
  if (
    !older.messages ||
    !page.messages ||
    page.revision.split(":")[0] !== older.revision.split(":")[0]
  )
    return page;
  // The visible tail may have moved by more than one page while the user read history.
  const oldEnd = Number(older.revision.split(":")[1]);
  const end = Number(page.revision.split(":")[1]);
  if (oldEnd > end || (page.before !== null && page.before > oldEnd)) return page;
  const first = page.messages[0]?.offset ?? Number.MAX_SAFE_INTEGER;
  return {
    ...page,
    before: older.before,
    messages: [...older.messages.filter((m) => m.offset < first), ...page.messages],
  };
}

export function shouldSendFirst(
  status: HerdrTerminal["status"],
  draft: string,
  intended: string,
  hasMessages = false,
) {
  if (!intended || draft !== intended || hasMessages) return "cancel";
  if (status === "unknown" || status === "working") return "wait";
  return status === "idle" ? "send" : "cancel";
}

export function groupChats(terminals: readonly HerdrTerminal[]) {
  const managed = terminals.filter((row) => row.native);
  const children = new Map<string, HerdrTerminal[]>();
  const seen = new Set<string>();
  const rows: HerdrTerminal[] = [];
  for (const row of managed) {
    const parent = row.native?.parent;
    if (!parent) continue;
    const list = children.get(parent) ?? [];
    list.push(row);
    children.set(parent, list);
  }
  const visit = (row: HerdrTerminal) => {
    if (seen.has(row.address)) return;
    seen.add(row.address);
    rows.push(row);
    children.get(row.address)?.forEach(visit);
  };
  for (const row of managed) if (!row.native?.parent) visit(row);
  managed.forEach(visit);
  return rows;
}

export function chatTitle(value: string) {
  const line = value.trim().split(/[\n。！？]/u, 1)[0] || value;
  return Array.from(line.replace(/\s+/g, " ").trim()).slice(0, 48).join("");
}

export function initialReport(messages: HerdrConversation["messages"]) {
  const last = messages?.at(-1);
  if (!last || last.role !== "assistant" || last.text.length > 16384) return "";
  return last.text;
}

// Lock both ends during a hand-off. Another chat on this same Core stays interactive.
export function operationSlots(action: HerdrControlInput["action"], chat: boolean) {
  if (!chat) return ["terminal"];
  if (action.kind === "start") return [action.parent ? sessionKey(action.parent) : "new"];
  const target = sessionKey(action.target);
  if ((action.kind === "delegate" || action.kind === "send") && action.from)
    return [target, sessionKey(action.from)];
  return [target];
}
