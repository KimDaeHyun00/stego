import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  CheckpointId,
  CommandId,
  EventId,
  MessageId,
  PLAYBOOK_FOLLOW_UP_SUMMARY,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  TurnItemId,
} from "@stego-dev/contracts";
import type * as ProviderAdapter from "@stego-dev/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import * as ServerSettings from "../serverSettings.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as PlaybookFollowUpService from "./PlaybookFollowUpService.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";
import { watchDomainEvent } from "./testkit/watchDomainEvent.ts";

const instanceId = ProviderInstanceId.make("codex");
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed"),
} as ProviderAdapter.ProviderAdapterV2["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = Layer.mergeAll(
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest), Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "playbook-follow-up" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  ),
  ProviderRegistryMock.layer(),
  ServerSettings.layerTest(),
);

const startThread = Effect.fn("startThread")(function* (threadId: ThreadId) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make(`create:${threadId}`),
    threadId,
    projectId: ProjectId.make("project:playbook"),
    title: "Parser",
    modelSelection: { instanceId, model: "gpt-5" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  yield* orchestrator.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make(`send:${threadId}`),
    threadId,
    messageId: MessageId.make(`message:${threadId}`),
    text: "Rewrite the parser",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "user",
    creationSource: "web",
  });
  return (yield* orchestrator.getThreadRecords(threadId, ["runs"])).runs[0]!;
});

type RecordedItem =
  | { readonly type: "file_change"; readonly fileName: string; readonly additions: number }
  | { readonly type: "command_execution"; readonly input: string; readonly status?: "running" }
  | { readonly type: "run_interrupt_request"; readonly message: string }
  | {
      readonly type: "secret_request";
      readonly status: "waiting";
      readonly label: string;
      readonly reason: string;
      readonly secretStatus: "pending";
    };

/** The run's record: what it did, in order, and that it ended with its snapshot. */
const finish = Effect.fn("finish")(function* (
  run: Effect.Success<ReturnType<typeof startThread>>,
  items: ReadonlyArray<RecordedItem>,
) {
  const sink = yield* EventSink.EventSinkV2;
  const at = yield* DateTime.now;
  yield* sink.write({
    events: [
      ...items.map((item, index) => ({
        id: EventId.make(`${run.id}:item-${index}`),
        type: "turn-item.updated" as const,
        threadId: run.threadId,
        occurredAt: at,
        payload: {
          status: "completed" as const,
          ...item,
          id: TurnItemId.make(`${run.id}:item-${index}`),
          threadId: run.threadId,
          runId: run.id,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: index,
          title: null,
          startedAt: at,
          completedAt: at,
          updatedAt: at,
        },
      })),
      {
        id: EventId.make(`${run.id}:completed`),
        type: "run.updated",
        threadId: run.threadId,
        occurredAt: at,
        payload: {
          ...run,
          status: "completed",
          startedAt: at,
          completedAt: at,
          checkpointId: CheckpointId.make(`checkpoint:${run.id}`),
        },
      },
    ],
  });
});

const followUp = (run: Effect.Success<ReturnType<typeof startThread>>, name: string) => ({
  type: "message.dispatch" as const,
  commandId: CommandId.make(`server:follow-up:${run.threadId}:${name}`),
  threadId: run.threadId,
  messageId: MessageId.make(`playbook-follow-up:${name}`),
  text: "Still missing",
  attachments: [],
  createdBy: "agent" as const,
  creationSource: "server" as const,
  playbookFollowUpOf: run.id,
  dispatchMode: { type: "queue_after_active" as const },
});

it.layer(layerTest)("PlaybookFollowUpService", (it) => {
  it.effect("sends the agent back when nothing ran after its last edit", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("thread:unchecked");
      yield* (yield* PlaybookFollowUpService.make).start();
      const run = yield* startThread(threadId);
      const messageId = `playbook-follow-up:${run.id}`;
      const sent = yield* watchDomainEvent(
        (event) => event.type === "message.updated" && event.payload.id === messageId,
      );
      yield* finish(run, [
        { type: "file_change", fileName: "src/parser.ts", additions: 80 },
        { type: "command_execution", input: "npm test" },
        { type: "file_change", fileName: "src/lexer.ts", additions: 10 },
      ]);
      yield* Fiber.join(sent).pipe(Effect.raceFirst(Effect.forever(TestClock.adjust("1 second"))));

      const { runs, messages } = yield* orchestrator.getThreadRecords(threadId, [
        "runs",
        "messages",
      ]);
      const message = messages.find(({ id }) => id === messageId);
      assert.include(message?.text, "Nothing checked the code after your last edit");
      assert.deepInclude(message?.notification, {
        source: { kind: "system" },
        summary: PLAYBOOK_FOLLOW_UP_SUMMARY,
      });
      assert.deepEqual(
        runs.map(({ userMessageId }) => userMessageId),
        [run.userMessageId, MessageId.make(messageId)],
      );
    }).pipe(Effect.scoped),
  );

  it.effect("reads only what ran after an edit", () =>
    Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const run = yield* startThread(ThreadId.make("thread:items-after"));
      yield* finish(run, [
        { type: "command_execution", input: "git status" },
        { type: "file_change", fileName: "src/parser.ts", additions: 80 },
        { type: "command_execution", input: "npm test" },
      ]);
      const itemsOf = (filter: ProjectionStore.ProjectionRecordFilter) =>
        projections
          .getThreadRecords(run.threadId, ["turnItems"], { turnItemRunIds: [run.id], ...filter })
          .pipe(Effect.map(({ turnItems }) => turnItems));
      const [edit] = yield* itemsOf({ turnItemTypes: ["file_change"] });
      const after = yield* itemsOf({
        turnItemTypes: ["command_execution"],
        turnItemsAfterOrdinal: edit!.ordinal,
      });
      assert.deepEqual(
        after.map((item) => item.type === "command_execution" && item.input),
        ["npm test"],
      );
    }),
  );

  it.effect("drops a follow-up that comes too late", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const messageIds = (threadId: ThreadId) =>
        orchestrator
          .getThreadRecords(threadId, ["runs"])
          .pipe(Effect.map(({ runs }) => runs.map(({ userMessageId }) => String(userMessageId))));

      const run = yield* startThread(ThreadId.make("thread:busy"));
      yield* orchestrator.dispatch(followUp(run, "while-running"));
      assert.deepEqual(yield* messageIds(run.threadId), [run.userMessageId]);
      yield* finish(run, []);
      yield* orchestrator.dispatch(followUp(run, "while-idle"));
      assert.deepEqual(yield* messageIds(run.threadId), [
        run.userMessageId,
        "playbook-follow-up:while-idle",
      ]);

      const settled = yield* startThread(ThreadId.make("thread:settled"));
      yield* finish(settled, []);
      yield* orchestrator.dispatch({
        type: "thread.settle",
        commandId: CommandId.make("settle"),
        threadId: settled.threadId,
      });
      yield* orchestrator.dispatch(followUp(settled, "after-settling"));
      assert.deepEqual(yield* messageIds(settled.threadId), [settled.userMessageId]);

      const holds: Record<string, RecordedItem> = {
        card: {
          type: "secret_request",
          status: "waiting",
          label: "Token",
          reason: "For the test",
          secretStatus: "pending",
        },
        command: { type: "command_execution", status: "running", input: "npm run watch" },
        stop: { type: "run_interrupt_request", message: "Stop" },
      };
      for (const [name, item] of Object.entries(holds)) {
        const held = yield* startThread(ThreadId.make(`thread:${name}`));
        yield* finish(held, [item]);
        yield* orchestrator.dispatch(followUp(held, name));
        assert.deepEqual(yield* messageIds(held.threadId), [held.userMessageId], name);
      }
    }),
  );
});
