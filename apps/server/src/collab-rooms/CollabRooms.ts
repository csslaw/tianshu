/**
 * The collaboration rooms. The rules in `roomMachine.ts` decide who speaks next; this service
 * keeps the rooms (saved to `<state>/collab-rooms.json`, so a room outlives a restart), applies
 * what happens to them one room at a time, and hands the actions the rules ask for to a runner
 * that the thread services install once they are up.
 */
// @effect-diagnostics nodeBuiltinImport:off -- a unique id for each room.
import * as NodeCrypto from "node:crypto";

import {
  type ChatAttachment,
  COLLAB_ROOM_MAX_HOPS_LIMIT,
  COLLAB_ROOM_MAX_MEMBERS,
  COLLAB_ROOM_MIN_MEMBERS,
  CollabRoom,
  CollabRoomError,
  type CollabRoomList,
  type CollabRoomMember,
  type CollabRoomMemberInput,
  type CollabRoomTurn,
  type CreateCollabRoomInput,
  type CreateCollabRoomResult,
  type MessageId,
  type PostCollabRoomMessageInput,
  type ProjectId,
  type ThreadId,
  type UpdateCollabRoomInput,
} from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ServerConfig from "../config.ts";
import { removeStaleTempFiles } from "../stateFile.ts";
import {
  type RoomAction,
  type RoomEvent,
  activeTurnsOf,
  memberProblem,
  step,
} from "./roomMachine.ts";

type RunnerFailure = { readonly message: string };

/** What the room asks of the thread services; they fail with a message the user can act on. */
export interface CollabRoomRunner {
  /** A new session in the project for one member. */
  readonly createThread: (input: {
    readonly roomId: string;
    readonly index: number;
    readonly projectId: ProjectId;
    readonly title: string;
    readonly member: CollabRoomMemberInput;
  }) => Effect.Effect<ThreadId, RunnerFailure>;
  /** Verifies an existing thread in the project can join a room as a member's session. */
  readonly attachThread?: (input: {
    readonly projectId: ProjectId;
    readonly threadId: ThreadId;
  }) => Effect.Effect<ThreadId, RunnerFailure>;
  /** Removes a session made for a room that could not be set up. */
  readonly deleteThread: (threadId: ThreadId) => Effect.Effect<void>;
  /** Claims pending uploads into durable room-scoped attachments before storing the message. */
  readonly claimAttachments?: (input: {
    readonly roomId: string;
    readonly attachments: ReadonlyArray<ChatAttachment>;
  }) => Effect.Effect<ReadonlyArray<ChatAttachment>, RunnerFailure>;
  /** Puts a turn to the member: a message in its session, queued if it is busy. */
  readonly sendTurn: (input: {
    readonly roomId: string;
    readonly projectId: ProjectId;
    readonly member: CollabRoomMember;
    readonly messageId: MessageId;
    readonly text: string;
    readonly attachments?: ReadonlyArray<ChatAttachment>;
  }) => Effect.Effect<void, RunnerFailure>;
  /** Injects a mid-turn interjection into a member's currently running turn; returns false if unavailable. */
  readonly steerTurn?: (input: {
    readonly roomId: string;
    readonly projectId: ProjectId;
    readonly member: CollabRoomMember;
    readonly messageId: MessageId;
    readonly text: string;
    readonly attachments?: ReadonlyArray<ChatAttachment>;
  }) => Effect.Effect<boolean, RunnerFailure>;
  readonly stopTurn: (threadId: ThreadId) => Effect.Effect<void, RunnerFailure>;
  /** A title for a room from its first message, as a new thread gets one; none when it fails. */
  readonly titleFor?: (input: {
    readonly projectId: ProjectId;
    readonly text: string;
  }) => Effect.Effect<string | undefined>;
  /** Renames a member's session after the room it was made for. */
  readonly renameThread?: (threadId: ThreadId, title: string) => Effect.Effect<void>;
}

const RoomsJson = Schema.fromJsonString(Schema.Array(CollabRoom));
const decodeRooms = Schema.decodeUnknownEffect(RoomsJson);
const encodeRooms = Schema.encodeEffect(RoomsJson);

/** Where rooms outlive the server; absent, they live only in memory, as in tests. */
export interface CollabRoomStore {
  /** Fails when the file cannot be read; nothing is then saved over it. */
  readonly load: Effect.Effect<ReadonlyArray<CollabRoom>, CollabRoomError>;
  readonly save: (rooms: ReadonlyArray<CollabRoom>) => Effect.Effect<void>;
}

export class CollabRooms extends Context.Service<
  CollabRooms,
  {
    readonly changes: Stream.Stream<CollabRoomList>;
    readonly create: (
      input: CreateCollabRoomInput,
    ) => Effect.Effect<CreateCollabRoomResult, CollabRoomError>;
    readonly post: (input: PostCollabRoomMessageInput) => Effect.Effect<void, CollabRoomError>;
    readonly update: (input: UpdateCollabRoomInput) => Effect.Effect<void, CollabRoomError>;
    readonly stop: (roomId: string) => Effect.Effect<void, CollabRoomError>;
    /** Removes the room; the members' sessions stay as they are. */
    readonly remove: (roomId: string) => Effect.Effect<void, CollabRoomError>;
    /** Applies something that happened in the room, then carries out what follows. */
    readonly handle: (roomId: string, event: RoomEvent) => Effect.Effect<void>;
    /** The room and turn a member's session is working on, if any. */
    readonly turnOf: (
      threadId: ThreadId,
    ) => Effect.Effect<{ readonly roomId: string; readonly turn: CollabRoomTurn } | undefined>;
    /** Whether this thread belongs to a collaboration room as a member's session. */
    readonly hasThread: (threadId: ThreadId) => Effect.Effect<boolean>;
    readonly all: Effect.Effect<CollabRoomList>;
    /** Set by the service that can start sessions and run threads, once it is up. */
    readonly setRunner: (run: CollabRoomRunner) => Effect.Effect<void>;
  }
>()("t3/collab-rooms/CollabRooms") {}

const sortedByStart = (rooms: ReadonlyArray<CollabRoom>) =>
  rooms.toSorted((left, right) => left.createdAt.localeCompare(right.createdAt));

export const makeWith = Effect.fn("CollabRooms.make")(function* (
  store: CollabRoomStore | undefined,
) {
  const loaded = yield* Effect.result(store === undefined ? Effect.succeed([]) : store.load);
  // Nothing is saved over a file that could not be read, so what it holds can still be recovered.
  const unreadable = Result.isFailure(loaded) ? loaded.failure : null;
  const requireReadable: Effect.Effect<void, CollabRoomError> =
    unreadable === null ? Effect.void : Effect.fail(unreadable);
  const state = yield* SubscriptionRef.make<ReadonlyArray<CollabRoom>>(
    sortedByStart(Result.isSuccess(loaded) ? loaded.success : []),
  );
  const runner = yield* Ref.make<CollabRoomRunner | undefined>(undefined);
  const saveLock = yield* Semaphore.make(1);
  const perRoom = yield* KeyedLock.make<string>();
  const namingInFlight = new Set<string>();

  // Saves whatever is held when it runs, so the last save always holds the latest state. Reaching
  // it with an unreadable file means a change skipped `requireReadable`.
  const persist =
    unreadable !== null
      ? Effect.die(unreadable)
      : store === undefined
        ? Effect.void
        : saveLock.withPermits(1)(
            SubscriptionRef.get(state).pipe(Effect.flatMap((all) => store.save(all))),
          );

  const replace = (next: CollabRoom) =>
    SubscriptionRef.update(state, (rooms) =>
      rooms.some((room) => room.id === next.id)
        ? rooms.map((room) => (room.id === next.id ? next : room))
        : [...rooms, next],
    ).pipe(Effect.andThen(persist));

  const dropRoom = (roomId: string) =>
    SubscriptionRef.update(state, (rooms) => rooms.filter((room) => room.id !== roomId)).pipe(
      Effect.andThen(persist),
    );

  const find = (roomId: string) =>
    SubscriptionRef.get(state).pipe(
      Effect.map((rooms) => rooms.find((room) => room.id === roomId)),
    );

  const now = DateTime.now.pipe(Effect.map(DateTime.formatIso));

  // After a restart the thread services may come up a moment after the first room is touched.
  const awaitRunner = Effect.gen(function* () {
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const run = yield* Ref.get(runner);
      if (run !== undefined) return run;
      yield* Effect.sleep("500 millis");
    }
    return undefined;
  });

  const runActions = Effect.fn("CollabRooms.runActions")(function* (
    room: CollabRoom,
    actions: ReadonlyArray<RoomAction>,
  ): Effect.fn.Return<void> {
    const run = yield* awaitRunner;
    for (const action of actions) {
      if (action.type === "stop_turn") {
        if (run !== undefined) {
          yield* run.stopTurn(action.threadId).pipe(
            Effect.catch((error) =>
              Effect.logWarning("could not stop a room member's turn", {
                message: error.message,
              }),
            ),
          );
        }
        continue;
      }
      if (action.type === "steer_turn") {
        const steered =
          run === undefined || run.steerTurn === undefined
            ? false
            : yield* run
                .steerTurn({
                  roomId: room.id,
                  projectId: room.projectId,
                  member: action.member,
                  messageId: action.messageId,
                  text: action.text,
                  ...(action.attachments && action.attachments.length > 0
                    ? { attachments: action.attachments }
                    : {}),
                })
                .pipe(
                  Effect.catch((error) =>
                    Effect.logWarning("could not steer a room member's turn", {
                      roomId: room.id,
                      member: action.member.name,
                      message: error.message,
                    }).pipe(Effect.as(false)),
                  ),
                );
        if (!steered) {
          const current = yield* find(room.id);
          if (current === undefined) return;
          const result = step(current, {
            type: "steer_not_delivered",
            member: action.member.name,
            previousSeen: action.previousSeen,
            at: yield* now,
          });
          if (result.room !== current) {
            yield* replace(result.room);
            if (result.actions.length > 0) {
              yield* runActions(result.room, result.actions);
            }
          }
        }
        continue;
      }
      const failure =
        run === undefined
          ? "天枢还在启动，请稍后再试。"
          : yield* run
              .sendTurn({
                roomId: room.id,
                projectId: room.projectId,
                member: action.member,
                messageId: action.messageId,
                text: action.text,
                ...(action.attachments && action.attachments.length > 0
                  ? { attachments: action.attachments }
                  : {}),
              })
              .pipe(
                Effect.as(undefined),
                Effect.catch((error) => Effect.succeed(error.message)),
              );
      if (failure === undefined) continue;
      // The member could not be asked: the chain ends here and the user is told why.
      const current = yield* find(room.id);
      if (current === undefined) return;
      const result = step(current, {
        type: "turn_not_started",
        messageId: action.messageId,
        detail: failure,
        at: yield* now,
      });
      if (result.room !== current) yield* replace(result.room);
    }
  });

  const handle: CollabRooms["Service"]["handle"] = (roomId, event) =>
    perRoom
      .withLock(
        roomId,
        Effect.gen(function* () {
          const current = yield* find(roomId);
          if (current === undefined) return;
          const result = step(current, event);
          if (result.room === current) return;
          // Saved before anyone is asked, so a turn is never running without a record of it.
          yield* replace(result.room);
          yield* runActions(result.room, result.actions);
        }),
      )
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("applying an event to a collaboration room failed", {
            roomId,
            event: event.type,
            cause,
          }),
        ),
      );

  const requireRunner = Effect.gen(function* () {
    const run = yield* Ref.get(runner);
    if (run === undefined) {
      return yield* new CollabRoomError({
        message: "天枢还在启动，请稍后再试。",
      });
    }
    return run;
  });

  const hasThread: CollabRooms["Service"]["hasThread"] = (threadId) =>
    SubscriptionRef.get(state).pipe(
      Effect.map((rooms) =>
        rooms.some((room) => room.members.some((member) => member.threadId === threadId)),
      ),
    );

  const provisionMembers = Effect.fn("CollabRooms.provisionMembers")(function* (input: {
    readonly roomId: string;
    readonly projectId: ProjectId;
    readonly title: string;
    readonly members: ReadonlyArray<CollabRoomMemberInput>;
    readonly indexFor: (offset: number) => number;
  }) {
    const seenExistingThreads = new Set<ThreadId>();
    for (const member of input.members) {
      if (member.existingThreadId === undefined) continue;
      if (seenExistingThreads.has(member.existingThreadId)) {
        return yield* new CollabRoomError({
          message: "两个成员不能共用同一个会话。",
        });
      }
      seenExistingThreads.add(member.existingThreadId);
      if (yield* hasThread(member.existingThreadId)) {
        return yield* new CollabRoomError({
          message: "该会话已属于某个协作室。",
        });
      }
    }
    const run = yield* requireRunner;
    const made: Array<CollabRoomMember> = [];
    const createdThreadIds: Array<ThreadId> = [];
    const rollbackCreatedThreads = () =>
      Effect.forEach(createdThreadIds, (threadId) => run.deleteThread(threadId), {
        discard: true,
      });
    for (const [offset, member] of input.members.entries()) {
      if (member.existingThreadId !== undefined) {
        if (run.attachThread === undefined) {
          yield* rollbackCreatedThreads();
          return yield* new CollabRoomError({
            message: `无法为 ${member.name} 接入已有会话：当前不支持接入已有会话。`,
          });
        }
        const attached = yield* run
          .attachThread({
            projectId: input.projectId,
            threadId: member.existingThreadId,
          })
          .pipe(Effect.result);
        if (attached._tag === "Failure") {
          yield* rollbackCreatedThreads();
          return yield* new CollabRoomError({
            message: `无法为 ${member.name} 接入已有会话：${attached.failure.message}`,
          });
        }
        made.push({
          name: member.name,
          strength: member.strength,
          threadId: attached.success,
          introduced: false,
          seen: 0,
        });
        continue;
      }
      const created = yield* run
        .createThread({
          roomId: input.roomId,
          index: input.indexFor(offset),
          projectId: input.projectId,
          title: `${input.title} · ${member.name}`,
          member,
        })
        .pipe(Effect.result);
      if (created._tag === "Failure") {
        yield* rollbackCreatedThreads();
        return yield* new CollabRoomError({
          message: `无法为 ${member.name} 开启会话：${created.failure.message}`,
        });
      }
      createdThreadIds.push(created.success);
      made.push({
        name: member.name,
        strength: member.strength,
        threadId: created.success,
        introduced: false,
        seen: 0,
      });
    }
    return made;
  });

  const create: CollabRooms["Service"]["create"] = Effect.fn("CollabRooms.create")(
    function* (input) {
      yield* requireReadable;
      if (input.maxHops > COLLAB_ROOM_MAX_HOPS_LIMIT) {
        return yield* new CollabRoomError({
          message: `一条接力链最多进行 ${COLLAB_ROOM_MAX_HOPS_LIMIT} 轮。`,
        });
      }
      const problem = memberProblem(input.members, {
        min: COLLAB_ROOM_MIN_MEMBERS,
        max: COLLAB_ROOM_MAX_MEMBERS,
      });
      if (problem !== null) return yield* new CollabRoomError({ message: problem });
      const roomId = `room-${NodeCrypto.randomUUID()}`;
      const made = yield* provisionMembers({
        roomId,
        projectId: input.projectId,
        title: input.title,
        members: input.members,
        indexFor: (offset) => offset,
      });
      const at = yield* now;
      yield* replace({
        id: roomId,
        projectId: input.projectId,
        title: input.title,
        members: made,
        messages: [],
        status: "idle",
        active: null,
        activeTurns: [],
        queue: [],
        hops: 0,
        maxHops: input.maxHops,
        lastSpeaker: null,
        ...(input.autoTitle === true ? { titleAuto: true } : {}),
        createdAt: at,
        updatedAt: at,
      });
      return { roomId };
    },
  );

  /** Names a room the user left unnamed from its first message, and the sessions made for it. */
  const nameRoom = Effect.fn("CollabRooms.nameRoom")(
    function* (roomId: string, text: string) {
      const run = yield* awaitRunner;
      const room = yield* find(roomId);
      if (run?.titleFor === undefined || room === undefined) return;
      // Who a message is for says nothing about what it is about.
      const words = text
        .replace(/(^|\s)@\S+/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      if (words === "") return;
      const title = yield* run.titleFor({ projectId: room.projectId, text: words });
      if (title === undefined) return;
      const named = yield* perRoom.withLock(
        roomId,
        Effect.gen(function* () {
          const current = yield* find(roomId);
          // Named by the user meanwhile, or gone.
          if (current === undefined || current.titleAuto !== true) return undefined;
          const next = { ...current, title, titleAuto: false, updatedAt: yield* now };
          yield* replace(next);
          return next;
        }),
      );
      if (named === undefined || run.renameThread === undefined) return;
      const renameThread = run.renameThread;
      // A session brought into the room keeps the name it had.
      yield* Effect.forEach(
        named.members.filter((member) => member.threadId.startsWith(`thread:room:${roomId}:`)),
        (member) => renameThread(member.threadId, `${title} · ${member.name}`),
        { discard: true },
      );
    },
    (effect, roomId) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("a collaboration room could not be named", { roomId, cause }),
        ),
        Effect.ensuring(Effect.sync(() => void namingInFlight.delete(roomId))),
      ),
  );

  const post: CollabRooms["Service"]["post"] = Effect.fn("CollabRooms.post")(function* (input) {
    yield* requireReadable;
    const trimmedText = input.text.trim();
    const rawAttachments = input.attachments ?? [];
    if (trimmedText === "" && rawAttachments.length === 0) {
      return yield* new CollabRoomError({ message: "消息不能为空。" });
    }
    const room = yield* find(input.roomId);
    if (room === undefined) {
      return yield* new CollabRoomError({ message: "这个协作室已不存在。" });
    }
    let attachments: ReadonlyArray<ChatAttachment> = rawAttachments;
    if (rawAttachments.length > 0) {
      const run = yield* awaitRunner;
      if (run?.claimAttachments !== undefined) {
        attachments = yield* run
          .claimAttachments({ roomId: input.roomId, attachments: rawAttachments })
          .pipe(Effect.mapError((error) => new CollabRoomError({ message: error.message })));
      }
    }
    const shouldName = room.titleAuto === true && !namingInFlight.has(input.roomId);
    yield* handle(input.roomId, {
      type: "user_posted",
      text: trimmedText,
      ...(attachments.length > 0 ? { attachments } : {}),
      at: yield* now,
      ...(input.parallel !== undefined ? { parallel: input.parallel } : {}),
    });
    // Naming waits on a model; the message does not. Retry on later posts until a title sticks.
    if (shouldName) {
      const hasBodyWords =
        trimmedText
          .replace(/(^|\s)@\S+/g, " ")
          .replace(/\s+/g, " ")
          .trim() !== "";
      const namingText = hasBodyWords
        ? trimmedText
        : attachments.map((attachment) => attachment.name).join(" ");
      namingInFlight.add(input.roomId);
      yield* Effect.forkDetach(nameRoom(input.roomId, namingText));
    }
  });

  const update: CollabRooms["Service"]["update"] = Effect.fn("CollabRooms.update")(
    function* (input) {
      yield* requireReadable;
      if (input.maxHops !== undefined && input.maxHops > COLLAB_ROOM_MAX_HOPS_LIMIT) {
        return yield* new CollabRoomError({
          message: `一条接力链最多进行 ${COLLAB_ROOM_MAX_HOPS_LIMIT} 轮。`,
        });
      }
      yield* perRoom.withLock(
        input.roomId,
        Effect.gen(function* () {
          const current = yield* find(input.roomId);
          if (current === undefined) {
            return yield* new CollabRoomError({ message: "这个协作室已不存在。" });
          }
          const removeSet = new Set(input.removeMemberNames ?? []);
          const activeNames = new Set(activeTurnsOf(current).map((turn) => turn.member));
          for (const name of removeSet) {
            if (activeNames.has(name)) {
              return yield* new CollabRoomError({
                message: `${name} 正在发言，暂时不能移除。`,
              });
            }
          }
          const keptMembers = current.members.filter((member) => !removeSet.has(member.name));
          const additions = input.addMembers ?? [];
          const problem = memberProblem([...keptMembers, ...additions], {
            min: COLLAB_ROOM_MIN_MEMBERS,
            max: COLLAB_ROOM_MAX_MEMBERS,
          });
          if (problem !== null) {
            return yield* new CollabRoomError({ message: problem });
          }
          const nextTitle = input.title?.trim() ? input.title.trim() : current.title;
          const baseIndex = NodeCrypto.randomInt(1_000, 999_999);
          const addedMembers =
            additions.length === 0
              ? []
              : yield* provisionMembers({
                  roomId: current.id,
                  projectId: current.projectId,
                  title: nextTitle,
                  members: additions,
                  indexFor: (offset) => baseIndex + offset,
                });
          const nextMembers = [...keptMembers, ...addedMembers];
          const nextMemberNames = new Set(nextMembers.map((member) => member.name));
          const nextQueue = current.queue.filter((name) => nextMemberNames.has(name));
          const nextLastSpeaker =
            current.lastSpeaker !== null && nextMemberNames.has(current.lastSpeaker)
              ? current.lastSpeaker
              : null;
          const at = yield* now;
          const base =
            input.archived === true && current.status === "running"
              ? step(current, { type: "stop", at })
              : { room: current, actions: [] as ReadonlyArray<RoomAction> };
          const nextPinnedAt =
            input.archived === true
              ? null
              : input.pinned === true
                ? (current.pinnedAt ?? at)
                : input.pinned === false
                  ? null
                  : current.pinnedAt;
          const nextArchivedAt =
            input.archived === true
              ? (current.archivedAt ?? at)
              : input.archived === false
                ? null
                : current.archivedAt;
          yield* replace({
            ...base.room,
            title: nextTitle,
            // A name the user gives is kept.
            ...(input.title?.trim() && current.titleAuto === true ? { titleAuto: false } : {}),
            ...(nextPinnedAt !== undefined ? { pinnedAt: nextPinnedAt } : {}),
            ...(nextArchivedAt !== undefined ? { archivedAt: nextArchivedAt } : {}),
            members: nextMembers,
            maxHops: input.maxHops ?? current.maxHops,
            queue: base.actions.length > 0 ? [] : nextQueue,
            lastSpeaker: nextLastSpeaker,
            updatedAt: at,
          });
          if (base.actions.length > 0) {
            yield* runActions(base.room, base.actions);
          }
          if (nextTitle !== current.title) {
            const run = yield* Ref.get(runner);
            if (run?.renameThread !== undefined) {
              const renameThread = run.renameThread;
              yield* Effect.forEach(
                nextMembers.filter((member) =>
                  member.threadId.startsWith(`thread:room:${current.id}:`),
                ),
                (member) => renameThread(member.threadId, `${nextTitle} · ${member.name}`),
                { discard: true },
              ).pipe(Effect.ignore);
            }
          }
        }),
      );
    },
  );

  const stop: CollabRooms["Service"]["stop"] = Effect.fn("CollabRooms.stop")(function* (roomId) {
    yield* requireReadable;
    const room = yield* find(roomId);
    if (room === undefined) {
      return yield* new CollabRoomError({ message: "这个协作室已不存在。" });
    }
    yield* handle(roomId, { type: "stop", at: yield* now });
  });

  const remove: CollabRooms["Service"]["remove"] = Effect.fn("CollabRooms.remove")(
    function* (roomId) {
      yield* requireReadable;
      if ((yield* find(roomId)) === undefined) {
        return yield* new CollabRoomError({ message: "这个协作室已不存在。" });
      }
      yield* handle(roomId, { type: "stop", at: yield* now });
      yield* perRoom.withLock(roomId, dropRoom(roomId));
    },
  );

  const turnOf: CollabRooms["Service"]["turnOf"] = (threadId) =>
    SubscriptionRef.get(state).pipe(
      Effect.map((rooms) => {
        for (const room of rooms) {
          for (const turn of activeTurnsOf(room)) {
            const speaker = room.members.find((member) => member.name === turn.member);
            if (speaker?.threadId === threadId) return { roomId: room.id, turn };
          }
        }
        return undefined;
      }),
    );

  return CollabRooms.of({
    changes: SubscriptionRef.changes(state),
    create,
    post,
    update,
    stop,
    remove,
    handle,
    turnOf,
    hasThread,
    all: SubscriptionRef.get(state),
    setRunner: Effect.fn("CollabRooms.setRunner")(function* (run: CollabRoomRunner) {
      yield* Ref.set(runner, run);
    }),
  });
});

/** Held in memory only. */
export const make = makeWith(undefined);

/**
 * Rooms in a JSON file, saved whole and atomically. A file that cannot be read stays where it is,
 * and nothing is saved over it until the server can read it again.
 */
export const fileStore = Effect.fn("CollabRooms.fileStore")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const none: ReadonlyArray<CollabRoom> = [];
  yield* removeStaleTempFiles(file);
  const load = fs.readFileString(file).pipe(
    Effect.flatMap((text) => decodeRooms(text)),
    Effect.catch((error) =>
      PlatformError.isPlatformError(error) && error.reason._tag === "NotFound"
        ? Effect.succeed(none)
        : Effect.logError("Could not read the collaboration rooms", { file, error }).pipe(
            Effect.andThen(
              Effect.fail(
                new CollabRoomError({
                  message: `协作室记录读不出来。为避免覆盖，原文件原样保留，所有协作室操作暂停。修好或移走这个文件后重启天枢即可恢复：${file}`,
                }),
              ),
            ),
          ),
    ),
  );
  const save = Effect.fn("CollabRooms.save")(
    (rooms: ReadonlyArray<CollabRoom>) =>
      encodeRooms(rooms).pipe(
        Effect.flatMap((contents) => writeFileStringAtomically({ filePath: file, contents })),
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
      ),
    Effect.catch((error) => Effect.logError("Could not save the collaboration rooms", error)),
  );
  return { load, save } satisfies CollabRoomStore;
});

export const layer = Layer.effect(
  CollabRooms,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    return yield* makeWith(yield* fileStore(path.join(config.stateDir, "collab-rooms.json")));
  }),
);
