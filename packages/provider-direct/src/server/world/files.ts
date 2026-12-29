// @effect-diagnostics nodeBuiltinImport:off -- The node verifies every transferred file against a SHA-256 receipt.
import * as NodeCrypto from "node:crypto";
import type { DirectFile } from "../client.ts";
import type { Workbench } from "./account.ts";
import { targetAccount } from "./account.ts";
import type { WorldCall } from "./ipc.ts";
import { fields, string, DirectError, type Fields } from "../value.ts";

export async function upload(
  call: WorldCall,
  t: Workbench,
  input: { resident?: string; town: string | null; files: readonly DirectFile[]; id: string },
  signal: AbortSignal,
) {
  const uploaded: Fields[] = [];
  let draft: string | undefined;
  for (const [index, { name, mime, bytes }] of input.files.entries()) {
    const sha256 = NodeCrypto.createHash("sha256").update(bytes).digest("hex");
    const file = { name, media_type: mime, size: bytes.length, sha256 };
    const target: Fields = input.resident
      ? { kind: "resident", resident: input.resident }
      : draft
        ? { kind: "draft", resident: draft, town: input.town }
        : { kind: "new", agent: "claude", town: input.town };
    const operation = NodeCrypto.createHash("sha256")
      .update(JSON.stringify([input.id, index, sha256]))
      .digest("hex");
    const { reply, ...receipt } = await call(
      {
        call: "upload",
        node: null,
        target: { kind: "sent", machine: t.node, target, operation, account: targetAccount(t) },
        file,
      },
      signal,
      bytes,
    );
    const id = string(fields(receipt.conversation ?? receipt.owner).resident);
    if (
      reply !== "uploaded" ||
      !id ||
      id !== (input.resident ?? draft ?? id) ||
      !receipt.id ||
      receipt.sha256 !== sha256 ||
      receipt.size !== file.size
    )
      throw new DirectError({ reason: "attachment" });
    draft = id;
    uploaded.push(receipt);
  }
  return uploaded;
}
