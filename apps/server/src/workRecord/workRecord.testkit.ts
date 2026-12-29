// Seeds conversations as the server writes them, so tests read the work record from real rows.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  BotId,
  EventId,
  LIVE_SWARM_LEAD,
  LIVE_SWARM_OWNER,
  LiveSwarmId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  TextGenerationError,
  ThreadId,
  TurnItemId,
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
} from "@stego-dev/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as ProjectionMaintenance from "../orchestration-v2/ProjectionMaintenance.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as LiveSwarmStore from "../swarm/LiveSwarmStore.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as WorkNotes from "./WorkNotes.ts";

const providerInstanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId: providerInstanceId, model: "gpt-5.4" };
export const projectId = ProjectId.make("project:work-record");

const layerStores = Layer.mergeAll(EventStore.layer, ProjectionStore.layer).pipe(
  Layer.provide(NodeCrypto.layer),
);
export const layer = Layer.mergeAll(
  EventSink.layer,
  LiveSwarmStore.layer,
  ProjectionMaintenance.layer,
).pipe(
  Layer.provideMerge(layerStores),
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provideMerge(NodeCrypto.layer),
);

/** Notes written by a text generation model that answers like this. Undefined is one that is down. */
export const layerNotes = (answer: (prompt: string) => unknown = () => undefined) =>
  WorkNotes.layer.pipe(
    Layer.provide([
      ServerSettings.layerTest(),
      Layer.mock(TextGeneration.TextGeneration)({
        generateWorkNotes: ({ outputSchema, prompt }) =>
          Effect.suspend(() => {
            const written = answer(prompt);
            return written === undefined
              ? Effect.fail(
                  new TextGenerationError({ operation: "generateWorkNotes", detail: "Down." }),
                )
              : Effect.orDie(Schema.decodeEffect(outputSchema)(written));
          }),
      }),
    ]),
    Layer.provide(NodeServices.layer),
  );

const at = (minute: number) =>
  DateTime.add(DateTime.makeUnsafe("2026-12-20T09:00:00.000Z"), { minutes: minute });

export const makeConversations = Effect.gen(function* () {
  const sink = yield* EventSink.EventSinkV2;
  const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
  const swarms = yield* LiveSwarmStore.LiveSwarmStore;
  const sql = yield* SqlClient.SqlClient;
  let written = 0;
  const event = (now: DateTime.Utc, body: Record<string, unknown>) =>
    ({
      id: EventId.make(`event:${++written}`),
      occurredAt: now,
      ...body,
    }) as unknown as OrchestrationV2DomainEvent;

  const session = (id: string, change: Partial<OrchestrationV2AppThread> = {}) => {
    const threadId = ThreadId.make(id);
    const payload: OrchestrationV2AppThread = {
      createdBy: "user",
      creationSource: "web",
      id: threadId,
      projectId,
      title: `Session ${id}`,
      providerInstanceId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
      forkedFrom: null,
      createdAt: at(0),
      updatedAt: at(0),
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
      ...change,
    };
    return sink
      .write({ events: [event(at(0), { type: "thread.created", threadId, payload })] })
      .pipe(Effect.as(threadId));
  };

  const deleteSession = (threadId: ThreadId) =>
    sql`
      UPDATE orchestration_v2_projection_threads
      SET deleted_at = ${DateTime.formatIso(at(600))}
      WHERE thread_id = ${threadId}
    `.pipe(Effect.andThen(maintenance.purgeDeletedThread(threadId)));

  /** A turn, in minutes since nine o'clock: what was asked, how it stands, and what it said. */
  const turn = (input: {
    readonly threadId: ThreadId;
    readonly id: string;
    readonly ordinal: number;
    readonly minute: number;
    readonly text: string;
    readonly status: OrchestrationV2Run["status"];
    readonly answer?: string;
    readonly failure?: string;
    readonly message?: Partial<OrchestrationV2ConversationMessage>;
    readonly run?: Partial<OrchestrationV2Run>;
  }) => {
    const { threadId } = input;
    const runId = RunId.make(`run:${input.id}`);
    const rootNodeId = NodeId.make(`node:${input.id}`);
    const begun = at(input.minute);
    const ended = at(input.minute + 1);
    const over = !["queued", "preparing", "starting", "running", "waiting"].includes(input.status);
    const message: OrchestrationV2ConversationMessage = {
      id: MessageId.make(`message:${input.id}`),
      threadId,
      runId,
      nodeId: rootNodeId,
      createdBy: "user",
      creationSource: "web",
      role: "user",
      text: input.text,
      streaming: false,
      attachments: [],
      createdAt: begun,
      updatedAt: begun,
      ...input.message,
    };
    const run: OrchestrationV2Run = {
      id: runId,
      threadId,
      ordinal: input.ordinal,
      providerInstanceId,
      modelSelection,
      providerThreadId: null,
      userMessageId: message.id,
      rootNodeId,
      activeAttemptId: null,
      status: input.status,
      requestedAt: begun,
      startedAt: input.status === "queued" ? null : begun,
      completedAt: over ? ended : null,
      checkpointId: null,
      contextHandoffId: null,
      ...input.run,
    };
    const ofRun = { threadId, runId, nodeId: rootNodeId };
    return sink.write({
      events: [
        event(begun, { ...ofRun, type: "message.updated", payload: message }),
        event(begun, { ...ofRun, type: "run.updated", payload: run }),
        ...(input.answer === undefined
          ? []
          : [
              event(ended, {
                ...ofRun,
                type: "message.updated",
                payload: {
                  ...message,
                  id: MessageId.make(`message:${input.id}:answer`),
                  createdBy: "agent",
                  creationSource: "provider",
                  role: "assistant",
                  text: input.answer,
                  context: undefined,
                  createdAt: ended,
                  updatedAt: ended,
                },
              }),
            ]),
        ...(input.failure === undefined
          ? []
          : [
              event(ended, {
                ...ofRun,
                type: "turn-item.updated",
                driver: ProviderDriverKind.make("codex"),
                payload: {
                  id: TurnItemId.make(`item:${input.id}:error`),
                  ...ofRun,
                  providerThreadId: null,
                  providerTurnId: null,
                  nativeItemRef: null,
                  parentItemId: null,
                  ordinal: 1,
                  status: "failed",
                  title: null,
                  startedAt: begun,
                  completedAt: ended,
                  updatedAt: ended,
                  type: "error",
                  failure: {
                    class: "provider_error",
                    message: input.failure,
                    code: null,
                    retryable: null,
                  },
                },
              }),
            ]),
      ],
    });
  };

  const bot = (id: string, name: string) =>
    sql`INSERT INTO bots ${sql.insert({
      bot_id: id,
      name,
      purpose: "Gets things done",
      avatar_seed: name,
      avatar_hue: 20,
      project_id: projectId,
      created_at: DateTime.formatIso(at(0)),
      updated_at: DateTime.formatIso(at(0)),
    })}`;

  let ordinals = 0;
  const task = (input: {
    readonly id: string;
    readonly botId: string;
    readonly minute: number;
    readonly prompt: string;
    readonly status: string;
    readonly row?: Record<string, string | number | null>;
  }) =>
    sql`INSERT INTO bot_tasks ${sql.insert({
      task_id: input.id,
      bot_id: input.botId,
      ordinal: ++ordinals,
      prompt: input.prompt,
      status: input.status,
      created_at: DateTime.formatIso(at(input.minute)),
      completed_at: input.status === "done" ? DateTime.formatIso(at(input.minute + 1)) : null,
      ...input.row,
    })}`;

  /** A swarm and its board, which opens with the goal. It is over once it has a report. */
  const swarm = (input: {
    readonly id: string;
    readonly botId: string;
    readonly minute: number;
    readonly goal: string;
    readonly byBot?: boolean;
    readonly posts?: ReadonlyArray<{ readonly from: string; readonly body: string }>;
    readonly report?: string;
  }) => {
    const id = LiveSwarmId.make(input.id);
    const begun = DateTime.formatIso(at(input.minute));
    const over = input.report !== undefined;
    return swarms
      .create(
        {
          id,
          botId: BotId.make(input.botId),
          projectId,
          goal: input.goal,
          byBot: input.byBot === true,
          title: input.goal,
          summary: null,
          status: over ? "done" : "running",
          stalled: false,
          report: input.report ?? null,
          outcome: over ? "achieved" : null,
          maxWorking: 4,
          memberCount: 0,
          workingCount: 0,
          needsOwnerCount: 0,
          taskCount: 0,
          doneTaskCount: 0,
          postCount: 0,
          lastPost: null,
          question: null,
          faces: [],
          createdAt: begun,
          updatedAt: begun,
          endedAt: over ? DateTime.formatIso(at(input.minute + 1)) : null,
          approvePlan: false,
          nudges: 0,
          progress: { steps: 0, seq: 0, warned: false },
          ended: null,
        },
        (draft) => {
          const to = [LIVE_SWARM_LEAD];
          draft.post({ from: LIVE_SWARM_OWNER, to, kind: "goal", body: input.goal });
          for (const post of input.posts ?? []) draft.post({ ...post, to, kind: "message" });
        },
      )
      .pipe(Effect.as(id));
  };

  return { session, deleteSession, turn, bot, task, swarm };
});
