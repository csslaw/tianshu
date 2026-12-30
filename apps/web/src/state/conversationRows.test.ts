import { EnvironmentId, ProjectId, ThreadId, type CollabRoom } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { makeThreadFixture } from "../test-fixtures";
import { conversationRows } from "./conversationRows";

const environmentId = EnvironmentId.make("local");
const projectId = ProjectId.make("project");
const project = { environmentId, projectId };
const first = makeThreadFixture({ ...project, id: ThreadId.make("thread:room:room-a:0") });
const linked = makeThreadFixture({
  ...project,
  id: ThreadId.make("linked"),
  hasPendingApprovals: true,
});
const plain = makeThreadFixture({ ...project, id: ThreadId.make("plain") });
const remote = { ...first, environmentId: EnvironmentId.make("remote") };
const room: CollabRoom = {
  id: "room-a",
  title: "测试协作室",
  projectId,
  members: [first, linked].map((t) => ({
    threadId: t.id,
    name: String(t.id),
    introduced: true,
    seen: 0,
    strength: "",
  })),
  status: "running",
  active: null,
  queue: [],
  messages: [],
  hops: 0,
  maxHops: 8,
  lastSpeaker: null,
  createdAt: first.createdAt,
  updatedAt: first.updatedAt,
};

it("combines linked and generated members into a single actionable local room", () => {
  const result = conversationRows([first, linked, plain, remote], [room], environmentId, project);
  expect(result.threads).toEqual([plain, remote]);
  expect(result.roomRows).toHaveLength(1);
  expect(result.roomRows[0]?.room.id).toBe(room.id);
  expect(result.roomRows[0]?.status).toBe("待授权");
  expect(conversationRows([first], [room], environmentId, project).roomRows[0]?.status).toBe(
    "In progress",
  );
});

it("does not leak archived, filtered or out-of-project rooms into recent work", () => {
  const archived = conversationRows(
    [first, linked, plain],
    [{ ...room, archivedAt: first.updatedAt }],
    environmentId,
    project,
  );
  expect(archived.threads).toEqual([plain]);
  expect(archived.roomRows).toEqual([]);
  expect(conversationRows([plain], [room], environmentId, project).roomRows).toEqual([]);
  expect(
    conversationRows([first], [room], environmentId, {
      ...project,
      projectId: ProjectId.make("other"),
    }).roomRows,
  ).toEqual([]);
});

it("hides reserved member IDs while loading, then respects intentional room removal", () => {
  expect(conversationRows([first, plain, remote], null, environmentId, project).threads).toEqual([
    plain,
    remote,
  ]);
  expect(conversationRows([first, plain], [], environmentId, project).threads).toEqual([
    first,
    plain,
  ]);
});

it("hides subagents spawned by room members from conversation rows", () => {
  const fromGenerated = makeThreadFixture({
    ...project,
    id: ThreadId.make("thread:subagent:scan"),
    lineage: {
      parentThreadId: first.id,
      rootThreadId: first.id,
      relationshipToParent: "subagent",
    },
  });
  const fromLinked = makeThreadFixture({
    ...project,
    id: ThreadId.make("thread:subagent:linked-scan"),
    lineage: {
      parentThreadId: linked.id,
      rootThreadId: linked.id,
      relationshipToParent: "subagent",
    },
  });
  const grandchild = makeThreadFixture({
    ...project,
    id: ThreadId.make("thread:subagent:grandchild"),
    lineage: {
      parentThreadId: fromLinked.id,
      rootThreadId: linked.id,
      relationshipToParent: "subagent",
    },
  });
  const result = conversationRows(
    [first, linked, fromGenerated, fromLinked, grandchild, plain, remote],
    [room],
    environmentId,
    project,
  );
  expect(result.threads).toEqual([plain, remote]);
});
