import type { TimelineEntry } from "../session-logic";

export function readingRows(entries: ReadonlyArray<TimelineEntry>) {
  const rows = [];
  let size = 0;
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]!;
    if (entry.kind !== "message") continue;
    const { role, text, streaming, createdAt } = entry.message;
    if (streaming || role === "system" || !text.trim()) continue;
    size += text.length;
    if (size > 1_000_000) break;
    rows.push({ role, text, createdAt });
    if (rows.length === 200) break;
  }
  return rows.reverse();
}
