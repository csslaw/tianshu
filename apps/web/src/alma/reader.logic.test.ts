import { MessageId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { TimelineEntry } from "../session-logic";
import type { ChatMessage } from "../types";
import { readingRows } from "./reader.logic";

const createdAt = "2026-11-21T08:50:00.000Z";
function message(
  text: string,
  role: ChatMessage["role"] = "user",
  streaming = false,
): TimelineEntry {
  return {
    kind: "message",
    id: "timeline-row",
    createdAt,
    message: {
      id: MessageId.make("internal-id"),
      runId: null,
      role,
      text,
      streaming,
      createdAt,
      updatedAt: createdAt,
    },
  };
}

describe("Alma reader projection", () => {
  it("exports only finished visible text, in conversation order, without Tianshu metadata", () => {
    expect(
      readingRows([
        message("seed instructions", "system"),
        message("查看结果"),
        { id: "sent", kind: "sent-message", createdAt, text: "another agent", runId: null },
        message("   "),
        message("**完成**", "assistant"),
        message("pending", "assistant", true),
      ]),
    ).toStrictEqual([
      { role: "user", text: "查看结果", createdAt },
      { role: "assistant", text: "**完成**", createdAt },
    ]);
  });

  it("keeps the newest contiguous group of whole text messages under both limits", () => {
    const rows = readingRows(Array.from({ length: 201 }, (_, index) => message(String(index))));
    expect(rows).toHaveLength(200);
    expect(rows[0]?.text).toBe("1");
    expect(rows.at(-1)?.text).toBe("200");
    const large = "📝".repeat(500_000);
    expect(readingRows([message("earlier"), message(large), message("later")])).toStrictEqual([
      { role: "user", text: "later", createdAt },
    ]);
  });
});
