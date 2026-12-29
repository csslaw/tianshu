// @effect-diagnostics nodeBuiltinImport:off -- Request IDs are synchronous hashes at the protocol boundary.
import * as NodeCrypto from "node:crypto";
import { access, worldUsage, type WorldOptions } from "./access.ts";
import type { ModelSelection } from "@t3tools/contracts";
import type { DirectClient, DirectEvent, DirectMessage, NativeTurn } from "../client.ts";
import { isDirectError, DirectError, fields, string, type Fields } from "../value.ts";

import {
  accountSkills,
  residentId,
  scope,
  sessionKey,
  listedResidents,
  targetAccount,
  type Workbench,
} from "./account.ts";
import { Cursor, history, TurnReader } from "./timeline.ts";
import { projectFor } from "./project.ts";
import { upload } from "./files.ts";

function select(t: Workbench, choice: ModelSelection) {
  const picked =
    choice.model === "default"
      ? (t.models.find((m) => m.isDefault) ?? t.models[0])
      : t.models.find((m) => m.id === choice.model);
  if (!picked) throw new DirectError({ reason: "model" });
  const selected = string(
    choice.options?.find((o) => ["effort", "reasoningEffort", "thought_level"].includes(o.id))
      ?.value,
  );
  if (selected && !picked.efforts?.includes(selected)) throw new DirectError({ reason: "model" });
  return { model: picked.id, effort: selected ?? picked.defaultEffort ?? null };
}

interface Address {
  resident: string;
  target: Workbench;
}
interface Active {
  address?: Address;
  reader?: TurnReader;
  delivery?: string;
  stop: boolean;
}

export function worldClient(options: WorldOptions): DirectClient {
  const { read, resolve, call, legacy } = access(options);
  let current: Active | undefined;
  let following: { id: string; cursor: Cursor } | undefined;
  const stop = async (state: Active, signal: AbortSignal) => {
    state.stop = true;
    if (!state.address) return;
    const { target, resident } = state.address;
    const turn = state.reader?.id;
    if (!turn && !state.delivery) return;
    await call(
      {
        call: "stop",
        machine: target.node,
        resident,
        ...(turn ? { turn } : { words: [state.delivery] }),
      },
      signal,
    );
  };
  const speak = async (
    { target, resident }: Address,
    input: DirectMessage,
    signal: AbortSignal,
  ) => {
    const attachments = await upload(call, target, { ...input, resident, town: null }, signal);
    const id =
      "tianshu-" + NodeCrypto.createHash("sha256").update(input.id).digest("hex").slice(0, 32);
    const result = await call(
      { call: "talk", machine: target.node, to: resident, text: input.text, id, attachments },
      signal,
    );
    if (result.reply !== "spoken" || fields(result.to).resident !== resident)
      throw new DirectError({ reason: "unconfirmed" });
    return result;
  };
  const watch = async (cursor: Cursor, state: Active, reader: TurnReader, signal: AbortSignal) => {
    const subscription = new AbortController();
    const life = AbortSignal.any([signal, subscription.signal]);
    // Live fragments are provisional. Only timeline records can finish a turn.
    const live = call(
      { call: "watch", ...cursor.target, live_only: true },
      life,
      undefined,
      (event) => reader.live(event),
    ).catch(() => undefined);
    try {
      for (;;) {
        const prior = reader.id;
        if (reader.record(await cursor.take(signal))) return;
        if (state.stop && !prior && reader.id) await stop(state, signal);
      }
    } finally {
      subscription.abort();
      await live;
    }
  };
  const execute = async (state: Active, input: NativeTurn) => {
    const { signal, message, emit, cwd, sessionId } = input;
    const { target, world } = await read(signal);
    const { model, effort } = select(target, message.selection);
    let landing: Fields;
    let resident: string;
    let cursor: Cursor;
    if (sessionId) {
      resident = await residentId(sessionId, world, target, legacy);
      cursor =
        following?.id === sessionKey(target, resident) &&
        following.cursor.target.machine === target.node
          ? following.cursor
          : new Cursor(call, { machine: target.node, resident });
      if (cursor !== following?.cursor) await cursor.begin(signal);
      if (input.resume) throw new DirectError({ reason: "unsupported" });
      const live = { target, resident };
      const info = await call(
        { call: "control", machine: target.node, resident, control: { do: "model" } },
        signal,
      );
      const prior = fields(info.controlled);
      if (prior.model !== model || (effort != null && prior.effort !== effort)) {
        await call(
          {
            call: "control",
            machine: target.node,
            resident,
            control: { do: "model", model, effort },
          },
          signal,
        );
      }
      if (state.stop) return emit({ kind: "end", status: "interrupted" });
      landing = await speak(live, message, signal);
    } else {
      if (input.resume) throw new DirectError({ reason: "missing" });
      let town: string | null = null;
      try {
        town = await projectFor(call, world, target, cwd, options.home, signal);
      } catch (error) {
        signal.throwIfAborted();
        if (isDirectError(error) && error.reason === "unauthorized") throw error;
        emit({
          kind: "notice",
          text: "The remote project could not be linked. This conversation runs outside a project.",
        });
      }
      const attachments = await upload(call, target, { ...message, town }, signal);
      if (state.stop) return emit({ kind: "end", status: "interrupted" });
      landing = await call(
        {
          call: "open",
          agent: "claude",
          node: target.node,
          town,
          account: targetAccount(target),
          text: message.text,
          model,
          reasoning_effort: effort,
          attachments,
          ...(target.home ? { home: target.home } : {}),
        },
        signal,
      );
      const location = fields(landing.resident);
      const id = string(location.resident);
      if (landing.reply !== "opened" || !id || location.machine !== target.machine)
        throw new DirectError({ reason: "unconfirmed" });
      resident = id;
      cursor = new Cursor(call, { machine: target.node, resident });
    }
    emit({ kind: "bound", id: sessionKey(target, resident) });
    if (fields(landing.landed).kind === "uncertain")
      throw new DirectError({ reason: "unconfirmed" });
    const reader = new TurnReader(emit, landing, message.text);
    state.reader = reader;
    state.address = { target, resident };
    const delivery = string(landing.delivery);
    if (delivery) state.delivery = delivery;
    if (state.stop) await stop(state, signal);
    await watch(cursor, state, reader, signal);
    following = { id: sessionKey(target, resident), cursor };
  };
  return {
    async canonicalSessionId(id, signal) {
      if (id.startsWith("world:")) return id;
      const { target, resident } = await resolve(id, signal);
      return sessionKey(target, resident);
    },
    async catalog(signal) {
      const { target } = await read(signal);
      const skills = await accountSkills(call, target, signal).catch(() => []);
      return {
        models: target.models,
        ...(skills ? { skills } : {}),
        ...(target.version ? { version: target.version } : {}),
      };
    },
    async usage(signal) {
      const { world, target } = await read(signal);
      return worldUsage(call, target, world, signal);
    },
    async list(cwd, signal) {
      const { world, target } = await read(signal);
      return (await listedResidents(world, target, cwd, legacy)).sort((a, b) =>
        (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""),
      );
    },
    async history(key, _cwd, signal) {
      const { target, resident } = await resolve(key, signal);
      return history(call, { machine: target.node, resident }, signal);
    },
    async run(input) {
      if (current) throw new DirectError({ reason: "busy" });
      current = { stop: false };
      try {
        await execute(current, input);
      } finally {
        current = undefined;
      }
    },
    async interrupt(signal) {
      if (current) await stop(current, signal);
    },
    async answer(id, decision, answers, signal) {
      const active = current;
      if (!active?.address || !active.reader || active.stop)
        throw new DirectError({ reason: "missing" });
      const { target, resident } = active.address;
      const fresh = await resolve(sessionKey(target, resident), signal);
      if (
        active !== current ||
        active.stop ||
        fresh.resident !== resident ||
        scope(fresh.target) !== scope(target)
      )
        throw new DirectError({ reason: "unauthorized" });
      await active.reader.prompts.answer(id, decision, answers, async (control) => {
        const result = await call(
          { call: "control", machine: target.node, resident, control },
          signal,
        );
        if (fields(result.controlled).kind !== "done")
          throw new DirectError({ reason: "unconfirmed" });
      });
    },
    async steer(message, signal) {
      const active = current;
      if (!active?.address || active.stop) throw new DirectError({ reason: "busy" });
      const { target, resident } = active.address;
      const fresh = await resolve(sessionKey(target, resident), signal);
      if (active !== current || active.stop || scope(fresh.target) !== scope(target))
        throw new DirectError({ reason: "busy" });
      const receipt = await speak(fresh, message, signal);
      if (fields(receipt.landed).kind === "uncertain")
        throw new DirectError({ reason: "unconfirmed" });
    },
    async next(signal) {
      const pending = following;
      if (!pending) throw new DirectError({ reason: "missing" });
      const events: DirectEvent[] = [];
      const reader = new TurnReader((e) => events.push(e));
      while (!reader.record(await pending.cursor.take(signal))) signal.throwIfAborted();
      // A continuation can be buffered before logout or revocation and arrive afterwards.
      await resolve(pending.id, signal);
      return events;
    },
  };
}
