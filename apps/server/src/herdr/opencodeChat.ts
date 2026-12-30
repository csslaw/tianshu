// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import type { HerdrChatMessage, HerdrConversation } from "@t3tools/contracts";
import { opencodeTitleMatches, opencodeWinDir, RE_SYSTEM_REMINDER } from "./almaSessions.ts";

const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{3,127}$/;
const messageLimit = 64 * 1024;
const pageLimit = 192 * 1024;
const maxPageMessages = 120;

function obj(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function openReadOnly(home: string): NodeSqlite.DatabaseSync | null {
  const dbPath = NodePath.join(home, "opencode.db");
  try {
    const stat = NodeFS.lstatSync(dbPath, { throwIfNoEntry: false });
    if (!stat || !stat.isFile() || stat.size === 0 || NodeFS.realpathSync(dbPath) !== dbPath) {
      return null;
    }
    const conn = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
    conn.exec("PRAGMA busy_timeout = 200");
    return conn;
  } catch {
    return null;
  }
}

function hasTable(conn: NodeSqlite.DatabaseSync, name: string): boolean {
  return !!conn.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
}

function hasColumn(conn: NodeSqlite.DatabaseSync, table: string, col: string): boolean {
  try {
    const rows = conn.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name?: string }>;
    return rows.some((row) => row.name === col);
  } catch {
    return false;
  }
}

function resolvePosixDirs(cwd: string): string[] {
  const dir = NodePath.resolve(cwd);
  try {
    const real = NodeFS.realpathSync(dir);
    if (real && real !== dir) return [dir, real];
  } catch {
    // Directory may no longer exist when inspecting archived history.
  }
  return [dir];
}

function extractRelay(raw: string): { text: string; from?: string } | null {
  const text = raw.replace(RE_SYSTEM_REMINDER, "").trim();
  const relay = /^<hc from="(t[0-9a-z]{1,31})">([\s\S]+)<\/hc>$/.exec(text);
  if (relay?.[1] && relay[2]) return { text: relay[2], from: relay[1] };
  return text ? { text } : null;
}

export function findOpencodeSession(input: {
  readonly home: string;
  readonly cwd: string;
  readonly createdAt: number;
  readonly title?: string | undefined;
  readonly claimedIds?: ReadonlySet<string> | undefined;
  readonly platform?: NodeJS.Platform | undefined;
}): string | null {
  const conn = openReadOnly(input.home);
  if (!conn) return null;
  try {
    const win = (input.platform ?? (NodePath.sep === "\\" ? "win32" : "darwin")) === "win32";
    const dirs = win ? [opencodeWinDir(input.cwd)] : resolvePosixDirs(input.cwd);
    const where = win
      ? "rtrim(lower(replace(directory, '/', '\\')), '\\') = ?"
      : dirs.length > 1
        ? "directory IN (?, ?)"
        : "directory = ?";
    const since = Math.max(0, input.createdAt - 2000);
    const byId = new Map<string, { id: string; title: string; timeUpdated: number }>();
    const collect = (table: string) => {
      if (!hasTable(conn, table)) return;
      const titleExpr = hasColumn(conn, table, "title") ? "title" : "'' AS title";
      const rows = conn
        .prepare(
          `SELECT id, ${titleExpr}, time_updated AS t FROM ${table} WHERE ${where} AND parent_id IS NULL AND time_archived IS NULL AND time_updated >= ? ORDER BY time_updated DESC`,
        )
        .all(...dirs, since) as Array<{ id?: unknown; title?: unknown; t?: unknown }>;
      for (const row of rows) {
        const id = str(row.id);
        const timeUpdated = typeof row.t === "number" ? row.t : 0;
        if (!SESSION_ID.test(id) || input.claimedIds?.has(id)) continue;
        const existing = byId.get(id);
        if (!existing || timeUpdated > existing.timeUpdated) {
          byId.set(id, { id, title: str(row.title), timeUpdated });
        }
      }
    };
    collect("session_v2");
    collect("session");
    const candidates = [...byId.values()].toSorted((a, b) => b.timeUpdated - a.timeUpdated);
    if (!candidates.length) return null;
    if (input.title) {
      const titled = candidates.find((row) => opencodeTitleMatches(input.title, row.title));
      if (titled) return titled.id;
    }
    return candidates[0]!.id;
  } catch {
    return null;
  } finally {
    conn.close();
  }
}

function collectMessages(
  conn: NodeSqlite.DatabaseSync,
  sessionId: string,
  fallbackTime: number,
): { messages: HerdrChatMessage[]; updatedAt: number } | null {
  const messages: HerdrChatMessage[] = [];
  let updatedAt = fallbackTime;
  const push = (role: HerdrChatMessage["role"], text: string, time: number, from?: string) => {
    const trimmed =
      text.length > messageLimit ? text.slice(0, messageLimit).toWellFormed() + "…" : text;
    if (!trimmed) return;
    messages.push({
      offset: messages.length + 1,
      role,
      text: trimmed,
      time: Number.isFinite(time) && time > 0 ? Math.trunc(time) : fallbackTime,
      ...(from ? { from } : {}),
    });
  };

  if (hasTable(conn, "session_v2") && hasTable(conn, "session_message")) {
    const session = conn
      .prepare("SELECT time_updated AS t FROM session_v2 WHERE id = ?")
      .get(sessionId) as { t?: unknown } | undefined;
    if (session) {
      if (typeof session.t === "number" && session.t > updatedAt) updatedAt = session.t;
      const partsByMsg = new Map<string, Array<Record<string, unknown>>>();
      if (hasTable(conn, "part")) {
        const partOrder = hasColumn(conn, "part", "time_created") ? "time_created, id" : "id";
        const parts = conn
          .prepare(`SELECT message_id, data FROM part WHERE session_id = ? ORDER BY ${partOrder}`)
          .all(sessionId) as Array<{ message_id?: unknown; data?: unknown }>;
        for (const p of parts) {
          const mid = str(p.message_id);
          if (!mid) continue;
          try {
            const parsed = obj(JSON.parse(str(p.data)));
            const list = partsByMsg.get(mid) ?? [];
            list.push(parsed);
            partsByMsg.set(mid, list);
          } catch {
            // Skip malformed part row.
          }
        }
      }
      const orderBy = hasColumn(conn, "session_message", "seq") ? "seq, id" : "time_created, id";
      const rows = conn
        .prepare(
          `SELECT id, type, time_created, time_updated, data FROM session_message WHERE session_id = ? ORDER BY ${orderBy}`,
        )
        .all(sessionId) as Array<{
        id?: unknown;
        type?: unknown;
        time_created?: unknown;
        time_updated?: unknown;
        data?: unknown;
      }>;
      for (const row of rows) {
        const tu = typeof row.time_updated === "number" ? row.time_updated : 0;
        if (tu > updatedAt) updatedAt = tu;
        let data: Record<string, unknown>;
        try {
          data = obj(JSON.parse(str(row.data)));
        } catch {
          continue;
        }
        const timeObj = obj(data.time);
        const at =
          typeof timeObj.created === "number"
            ? timeObj.created
            : typeof row.time_created === "number"
              ? row.time_created
              : fallbackTime;
        if (row.type === "user") {
          const parsed = extractRelay(str(data.text));
          if (parsed) push("user", parsed.text, at, parsed.from);
          continue;
        }
        if (row.type !== "assistant") continue;
        const inline = Array.isArray(data.content) ? data.content.map(obj) : [];
        const partList = partsByMsg.get(str(row.id)) ?? [];
        const content = [...partList, ...inline];
        const ended = typeof timeObj.completed === "number" || !!data.error;
        for (let i = 0; i < content.length; i++) {
          const item = content[i]!;
          const final = ended || i < content.length - 1;
          const itemTime = obj(item.time);
          const when = typeof itemTime.created === "number" ? itemTime.created : at;
          if (item.type === "text" && final) {
            const text = str(item.text).trim();
            if (text) push("assistant", text, when);
          } else if (item.type === "tool") {
            const toolName = str(item.name);
            if (/^[\w.-]{1,96}$/.test(toolName)) push("tool", toolName, when);
          }
        }
      }
      return { messages, updatedAt };
    }
  }

  if (hasTable(conn, "session") && hasTable(conn, "message") && hasTable(conn, "part")) {
    const session = conn
      .prepare("SELECT time_updated AS t FROM session WHERE id = ?")
      .get(sessionId) as { t?: unknown } | undefined;
    if (!session) return null;
    if (typeof session.t === "number" && session.t > updatedAt) updatedAt = session.t;
    const rows = conn
      .prepare(
        "SELECT id, time_created, time_updated, data FROM message WHERE session_id = ? ORDER BY time_created, id",
      )
      .all(sessionId) as Array<{
      id?: unknown;
      time_created?: unknown;
      time_updated?: unknown;
      data?: unknown;
    }>;
    const parts = conn
      .prepare("SELECT message_id, data FROM part WHERE session_id = ? ORDER BY id")
      .all(sessionId) as Array<{ message_id?: unknown; data?: unknown }>;
    const byMsg = new Map<string, Array<Record<string, unknown>>>();
    for (const part of parts) {
      const mid = str(part.message_id);
      if (!mid) continue;
      try {
        const parsed = obj(JSON.parse(str(part.data)));
        const list = byMsg.get(mid) ?? [];
        list.push(parsed);
        byMsg.set(mid, list);
      } catch {
        // Skip malformed part row.
      }
    }
    for (const row of rows) {
      const tu = typeof row.time_updated === "number" ? row.time_updated : 0;
      if (tu > updatedAt) updatedAt = tu;
      let data: Record<string, unknown>;
      try {
        data = obj(JSON.parse(str(row.data)));
      } catch {
        continue;
      }
      const timeObj = obj(data.time);
      const at =
        typeof timeObj.created === "number"
          ? timeObj.created
          : typeof row.time_created === "number"
            ? row.time_created
            : fallbackTime;
      const list = byMsg.get(str(row.id)) ?? [];
      if (data.role === "user") {
        const text = list
          .filter((p) => p.type === "text" && !p.synthetic)
          .map((p) => str(p.text))
          .join("\n");
        const parsed = extractRelay(text);
        if (parsed) push("user", parsed.text, at, parsed.from);
        continue;
      }
      if (data.role !== "assistant") continue;
      const ended = typeof timeObj.completed === "number" || !!data.error;
      for (let i = 0; i < list.length; i++) {
        const p = list[i]!;
        const final = ended || i < list.length - 1;
        const pTime = obj(p.time);
        const when = typeof pTime.start === "number" ? pTime.start : at;
        if (p.type === "text" && !p.synthetic && final) {
          const text = str(p.text).trim();
          if (text) push("assistant", text, when);
        } else if (p.type === "tool") {
          const toolName = str(p.tool);
          if (/^[\w.-]{1,96}$/.test(toolName)) push("tool", toolName, when);
        }
      }
    }
    return { messages, updatedAt };
  }

  return null;
}

export function readOpencodeConversation(input: {
  readonly home: string;
  readonly sessionId: string;
  readonly version: string;
  readonly fallbackTime: number;
  readonly before?: number | undefined;
  readonly revision?: string | undefined;
}): HerdrConversation | undefined {
  if (!SESSION_ID.test(input.sessionId)) return undefined;
  const conn = openReadOnly(input.home);
  if (!conn) return undefined;
  try {
    const collected = collectMessages(conn, input.sessionId, input.fallbackTime);
    if (!collected) return undefined;
    const total = collected.messages.length;
    const end = input.before !== undefined ? Math.min(input.before, total) : total;
    const revision = [input.version, end, collected.updatedAt].join(":");
    if (input.revision === revision) return { revision, before: null };
    const slice: HerdrChatMessage[] = [];
    let remaining = pageLimit;
    let index = end - 1;
    while (index >= 0) {
      const msg = collected.messages[index]!;
      if (slice.length >= maxPageMessages || msg.text.length > remaining) break;
      slice.push(msg);
      remaining -= msg.text.length;
      index -= 1;
    }
    slice.reverse();
    const before = index >= 0 ? (slice[0]?.offset ?? index + 1) : null;
    return { revision, before, messages: slice };
  } catch {
    return undefined;
  } finally {
    conn.close();
  }
}
