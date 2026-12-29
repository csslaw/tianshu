import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import { EnvironmentAuthorizationError } from "./auth.ts";
import {
  HerdrControlInput,
  HerdrError,
  HerdrSnapshot,
  HerdrSnapshotInput,
  HerdrTarget,
} from "./herdr.ts";
import {
  OrchestrationLoopAckResult,
  OrchestrationLoopError,
  OrchestrationLoopList,
  OrchestrationLoopPreflight,
  OrchestrationLoopThreadInput,
  StartOrchestrationLoopInput,
  StartOrchestrationLoopResult,
  SteerOrchestrationLoopInput,
} from "./orchestrationLoop.ts";
import {
  CollabRoomAckResult,
  CollabRoomError,
  CollabRoomIdInput,
  CollabRoomList,
  CreateCollabRoomInput,
  CreateCollabRoomResult,
  PostCollabRoomMessageInput,
  UpdateCollabRoomInput,
} from "./collabRoom.ts";
import {
  AskVibeLearningInput,
  AskVibeLearningResult,
  ExtractVibeLearningHistoryInput,
  ExtractVibeLearningHistoryResult,
  RemoveVibeLearningConceptInput,
  RemoveVibeLearningEdgeInput,
  SaveVibeLearningConceptInput,
  SaveVibeLearningConceptResult,
  StartVibeLearningInput,
  StartVibeLearningResult,
  SyncVibeLearningMarkdownInput,
  SyncVibeLearningMarkdownResult,
  SynthesizeVibeLearningDomainInput,
  SynthesizeVibeLearningDomainResult,
  ToggleVibeLearningKeptInput,
  UpdateVibeLearningConceptInput,
  UpsertVibeLearningEdgeInput,
  UpsertVibeLearningEdgeResult,
  CommitWikiMemoryInput,
  CommitWikiMemoryResult,
  GetWikiMemoryOverviewInput,
  ReadWikiMemoryNoteInput,
  ReadWikiMemoryNoteResult,
  VibeLearningAckResult,
  VibeLearningError,
  VibeLearningSessionIdInput,
  VibeLearningSnapshot,
  WikiMemoryOverviewResult,
} from "./vibeLearning.ts";
import {
  RespondSubSessionProposalInput,
  RespondSubSessionProposalResult,
  SubSessionProposalError,
  SubSessionProposalList,
} from "./subSessionProposal.ts";
import {
  DeleteDynamicWorkflowInput,
  DynamicWorkflowAckResult,
  DynamicWorkflowError,
  DynamicWorkflowSnapshot,
  RespondWorkflowProposalInput,
  RespondWorkflowProposalResult,
  SaveDynamicWorkflowInput,
  SavedDynamicWorkflow,
  StartDynamicWorkflowInput,
  StartDynamicWorkflowResult,
  StopDynamicWorkflowInput,
} from "./dynamicWorkflow.ts";
import {
  PostSwarmMessageInput,
  PostSwarmMessageResult,
  RespondSwarmProposalInput,
  RespondSwarmProposalResult,
  StartSwarmInput,
  StartSwarmResult,
  StopSwarmInput,
  StopSwarmMemberInput,
  SwarmAckResult,
  SwarmError,
  SwarmSnapshot,
} from "./swarm.ts";
import {
  SubscribeThreadPlanInput,
  ThreadPlan,
  ThreadPlanError,
  WriteThreadPlanInput,
  WriteThreadPlanResult,
} from "./threadPlan.ts";
import {
  DailyNoteError,
  GetDailyNoteInput,
  GetDailyNoteResult,
  ListDailyNotesInput,
  ListDailyNotesResult,
  SaveDailyNoteInput,
  SaveDailyNoteResult,
} from "./dailyNotes.ts";

export const TIANSHU_METHODS = {
  subscribeSubSessionProposals: "subscribeSubSessionProposals",
  respondSubSessionProposal: "subSessionProposal.respond",
  subscribeDynamicWorkflows: "subscribeDynamicWorkflows",
  respondWorkflowProposal: "dynamicWorkflow.respondProposal",
  startDynamicWorkflow: "dynamicWorkflow.start",
  stopDynamicWorkflow: "dynamicWorkflow.stop",
  saveDynamicWorkflow: "dynamicWorkflow.save",
  deleteDynamicWorkflow: "dynamicWorkflow.delete",
  subscribeSwarms: "subscribeSwarms",
  respondSwarmProposal: "swarm.respondProposal",
  startSwarm: "swarm.start",
  postSwarmMessage: "swarm.postMessage",
  stopSwarmMember: "swarm.stopMember",
  stopSwarm: "swarm.stop",
  subscribeOrchestrationLoops: "subscribeOrchestrationLoops",
  startOrchestrationLoop: "orchestrationLoop.start",
  confirmOrchestrationLoop: "orchestrationLoop.confirm",
  stopOrchestrationLoop: "orchestrationLoop.stop",
  steerOrchestrationLoop: "orchestrationLoop.steer",
  preflightOrchestrationLoop: "orchestrationLoop.preflight",
  subscribeCollabRooms: "subscribeCollabRooms",
  createCollabRoom: "collabRoom.create",
  postCollabRoomMessage: "collabRoom.post",
  updateCollabRoom: "collabRoom.update",
  stopCollabRoom: "collabRoom.stop",
  removeCollabRoom: "collabRoom.remove",
  subscribeVibeLearning: "subscribeVibeLearning",
  startVibeLearning: "vibeLearning.start",
  askVibeLearning: "vibeLearning.ask",
  stopVibeLearning: "vibeLearning.stop",
  toggleVibeLearningKept: "vibeLearning.toggleKept",
  removeVibeLearningSession: "vibeLearning.remove",
  saveVibeLearningConcept: "vibeLearning.saveConcept",
  updateVibeLearningConcept: "vibeLearning.updateConcept",
  removeVibeLearningConcept: "vibeLearning.removeConcept",
  upsertVibeLearningEdge: "vibeLearning.upsertEdge",
  removeVibeLearningEdge: "vibeLearning.removeEdge",
  synthesizeVibeLearningDomain: "vibeLearning.synthesizeDomain",
  extractVibeLearningHistory: "vibeLearning.extractHistory",
  syncVibeLearningMarkdown: "vibeLearning.syncMarkdown",
  getWikiMemoryOverview: "vibeLearning.wikiOverview",
  readWikiMemoryNote: "vibeLearning.wikiRead",
  commitWikiMemory: "vibeLearning.wikiCommit",
  subscribeThreadPlan: "subscribeThreadPlan",
  writeThreadPlan: "threadPlan.write",
  dailyNotesList: "dailyNotes.list",
  herdrSnapshot: "herdr.snapshot",
  herdrControl: "herdr.control",
  dailyNotesGet: "dailyNotes.get",
  dailyNotesSave: "dailyNotes.save",
} as const;

const WsSubscribeSubSessionProposalsRpc = Rpc.make(TIANSHU_METHODS.subscribeSubSessionProposals, {
  payload: Schema.Struct({}),
  success: SubSessionProposalList,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsRespondSubSessionProposalRpc = Rpc.make(TIANSHU_METHODS.respondSubSessionProposal, {
  payload: RespondSubSessionProposalInput,
  success: RespondSubSessionProposalResult,
  error: Schema.Union([SubSessionProposalError, EnvironmentAuthorizationError]),
});

const WsSubscribeDynamicWorkflowsRpc = Rpc.make(TIANSHU_METHODS.subscribeDynamicWorkflows, {
  payload: Schema.Struct({}),
  success: DynamicWorkflowSnapshot,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsRespondWorkflowProposalRpc = Rpc.make(TIANSHU_METHODS.respondWorkflowProposal, {
  payload: RespondWorkflowProposalInput,
  success: RespondWorkflowProposalResult,
  error: Schema.Union([DynamicWorkflowError, EnvironmentAuthorizationError]),
});

const WsStartDynamicWorkflowRpc = Rpc.make(TIANSHU_METHODS.startDynamicWorkflow, {
  payload: StartDynamicWorkflowInput,
  success: StartDynamicWorkflowResult,
  error: Schema.Union([DynamicWorkflowError, EnvironmentAuthorizationError]),
});

const WsStopDynamicWorkflowRpc = Rpc.make(TIANSHU_METHODS.stopDynamicWorkflow, {
  payload: StopDynamicWorkflowInput,
  success: DynamicWorkflowAckResult,
  error: Schema.Union([DynamicWorkflowError, EnvironmentAuthorizationError]),
});

const WsSaveDynamicWorkflowRpc = Rpc.make(TIANSHU_METHODS.saveDynamicWorkflow, {
  payload: SaveDynamicWorkflowInput,
  success: SavedDynamicWorkflow,
  error: Schema.Union([DynamicWorkflowError, EnvironmentAuthorizationError]),
});

const WsDeleteDynamicWorkflowRpc = Rpc.make(TIANSHU_METHODS.deleteDynamicWorkflow, {
  payload: DeleteDynamicWorkflowInput,
  success: DynamicWorkflowAckResult,
  error: Schema.Union([DynamicWorkflowError, EnvironmentAuthorizationError]),
});

const WsSubscribeSwarmsRpc = Rpc.make(TIANSHU_METHODS.subscribeSwarms, {
  payload: Schema.Struct({}),
  success: SwarmSnapshot,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsRespondSwarmProposalRpc = Rpc.make(TIANSHU_METHODS.respondSwarmProposal, {
  payload: RespondSwarmProposalInput,
  success: RespondSwarmProposalResult,
  error: Schema.Union([SwarmError, EnvironmentAuthorizationError]),
});

const WsStartSwarmRpc = Rpc.make(TIANSHU_METHODS.startSwarm, {
  payload: StartSwarmInput,
  success: StartSwarmResult,
  error: Schema.Union([SwarmError, EnvironmentAuthorizationError]),
});

const WsPostSwarmMessageRpc = Rpc.make(TIANSHU_METHODS.postSwarmMessage, {
  payload: PostSwarmMessageInput,
  success: PostSwarmMessageResult,
  error: Schema.Union([SwarmError, EnvironmentAuthorizationError]),
});

const WsStopSwarmMemberRpc = Rpc.make(TIANSHU_METHODS.stopSwarmMember, {
  payload: StopSwarmMemberInput,
  success: SwarmAckResult,
  error: Schema.Union([SwarmError, EnvironmentAuthorizationError]),
});

const WsStopSwarmRpc = Rpc.make(TIANSHU_METHODS.stopSwarm, {
  payload: StopSwarmInput,
  success: SwarmAckResult,
  error: Schema.Union([SwarmError, EnvironmentAuthorizationError]),
});

const WsSubscribeOrchestrationLoopsRpc = Rpc.make(TIANSHU_METHODS.subscribeOrchestrationLoops, {
  payload: Schema.Struct({}),
  success: OrchestrationLoopList,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsStartOrchestrationLoopRpc = Rpc.make(TIANSHU_METHODS.startOrchestrationLoop, {
  payload: StartOrchestrationLoopInput,
  success: StartOrchestrationLoopResult,
  error: Schema.Union([OrchestrationLoopError, EnvironmentAuthorizationError]),
});

const WsConfirmOrchestrationLoopRpc = Rpc.make(TIANSHU_METHODS.confirmOrchestrationLoop, {
  payload: OrchestrationLoopThreadInput,
  success: OrchestrationLoopAckResult,
  error: Schema.Union([OrchestrationLoopError, EnvironmentAuthorizationError]),
});

const WsStopOrchestrationLoopRpc = Rpc.make(TIANSHU_METHODS.stopOrchestrationLoop, {
  payload: OrchestrationLoopThreadInput,
  success: OrchestrationLoopAckResult,
  error: Schema.Union([OrchestrationLoopError, EnvironmentAuthorizationError]),
});

const WsSteerOrchestrationLoopRpc = Rpc.make(TIANSHU_METHODS.steerOrchestrationLoop, {
  payload: SteerOrchestrationLoopInput,
  success: OrchestrationLoopAckResult,
  error: Schema.Union([OrchestrationLoopError, EnvironmentAuthorizationError]),
});

const WsPreflightOrchestrationLoopRpc = Rpc.make(TIANSHU_METHODS.preflightOrchestrationLoop, {
  payload: OrchestrationLoopThreadInput,
  success: OrchestrationLoopPreflight,
  error: Schema.Union([OrchestrationLoopError, EnvironmentAuthorizationError]),
});

const WsSubscribeCollabRoomsRpc = Rpc.make(TIANSHU_METHODS.subscribeCollabRooms, {
  payload: Schema.Struct({}),
  success: CollabRoomList,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsCreateCollabRoomRpc = Rpc.make(TIANSHU_METHODS.createCollabRoom, {
  payload: CreateCollabRoomInput,
  success: CreateCollabRoomResult,
  error: Schema.Union([CollabRoomError, EnvironmentAuthorizationError]),
});

const WsPostCollabRoomMessageRpc = Rpc.make(TIANSHU_METHODS.postCollabRoomMessage, {
  payload: PostCollabRoomMessageInput,
  success: CollabRoomAckResult,
  error: Schema.Union([CollabRoomError, EnvironmentAuthorizationError]),
});

const WsUpdateCollabRoomRpc = Rpc.make(TIANSHU_METHODS.updateCollabRoom, {
  payload: UpdateCollabRoomInput,
  success: CollabRoomAckResult,
  error: Schema.Union([CollabRoomError, EnvironmentAuthorizationError]),
});

const WsStopCollabRoomRpc = Rpc.make(TIANSHU_METHODS.stopCollabRoom, {
  payload: CollabRoomIdInput,
  success: CollabRoomAckResult,
  error: Schema.Union([CollabRoomError, EnvironmentAuthorizationError]),
});

const WsRemoveCollabRoomRpc = Rpc.make(TIANSHU_METHODS.removeCollabRoom, {
  payload: CollabRoomIdInput,
  success: CollabRoomAckResult,
  error: Schema.Union([CollabRoomError, EnvironmentAuthorizationError]),
});

const WsSubscribeVibeLearningRpc = Rpc.make(TIANSHU_METHODS.subscribeVibeLearning, {
  payload: Schema.Struct({}),
  success: VibeLearningSnapshot,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsStartVibeLearningRpc = Rpc.make(TIANSHU_METHODS.startVibeLearning, {
  payload: StartVibeLearningInput,
  success: StartVibeLearningResult,
  error: Schema.Union([VibeLearningError, EnvironmentAuthorizationError]),
});

const WsAskVibeLearningRpc = Rpc.make(TIANSHU_METHODS.askVibeLearning, {
  payload: AskVibeLearningInput,
  success: AskVibeLearningResult,
  error: Schema.Union([VibeLearningError, EnvironmentAuthorizationError]),
});

const WsStopVibeLearningRpc = Rpc.make(TIANSHU_METHODS.stopVibeLearning, {
  payload: VibeLearningSessionIdInput,
  success: VibeLearningAckResult,
  error: Schema.Union([VibeLearningError, EnvironmentAuthorizationError]),
});

const WsToggleVibeLearningKeptRpc = Rpc.make(TIANSHU_METHODS.toggleVibeLearningKept, {
  payload: ToggleVibeLearningKeptInput,
  success: VibeLearningAckResult,
  error: Schema.Union([VibeLearningError, EnvironmentAuthorizationError]),
});

const WsRemoveVibeLearningSessionRpc = Rpc.make(TIANSHU_METHODS.removeVibeLearningSession, {
  payload: VibeLearningSessionIdInput,
  success: VibeLearningAckResult,
  error: Schema.Union([VibeLearningError, EnvironmentAuthorizationError]),
});

const WsSaveVibeLearningConceptRpc = Rpc.make(TIANSHU_METHODS.saveVibeLearningConcept, {
  payload: SaveVibeLearningConceptInput,
  success: SaveVibeLearningConceptResult,
  error: Schema.Union([VibeLearningError, EnvironmentAuthorizationError]),
});

const WsUpdateVibeLearningConceptRpc = Rpc.make(TIANSHU_METHODS.updateVibeLearningConcept, {
  payload: UpdateVibeLearningConceptInput,
  success: VibeLearningAckResult,
  error: Schema.Union([VibeLearningError, EnvironmentAuthorizationError]),
});

const WsRemoveVibeLearningConceptRpc = Rpc.make(TIANSHU_METHODS.removeVibeLearningConcept, {
  payload: RemoveVibeLearningConceptInput,
  success: VibeLearningAckResult,
  error: Schema.Union([VibeLearningError, EnvironmentAuthorizationError]),
});

const WsUpsertVibeLearningEdgeRpc = Rpc.make(TIANSHU_METHODS.upsertVibeLearningEdge, {
  payload: UpsertVibeLearningEdgeInput,
  success: UpsertVibeLearningEdgeResult,
  error: Schema.Union([VibeLearningError, EnvironmentAuthorizationError]),
});

const WsRemoveVibeLearningEdgeRpc = Rpc.make(TIANSHU_METHODS.removeVibeLearningEdge, {
  payload: RemoveVibeLearningEdgeInput,
  success: VibeLearningAckResult,
  error: Schema.Union([VibeLearningError, EnvironmentAuthorizationError]),
});

const WsSynthesizeVibeLearningDomainRpc = Rpc.make(TIANSHU_METHODS.synthesizeVibeLearningDomain, {
  payload: SynthesizeVibeLearningDomainInput,
  success: SynthesizeVibeLearningDomainResult,
  error: Schema.Union([VibeLearningError, EnvironmentAuthorizationError]),
});

const WsExtractVibeLearningHistoryRpc = Rpc.make(TIANSHU_METHODS.extractVibeLearningHistory, {
  payload: ExtractVibeLearningHistoryInput,
  success: ExtractVibeLearningHistoryResult,
  error: Schema.Union([VibeLearningError, EnvironmentAuthorizationError]),
});

const WsSyncVibeLearningMarkdownRpc = Rpc.make(TIANSHU_METHODS.syncVibeLearningMarkdown, {
  payload: SyncVibeLearningMarkdownInput,
  success: SyncVibeLearningMarkdownResult,
  error: Schema.Union([VibeLearningError, EnvironmentAuthorizationError]),
});

const WsGetWikiMemoryOverviewRpc = Rpc.make(TIANSHU_METHODS.getWikiMemoryOverview, {
  payload: GetWikiMemoryOverviewInput,
  success: WikiMemoryOverviewResult,
  error: Schema.Union([VibeLearningError, EnvironmentAuthorizationError]),
});

const WsReadWikiMemoryNoteRpc = Rpc.make(TIANSHU_METHODS.readWikiMemoryNote, {
  payload: ReadWikiMemoryNoteInput,
  success: ReadWikiMemoryNoteResult,
  error: Schema.Union([VibeLearningError, EnvironmentAuthorizationError]),
});

const WsCommitWikiMemoryRpc = Rpc.make(TIANSHU_METHODS.commitWikiMemory, {
  payload: CommitWikiMemoryInput,
  success: CommitWikiMemoryResult,
  error: Schema.Union([VibeLearningError, EnvironmentAuthorizationError]),
});

const WsSubscribeThreadPlanRpc = Rpc.make(TIANSHU_METHODS.subscribeThreadPlan, {
  payload: SubscribeThreadPlanInput,
  success: ThreadPlan,
  error: Schema.Union([ThreadPlanError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsWriteThreadPlanRpc = Rpc.make(TIANSHU_METHODS.writeThreadPlan, {
  payload: WriteThreadPlanInput,
  success: WriteThreadPlanResult,
  error: Schema.Union([ThreadPlanError, EnvironmentAuthorizationError]),
});

const WsDailyNotesListRpc = Rpc.make(TIANSHU_METHODS.dailyNotesList, {
  payload: ListDailyNotesInput,
  success: ListDailyNotesResult,
  error: Schema.Union([DailyNoteError, EnvironmentAuthorizationError]),
});

const WsDailyNotesGetRpc = Rpc.make(TIANSHU_METHODS.dailyNotesGet, {
  payload: GetDailyNoteInput,
  success: GetDailyNoteResult,
  error: Schema.Union([DailyNoteError, EnvironmentAuthorizationError]),
});

const WsDailyNotesSaveRpc = Rpc.make(TIANSHU_METHODS.dailyNotesSave, {
  payload: SaveDailyNoteInput,
  success: SaveDailyNoteResult,
  error: Schema.Union([DailyNoteError, EnvironmentAuthorizationError]),
});

const WsHerdrSnapshotRpc = Rpc.make(TIANSHU_METHODS.herdrSnapshot, {
  payload: HerdrSnapshotInput,
  success: HerdrSnapshot,
  error: Schema.Union([HerdrError, EnvironmentAuthorizationError]),
});

const WsHerdrControlRpc = Rpc.make(TIANSHU_METHODS.herdrControl, {
  payload: HerdrControlInput,
  success: HerdrTarget,
  error: Schema.Union([HerdrError, EnvironmentAuthorizationError]),
});

export const tianshuRpcs = [
  WsHerdrControlRpc,
  WsHerdrSnapshotRpc,
  WsSubscribeSubSessionProposalsRpc,
  WsRespondSubSessionProposalRpc,
  WsSubscribeDynamicWorkflowsRpc,
  WsRespondWorkflowProposalRpc,
  WsStartDynamicWorkflowRpc,
  WsStopDynamicWorkflowRpc,
  WsSaveDynamicWorkflowRpc,
  WsDeleteDynamicWorkflowRpc,
  WsSubscribeSwarmsRpc,
  WsRespondSwarmProposalRpc,
  WsStartSwarmRpc,
  WsPostSwarmMessageRpc,
  WsStopSwarmMemberRpc,
  WsStopSwarmRpc,
  WsSubscribeOrchestrationLoopsRpc,
  WsStartOrchestrationLoopRpc,
  WsConfirmOrchestrationLoopRpc,
  WsStopOrchestrationLoopRpc,
  WsSteerOrchestrationLoopRpc,
  WsPreflightOrchestrationLoopRpc,
  WsSubscribeCollabRoomsRpc,
  WsCreateCollabRoomRpc,
  WsPostCollabRoomMessageRpc,
  WsUpdateCollabRoomRpc,
  WsStopCollabRoomRpc,
  WsRemoveCollabRoomRpc,
  WsSubscribeVibeLearningRpc,
  WsStartVibeLearningRpc,
  WsAskVibeLearningRpc,
  WsStopVibeLearningRpc,
  WsToggleVibeLearningKeptRpc,
  WsRemoveVibeLearningSessionRpc,
  WsSaveVibeLearningConceptRpc,
  WsUpdateVibeLearningConceptRpc,
  WsRemoveVibeLearningConceptRpc,
  WsUpsertVibeLearningEdgeRpc,
  WsRemoveVibeLearningEdgeRpc,
  WsSynthesizeVibeLearningDomainRpc,
  WsExtractVibeLearningHistoryRpc,
  WsSyncVibeLearningMarkdownRpc,
  WsGetWikiMemoryOverviewRpc,
  WsReadWikiMemoryNoteRpc,
  WsCommitWikiMemoryRpc,
  WsSubscribeThreadPlanRpc,
  WsWriteThreadPlanRpc,
  WsDailyNotesListRpc,
  WsDailyNotesGetRpc,
  WsDailyNotesSaveRpc,
] as const;
