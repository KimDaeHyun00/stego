import { assert, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  BotId,
  BotTaskId,
  DEFAULT_SERVER_SETTINGS,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderPoolId,
  RunId,
  ThreadId,
  TurnItemId,
  type ModelSelection,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  type ServerProvider,
} from "@stego-dev/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as BotTaskInputs from "../bots/BotTaskInputs.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as PooldClient from "../pool/PooldClient.ts";
import * as PoolService from "../pool/PoolService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as UsageLimitRecoveryWorker from "./UsageLimitRecoveryWorker.ts";

const START_MS = Date.parse("2026-12-24T17:00:00.000Z");
const MINUTE_MS = 60_000;
const driver = ProviderDriverKind.make("antigravity");
const poolId = ProviderPoolId.make("pool");
const threadId = ThreadId.make("thread:refused");

const layerStore = ProjectionStore.layer.pipe(
  Layer.provide(NodeCrypto.layerDigest),
  Layer.provideMerge(SqlitePersistence.layerMemory),
);

/** Its report says there is room, whatever the provider answers. */
const accountWithRoom = (id: string): ServerProvider => ({
  instanceId: ProviderInstanceId.make(id),
  driver,
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated", email: `${id}@example.com` },
  checkedAt: "2026-12-24T16:59:00.000Z",
  models: [
    { slug: "gemini-4", name: "Gemini", isCustom: false, isDefault: true, capabilities: null },
  ],
  slashCommands: [],
  skills: [],
  usageLimits: {
    checkedAt: "2026-12-24T16:59:00.000Z",
    windows: [{ id: "gemini-5h", kind: "session", label: "5h", usedPercent: 0 }],
  },
});

/** The accounts asked, in order, while every one of them refuses at once for `hours`. */
const askedWhileRefused = Effect.fnUntraced(function* (input: {
  readonly accounts: ReadonlyArray<string>;
  readonly pooled: boolean;
  readonly resetAfterMs: number | null;
  readonly hours: number;
  /** A bot's task, whose dispatcher follows the work from one turn to the next. */
  readonly forTask?: boolean;
}) {
  yield* TestClock.setTime(START_MS);
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const asked: Array<string> = [];
  const restingUntil = new Map<string, number>();
  let events = 0;
  const apply = (event: Record<string, unknown>) =>
    store.apply({
      id: EventId.make(`event:${++events}`),
      threadId,
      driver,
      ...event,
    } as OrchestrationV2DomainEvent);
  const createdAt = yield* DateTime.now;
  const first: ModelSelection = {
    instanceId: ProviderInstanceId.make(input.accounts[0]!),
    model: "gemini-4",
    ...(input.pooled ? { poolId } : {}),
  };
  let thread = {
    createdBy: "user",
    creationSource: "web",
    id: threadId,
    projectId: ProjectId.make("project:refused"),
    title: "Refused",
    providerInstanceId: first.instanceId,
    modelSelection: first,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
    forkedFrom: null,
    createdAt,
    updatedAt: createdAt,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
    ...(input.forTask === true ? { botId: BotId.make("bot:refused") } : {}),
  } as OrchestrationV2AppThread;
  yield* apply({ type: "thread.created", occurredAt: createdAt, payload: thread });

  const refuse = Effect.fnUntraced(function* (
    selection: ModelSelection,
    messageId: string,
    continues: Pick<
      OrchestrationV2Run,
      "usageLimitContinuationOfRunId" | "manualContinuationOfRunId"
    > = {},
  ) {
    asked.push(selection.instanceId);
    const startedAt = yield* DateTime.now;
    const completedAt = DateTime.add(startedAt, { seconds: 2 });
    const runId = RunId.make(`run:${asked.length}`);
    const nodeId = NodeId.make(`node:${asked.length}`);
    thread = {
      ...thread,
      providerInstanceId: selection.instanceId,
      modelSelection: selection,
      updatedAt: completedAt,
    };
    yield* apply({ type: "thread.metadata-updated", occurredAt: startedAt, payload: thread });
    yield* apply({
      type: "run.created",
      occurredAt: startedAt,
      runId,
      nodeId,
      providerInstanceId: selection.instanceId,
      payload: {
        id: runId,
        threadId,
        ordinal: asked.length,
        providerInstanceId: selection.instanceId,
        modelSelection: selection,
        providerThreadId: null,
        userMessageId: MessageId.make(messageId),
        rootNodeId: nodeId,
        activeAttemptId: null,
        status: "failed",
        requestedAt: startedAt,
        startedAt,
        completedAt,
        checkpointId: null,
        contextHandoffId: null,
        ...continues,
      },
    });
    yield* apply({
      type: "turn-item.updated",
      occurredAt: completedAt,
      runId,
      nodeId,
      payload: {
        id: TurnItemId.make(`error:${asked.length}`),
        threadId,
        runId,
        nodeId,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "failed",
        title: "Usage limit reached",
        startedAt,
        completedAt,
        updatedAt: completedAt,
        type: "error",
        failure: {
          class: "usage_limit",
          message: "Resource has been exhausted.",
          code: "RESOURCE_EXHAUSTED",
          retryable: true,
          resetAt:
            input.resetAfterMs === null
              ? null
              : DateTime.formatIso(DateTime.add(completedAt, { milliseconds: input.resetAfterMs })),
        },
      },
    });
  });

  const rest = (id: string, untilMs: number | undefined) =>
    Effect.map(DateTime.now, (now) => {
      restingUntil.set(id, untilMs ?? DateTime.toEpochMillis(now) + MINUTE_MS);
    });
  const layer = UsageLimitRecoveryWorker.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Scheduler.layer,
        Layer.succeed(ProjectionStore.ProjectionStoreV2, store),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
          getMetadata: (instanceId) =>
            Effect.succeed({
              driver,
              continuationKey: instanceId,
              enabled: true,
              capabilities: {} as never,
            }),
        }),
        // As the daemon does, an account rests for a minute or until its reset.
        Layer.mock(PoolService.PoolService)({
          resolveInstance: () =>
            Effect.flatMap(DateTime.now, (now) => {
              const open = input.accounts.find(
                (id) => (restingUntil.get(id) ?? 0) <= DateTime.toEpochMillis(now),
              );
              return open === undefined
                ? Effect.fail(
                    new PooldClient.PoolExhausted({
                      poolId,
                      threadId,
                      nextAvailableAtMs: Math.min(...restingUntil.values()),
                    }),
                  )
                : Effect.succeed({
                    instanceId: ProviderInstanceId.make(open),
                    reason: "policy" as const,
                  });
            }),
          reportRpmLimit: ({ instanceId, untilMs }) => rest(instanceId, untilMs),
          reportUsageLimit: ({ instanceId, resetAtMs }) => rest(instanceId, resetAtMs),
          restingWithRoom: Effect.map(DateTime.now, (now) =>
            input.accounts
              .filter((id) => (restingUntil.get(id) ?? 0) > DateTime.toEpochMillis(now))
              .map((id) => ProviderInstanceId.make(id)),
          ),
        }),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed(input.accounts.map(accountWithRoom)),
        }),
        Layer.mock(BotTaskInputs.BotTaskInputStore)({
          forRun: () => Effect.undefined,
          put: () => Effect.void,
        }),
        Layer.mock(ThreadManagement.ThreadManagementService)({
          dispatch: (command) =>
            command.type === "message.dispatch"
              ? refuse(command.modelSelection ?? thread.modelSelection, command.messageId, {
                  usageLimitContinuationOfRunId: command.usageLimitContinuationOfRunId,
                  manualContinuationOfRunId: command.manualContinuationOfRunId,
                }).pipe(Effect.orDie, Effect.as({ sequence: 1, storedEvents: [] }))
              : Effect.die(command.type),
        }),
        Layer.mock(Orchestrator.OrchestratorV2)({
          streamDomainEvents: Stream.never,
          getThreadEventSequence: () => Effect.succeed(0),
          streamStoredEventsFrom: () => Stream.never,
          autoArmLimitRecovery: ({ commandId, limitRecovery }) =>
            Effect.gen(function* () {
              thread = {
                ...thread,
                limitRecovery: {
                  ...limitRecovery,
                  autoResume: limitRecovery.autoResume ?? false,
                  snooze: false,
                  requestId: commandId,
                },
              };
              yield* apply({
                type: "thread.metadata-updated",
                occurredAt: yield* DateTime.now,
                payload: thread,
              });
            }).pipe(Effect.orDie),
        }),
        Layer.mock(ServerSettings.ServerSettingsService)({
          getSettings: Effect.succeed({
            ...DEFAULT_SERVER_SETTINGS,
            providerInstances: Object.fromEntries(
              input.accounts.map((id) => [id, { driver, enabled: true }]),
            ),
            providerPools: { [poolId]: { enabled: true, autoFailover: true, driver } },
          } as never),
          streamChanges: Stream.never,
        }),
      ),
    ),
  );
  yield* refuse(first, "message:first");
  yield* Effect.gen(function* () {
    const recovery = yield* UsageLimitRecoveryWorker.UsageLimitRecovery;
    const follow = Effect.gen(function* () {
      const taskId = BotTaskId.make("task:refused");
      let runId: RunId | undefined = RunId.make("run:1");
      while (runId !== undefined) runId = yield* recovery.continuation({ threadId, runId, taskId });
    });
    if (input.forTask === true) yield* follow.pipe(Effect.orDie, Effect.forkChild);
    for (let minute = 0; minute < input.hours * 60; minute++) yield* TestClock.adjust("1 minute");
  }).pipe(Effect.provide(layer));
  return asked;
});

const accounts = ["antigravity", "antigravity_2", "antigravity_3"];

// A pool of five once asked its accounts 2,981 times in twelve hours.
it.effect("asks each account of a pool once when none says how long it refuses", () =>
  Effect.gen(function* () {
    const asked = yield* askedWhileRefused({
      accounts,
      pooled: true,
      resetAfterMs: null,
      hours: 3,
    });
    assert.deepEqual(asked, accounts);
  }).pipe(Effect.provide(layerStore)),
);

it.effect.each([true, false])(
  "gives up on accounts that always say 'again in a minute' (pooled: %s)",
  (pooled) =>
    Effect.gen(function* () {
      const asked = yield* askedWhileRefused({
        accounts,
        pooled,
        resetAfterMs: MINUTE_MS,
        hours: 3,
      });
      assert.sameMembers([...new Set(asked)], accounts);
      assert.lengthOf(asked, 20);
    }).pipe(Effect.provide(layerStore)),
);

it.effect("asks for a bot's task again each hour, every account once", () =>
  Effect.gen(function* () {
    const asked = yield* askedWhileRefused({
      accounts,
      pooled: true,
      resetAfterMs: null,
      hours: 3.5,
      forTask: true,
    });
    assert.lengthOf(asked, 4 * accounts.length);
    for (let round = 0; round < asked.length; round += accounts.length)
      assert.sameMembers(asked.slice(round, round + accounts.length), accounts);
  }).pipe(Effect.provide(layerStore)),
);

it.effect("keeps coming back for an allowance that resets every five hours", () =>
  Effect.gen(function* () {
    const asked = yield* askedWhileRefused({
      accounts: accounts.slice(0, 1),
      pooled: false,
      resetAfterMs: 5 * 60 * MINUTE_MS,
      hours: 26,
    });
    assert.lengthOf(asked, 6);
  }).pipe(Effect.provide(layerStore)),
);
