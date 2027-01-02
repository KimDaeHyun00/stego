import { assert, describe, it } from "@effect/vitest";
import {
  ANTIGRAVITY_DEFAULT_MODEL,
  BotTaskId,
  DEFAULT_MODEL_BY_PROVIDER,
  DEFAULT_SERVER_SETTINGS,
  MessageId,
  ProviderDriverKind,
  ProviderFailoverChainId,
  ProviderInstanceId,
  ProviderPoolId,
  RunId,
  ThreadId,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2DomainEvent,
  type ServerProvider,
  type ServerSettings as ServerSettingsValue,
} from "@stego-dev/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as BotTaskInputs from "../bots/BotTaskInputs.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as PoolService from "../pool/PoolService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as UsageLimitRecoveryWorker from "./UsageLimitRecoveryWorker.ts";
import { limitRecoveryCommand } from "./UsageLimitRecoveryWorker.ts";
import { decidePoolFailover, failoverChainCandidateIndexes } from "./PoolFailoverDecision.ts";
import * as PooldClient from "../pool/PooldClient.ts";

/** Every account keeps its own sessions, so none can resume another's. */
const layerAdapters = Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
  getMetadata: (instanceId) =>
    Effect.succeed({
      driver: ProviderDriverKind.make(instanceId.replace(/_.*/, "")),
      continuationKey: instanceId,
      enabled: true,
      capabilities: {} as never,
    }),
});
const layerNoOtherAccounts = Layer.mergeAll(
  layerAdapters,
  Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
  Layer.mock(BotTaskInputs.BotTaskInputStore)({
    forRun: () => Effect.undefined,
    put: () => Effect.void,
  }),
);

it.effect("idle sweeps skip SQL until the next wake time or a relevant event", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-07-01T09:00:00.000Z"));
    const startMs = Date.parse("2026-07-01T09:00:00.000Z");
    const queries = yield* Queue.unbounded<number>();
    const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
    const layer = UsageLimitRecoveryWorker.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Scheduler.layer,
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getLimitRecoveryCandidates: () =>
              Clock.currentTimeMillis.pipe(
                Effect.flatMap((nowMs) => Queue.offer(queries, nowMs - startMs)),
                Effect.as([]),
              ),
            // One armed thread resets at 60s.
            getLimitRecoveryWakeAt: (now) =>
              Effect.succeed(
                DateTime.toEpochMillis(now) < startMs + 60_000 ? startMs + 60_000 : null,
              ),
          }),
          Layer.mock(ThreadManagement.ThreadManagementService)({}),
          Layer.mock(Orchestrator.OrchestratorV2)({
            streamDomainEvents: Stream.fromQueue(events),
          }),
          Layer.mock(PoolService.PoolService)({ restingWithRoom: Effect.succeed([]) }),
          layerNoOtherAccounts,
          Layer.mock(ServerSettings.ServerSettingsService)({
            getSettings: Effect.succeed({
              autoResumeLimitedThreads: true,
              snoozeLimitedThreads: false,
            } as never),
            streamChanges: Stream.never,
          }),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      assert.equal(yield* Queue.take(queries), 0);
      // Eleven idle ticks before the recorded wake time, then the wake tick itself.
      yield* TestClock.adjust("60 seconds");
      assert.equal(yield* Queue.take(queries), 60_000);
      yield* Queue.offer(events, {
        type: "turn-item.updated",
        payload: { type: "assistant_message" },
      } as never);
      yield* TestClock.adjust("30 seconds");
      yield* Queue.offer(events, { type: "run.updated", payload: { status: "failed" } } as never);
      yield* TestClock.adjust("5 seconds");
      // A streaming item at 90s does not wake it; the failed run does on the 95s tick.
      assert.equal(yield* Queue.take(queries), 95_000);
    }).pipe(Effect.provide(layer));
  }),
);

const HOUR_MS = 60 * 60 * 1000;
const nowMs = Date.parse("2026-10-19T12:00:00.000Z");

const failedThread = (failedAgoMs: number, resetAgoMs: number) => {
  const failedAt = DateTime.makeUnsafe(nowMs - failedAgoMs);
  const instanceId = ProviderInstanceId.make("claudeAgent");
  const modelSelection = {
    instanceId,
    model: "claude-sonnet-4-5",
    poolId: ProviderPoolId.make("claude-pool"),
  } as const;
  const candidate: ProjectionStore.ProjectionLimitRecoveryCandidate = {
    id: ThreadId.make("thread:limited"),
    status: "failed",
    lastErrorClass: "usage_limit",
    usageLimitResetAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs - resetAgoMs)),
    latestRunId: RunId.make("run:limited"),
    providerInstanceId: instanceId,
    modelSelection,
    latestRunProviderInstanceId: instanceId,
    latestRunModelSelection: modelSelection,
    latestRunCompletedAt: failedAt,
    updatedAt: failedAt,
    archivedAt: null,
    settledOverride: null,
    pendingRuntimeRequest: null,
    limitRecovery: null,
    snoozedUntil: null,
  };
  return candidate;
};

it.effect("a pooled thread continues on a sibling after its snooze, with auto-resume off", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(nowMs);
    const targetInstanceId = ProviderInstanceId.make("claudeAgent_work");
    const thread = {
      ...failedThread(0, -HOUR_MS),
      snoozedUntil: DateTime.makeUnsafe(nowMs + HOUR_MS / 2),
    };
    const reports = yield* Queue.unbounded<{
      readonly instanceId: ProviderInstanceId;
      readonly resetAtMs?: number;
    }>();
    const resolutions = yield* Queue.unbounded<{
      readonly poolId: ProviderPoolId;
      readonly threadId: string;
    }>();
    const dispatched = yield* Queue.unbounded<OrchestrationV2ServerCommand>();
    const poolService = PoolService.PoolService.of({
      resolveInstance: (input) =>
        Queue.offer(resolutions, input).pipe(
          Effect.as({ instanceId: targetInstanceId, reason: "policy" as const }),
        ),
      acquireTurn: () => Effect.void,
      releaseTurn: () => Effect.void,
      reportUsageLimit: (input) => Queue.offer(reports, input).pipe(Effect.asVoid),
      reportRpmLimit: () => Effect.void,
      reportSuccess: () => Effect.void,
      releaseAffinity: () => Effect.void,
      listPoolStates: Effect.succeed({ pools: [] }),
    });
    const layer = UsageLimitRecoveryWorker.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Scheduler.layer,
          Layer.succeed(PoolService.PoolService, poolService),
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getLimitRecoveryCandidates: () => Effect.succeed([thread]),
            getLimitRecoveryWakeAt: () => Effect.succeed(null),
          }),
          Layer.mock(ThreadManagement.ThreadManagementService)({
            dispatch: (command) =>
              Queue.offer(dispatched, command).pipe(Effect.as({ sequence: 1, storedEvents: [] })),
          }),
          Layer.mock(Orchestrator.OrchestratorV2)({ streamDomainEvents: Stream.never }),
          layerNoOtherAccounts,
          Layer.mock(ServerSettings.ServerSettingsService)({
            getSettings: Effect.succeed({
              autoResumeLimitedThreads: false,
              snoozeLimitedThreads: false,
              providerPools: {
                [thread.modelSelection!.poolId!]: { enabled: true, autoFailover: true },
              },
              providerFailoverChains: {},
            } as never),
            streamChanges: Stream.never,
          }),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      yield* TestClock.adjust("5 seconds");
      assert.equal(yield* Queue.size(dispatched), 0);
      yield* TestClock.adjust("30 minutes");
      const command = yield* Queue.take(dispatched);
      assert.equal(command.type, "message.dispatch");
      if (command.type !== "message.dispatch") return;
      assert.equal(command.usageLimitContinuationOfRunId, thread.latestRunId);
      assert.equal(command.modelSelection?.instanceId, targetInstanceId);
      assert.equal(command.modelSelection?.poolId, thread.modelSelection?.poolId);
      assert.equal((yield* Queue.take(reports)).instanceId, thread.latestRunProviderInstanceId);
      assert.deepEqual(yield* Queue.take(resolutions), {
        poolId: thread.modelSelection!.poolId!,
        threadId: thread.id,
      });
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("exhausted pooled recovery advances a cross-provider chain with a handoff", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(nowMs);
    const claudePoolId = ProviderPoolId.make("claude-pool");
    const codexPoolId = ProviderPoolId.make("codex-pool");
    const chainId = ProviderFailoverChainId.make("chain_claude_codex");
    const targetInstanceId = ProviderInstanceId.make("codex");
    const thread = failedThread(0, -HOUR_MS);
    const resolutions = yield* Queue.unbounded<{
      readonly poolId: ProviderPoolId;
      readonly threadId: string;
    }>();
    const dispatched = yield* Queue.unbounded<OrchestrationV2ServerCommand>();
    const poolService = PoolService.PoolService.of({
      resolveInstance: (input) =>
        Queue.offer(resolutions, input).pipe(
          Effect.andThen(
            input.poolId === claudePoolId
              ? Effect.fail(
                  new PooldClient.PoolExhausted({
                    poolId: input.poolId,
                    threadId: input.threadId,
                    nextAvailableAtMs: nowMs + HOUR_MS,
                  }),
                )
              : Effect.succeed({ instanceId: targetInstanceId, reason: "policy" as const }),
          ),
        ),
      acquireTurn: () => Effect.void,
      releaseTurn: () => Effect.void,
      reportUsageLimit: () => Effect.void,
      reportRpmLimit: () => Effect.void,
      reportSuccess: () => Effect.void,
      releaseAffinity: () => Effect.void,
      listPoolStates: Effect.succeed({ pools: [] }),
    });
    const layer = UsageLimitRecoveryWorker.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Scheduler.layer,
          Layer.succeed(PoolService.PoolService, poolService),
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getLimitRecoveryCandidates: () => Effect.succeed([thread]),
            getLimitRecoveryWakeAt: () => Effect.succeed(null),
          }),
          Layer.mock(ThreadManagement.ThreadManagementService)({
            dispatch: (command) =>
              Queue.offer(dispatched, command).pipe(Effect.as({ sequence: 1, storedEvents: [] })),
          }),
          Layer.mock(Orchestrator.OrchestratorV2)({ streamDomainEvents: Stream.never }),
          layerNoOtherAccounts,
          Layer.mock(ServerSettings.ServerSettingsService)({
            getSettings: Effect.succeed({
              autoResumeLimitedThreads: true,
              snoozeLimitedThreads: false,
              providerPools: {
                [claudePoolId]: {
                  enabled: true,
                  autoFailover: true,
                  driver: ProviderDriverKind.make("claudeAgent"),
                },
                [codexPoolId]: {
                  enabled: true,
                  autoFailover: true,
                  driver: ProviderDriverKind.make("codex"),
                },
              },
              providerFailoverChains: {
                [chainId]: {
                  enabled: true,
                  returnToPreferred: false,
                  hops: [{ poolId: claudePoolId }, { poolId: codexPoolId }],
                },
              },
            } as never),
            streamChanges: Stream.never,
          }),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      yield* TestClock.adjust("5 seconds");
      const command = yield* Queue.take(dispatched);
      assert.equal(command.type, "message.dispatch");
      if (command.type !== "message.dispatch") return;
      assert.equal(command.usageLimitContinuationOfRunId, thread.latestRunId);
      assert.equal(command.modelSelection?.instanceId, targetInstanceId);
      assert.equal(command.modelSelection?.poolId, codexPoolId);
      assert.equal(command.modelSelection?.chainId, chainId);
      assert.equal(command.modelSelection?.chainHopIndex, 1);
      assert.equal(
        command.modelSelection?.model,
        DEFAULT_MODEL_BY_PROVIDER[ProviderDriverKind.make("codex")],
      );
      assert.deepEqual(yield* Queue.take(resolutions), {
        poolId: claudePoolId,
        threadId: thread.id,
      });
      assert.deepEqual(yield* Queue.take(resolutions), {
        poolId: codexPoolId,
        threadId: thread.id,
      });
    }).pipe(Effect.provide(layer));
  }),
);

it.effect(
  "a no-reset failure switches to a sibling once and cannot cycle back after cooldown",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(nowMs);
      const targetInstanceId = ProviderInstanceId.make("claudeAgent_work");
      let thread: ProjectionStore.ProjectionLimitRecoveryCandidate = {
        ...failedThread(0, -HOUR_MS),
        usageLimitResetAt: null,
      };
      const originalInstanceId = thread.latestRunProviderInstanceId!;
      const rpmReports = yield* Queue.unbounded<{
        readonly instanceId: ProviderInstanceId;
        readonly untilMs?: number;
      }>();
      const quotaReports = yield* Queue.unbounded<{
        readonly instanceId: ProviderInstanceId;
        readonly resetAtMs?: number;
      }>();
      const dispatched = yield* Queue.unbounded<OrchestrationV2ServerCommand>();
      const poolService = PoolService.PoolService.of({
        resolveInstance: () =>
          Effect.succeed({
            instanceId:
              thread.providerInstanceId === originalInstanceId
                ? targetInstanceId
                : originalInstanceId,
            reason: "policy" as const,
          }),
        acquireTurn: () => Effect.void,
        releaseTurn: () => Effect.void,
        reportUsageLimit: (input) => Queue.offer(quotaReports, input).pipe(Effect.asVoid),
        reportRpmLimit: (input) => Queue.offer(rpmReports, input).pipe(Effect.asVoid),
        reportSuccess: () => Effect.void,
        releaseAffinity: () => Effect.void,
        listPoolStates: Effect.succeed({ pools: [] }),
      });
      const layer = UsageLimitRecoveryWorker.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Scheduler.layer,
            Layer.succeed(PoolService.PoolService, poolService),
            Layer.mock(ProjectionStore.ProjectionStoreV2)({
              getLimitRecoveryCandidates: () => Effect.succeed([thread]),
              getLimitRecoveryWakeAt: () => Effect.succeed(null),
            }),
            Layer.mock(ThreadManagement.ThreadManagementService)({
              dispatch: (command) =>
                Queue.offer(dispatched, command).pipe(Effect.as({ sequence: 1, storedEvents: [] })),
            }),
            Layer.mock(Orchestrator.OrchestratorV2)({ streamDomainEvents: Stream.never }),
            layerNoOtherAccounts,
            Layer.mock(ServerSettings.ServerSettingsService)({
              getSettings: Effect.succeed({
                autoResumeLimitedThreads: false,
                snoozeLimitedThreads: false,
                providerPools: {
                  [thread.modelSelection!.poolId!]: {
                    enabled: true,
                    autoFailover: true,
                    driver: ProviderDriverKind.make("claudeAgent"),
                  },
                },
                providerFailoverChains: {},
              } as never),
              streamChanges: Stream.never,
            }),
          ),
        ),
      );
      yield* Effect.gen(function* () {
        const command = yield* Queue.take(dispatched);
        assert.equal(command.type, "message.dispatch");
        if (command.type !== "message.dispatch") return;
        assert.equal(command.usageLimitContinuationOfRunId, thread.latestRunId);
        assert.equal(command.modelSelection?.instanceId, targetInstanceId);
        assert.equal(command.modelSelection?.poolId, thread.modelSelection?.poolId);
        assert.include(command.commandId, ":no-reset:");
        assert.deepEqual(yield* Queue.take(rpmReports), {
          instanceId: thread.latestRunProviderInstanceId!,
        });
        assert.equal(yield* Queue.size(quotaReports), 0);
        thread = {
          ...thread,
          latestRunId: RunId.make("run:another-failure"),
          providerInstanceId: targetInstanceId,
          latestRunProviderInstanceId: targetInstanceId,
          modelSelection: command.modelSelection!,
          latestRunModelSelection: command.modelSelection!,
          previousFailoverInstances: [originalInstanceId],
        };
        yield* TestClock.adjust("10 minutes");
        assert.isTrue((yield* Queue.size(rpmReports)) > 0);
        assert.equal(yield* Queue.size(dispatched), 0);
      }).pipe(Effect.provide(layer));
    }),
);

describe("going on with any other account", () => {
  const codex = ProviderInstanceId.make("codex");
  const messageId = MessageId.make("message:limited");
  const attachment = {
    type: "file" as const,
    id: "file-1",
    name: "spec.txt",
    mimeType: "text/plain",
    sizeBytes: 4,
  };
  const account = (id: string, usedPercent: number): ServerProvider => {
    const driver = id.replace(/_.*/, "");
    return {
      instanceId: ProviderInstanceId.make(id),
      driver: ProviderDriverKind.make(driver),
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-10-19T11:59:00.000Z",
      models: [
        {
          slug: driver === "codex" ? "gpt-6" : "claude-opus",
          name: "Model",
          isCustom: false,
          isDefault: true,
          capabilities: null,
        },
      ],
      slashCommands: [],
      skills: [],
      usageLimits: {
        checkedAt: "2026-10-19T11:59:00.000Z",
        windows: [
          { id: "primary", kind: "session", label: "5h", usedPercent, windowDurationMins: 300 },
        ],
      },
    };
  };
  const limited = (
    overrides: Partial<ProjectionStore.ProjectionLimitRecoveryCandidate> = {},
  ): ProjectionStore.ProjectionLimitRecoveryCandidate => {
    const modelSelection = { instanceId: codex, model: "gpt-6" };
    return {
      ...failedThread(0, -HOUR_MS),
      providerInstanceId: codex,
      modelSelection,
      latestRunProviderInstanceId: codex,
      latestRunModelSelection: modelSelection,
      workMessageId: messageId,
      ...overrides,
    };
  };

  const run = <A>(
    input: {
      readonly thread: ProjectionStore.ProjectionLimitRecoveryCandidate;
      readonly accounts: ReadonlyArray<ServerProvider>;
      readonly settings?: Partial<ServerSettingsValue>;
      readonly text?: string;
      readonly refusals?: number;
      readonly resting?: string;
    },
    test: (seen: {
      readonly sent: Queue.Queue<OrchestrationV2ServerCommand>;
      readonly armed: Queue.Queue<boolean>;
      readonly hiddenInputs: Map<string, { readonly taskId: string; readonly text: string }>;
      readonly recovery: UsageLimitRecoveryWorker.UsageLimitRecovery["Service"];
      readonly setAccounts: (accounts: ReadonlyArray<ServerProvider>) => void;
    }) => Effect.Effect<A>,
  ) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(nowMs);
      let thread = input.thread;
      let accounts = input.accounts;
      let refusals = input.refusals ?? 0;
      let continuation: object | undefined;
      const sent = yield* Queue.unbounded<OrchestrationV2ServerCommand>();
      const armed = yield* Queue.unbounded<boolean>();
      const hiddenInputs = new Map<string, { readonly taskId: string; readonly text: string }>();
      const layer = UsageLimitRecoveryWorker.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Scheduler.layer,
            layerAdapters,
            Layer.mock(PoolService.PoolService)({
              reportUsageLimit: () => Effect.void,
              restingWithRoom: Effect.succeed(
                input.resting === undefined ? [] : [ProviderInstanceId.make(input.resting)],
              ),
            }),
            Layer.mock(ProviderRegistry.ProviderRegistry)({
              getProviders: Effect.sync(() => accounts),
            }),
            Layer.mock(BotTaskInputs.BotTaskInputStore)({
              forMessage: () => Effect.undefined,
              forRun: () => Effect.succeed("You are Ada."),
              put: ({ messageId, renderedInput, taskId }) =>
                Effect.sync(() => {
                  hiddenInputs.set(messageId, { taskId, text: renderedInput });
                }),
            }),
            Layer.mock(ProjectionStore.ProjectionStoreV2)({
              // As the store does, without a known reset only a failure since then.
              getLimitRecoveryCandidates: ({ fallbackSince }) =>
                Effect.sync(() =>
                  thread.usageLimitResetAt !== null ||
                  (fallbackSince !== undefined &&
                    DateTime.isGreaterThan(thread.latestRunCompletedAt!, fallbackSince))
                    ? [thread]
                    : [],
                ),
              getLimitRecoveryWakeAt: () => Effect.succeed(null),
              getThreadRecords: () =>
                Effect.sync(
                  () =>
                    ({
                      thread: { ...thread, deletedAt: null },
                      runs: [
                        { id: thread.latestRunId, status: "failed", ordinal: 1 },
                        ...(continuation === undefined ? [] : [continuation]),
                      ],
                    }) as never,
                ),
              getMessagesById: () =>
                Effect.succeed(
                  new Map([
                    [
                      messageId,
                      {
                        id: messageId,
                        role: "user",
                        text: input.text ?? "Go",
                        attachments: [attachment],
                      },
                    ],
                  ]) as never,
                ),
            }),
            Layer.mock(ThreadManagement.ThreadManagementService)({
              dispatch: (command) =>
                Effect.suspend(() => {
                  if (refusals-- > 0) return Effect.die("Background work is still running.");
                  if (command.type === "message.dispatch")
                    continuation = {
                      id: "run:next",
                      status: "running",
                      ordinal: 2,
                      usageLimitContinuationOfRunId: command.usageLimitContinuationOfRunId,
                      manualContinuationOfRunId: command.manualContinuationOfRunId,
                    };
                  return Queue.offer(sent, command).pipe(
                    Effect.as({ sequence: 1, storedEvents: [] }),
                  );
                }),
            }),
            Layer.mock(Orchestrator.OrchestratorV2)({
              streamDomainEvents: Stream.never,
              getThreadEventSequence: () => Effect.succeed(0),
              streamStoredEventsFrom: () => Stream.never,
              autoArmLimitRecovery: ({ limitRecovery }) =>
                Effect.suspend(() => {
                  thread = {
                    ...thread,
                    limitRecovery: {
                      ...limitRecovery,
                      autoResume: limitRecovery.autoResume ?? false,
                      snooze: false,
                    },
                  };
                  return Queue.offer(armed, thread.limitRecovery!.autoResume);
                }).pipe(Effect.asVoid),
            }),
            Layer.mock(ServerSettings.ServerSettingsService)({
              getSettings: Effect.succeed({ ...DEFAULT_SERVER_SETTINGS, ...input.settings }),
              streamChanges: Stream.never,
            }),
          ),
        ),
      );
      return yield* Effect.gen(function* () {
        const recovery = yield* UsageLimitRecoveryWorker.UsageLimitRecovery;
        return yield* test({
          sent,
          armed,
          hiddenInputs,
          recovery,
          setAccounts: (next) => {
            accounts = next;
          },
        });
      }).pipe(Effect.provide(layer));
    });

  const wentTo = (command: OrchestrationV2ServerCommand) =>
    command.type === "message.dispatch" ? command.modelSelection : undefined;

  it.effect("moves a plain thread to another provider, with its files and a bot's rules", () =>
    run(
      {
        thread: limited(),
        accounts: [account("codex", 100), account("claudeAgent", 20), account("claudeAgent_b", 0)],
        settings: {
          providerInstances: {
            [ProviderInstanceId.make("claudeAgent_b")]: {
              driver: ProviderDriverKind.make("claudeAgent"),
            },
          },
        },
        // It refused another thread, whatever its usage says.
        resting: "claudeAgent_b",
      },
      ({ hiddenInputs, sent }) =>
        Effect.gen(function* () {
          const command = yield* Queue.take(sent);
          assert.deepEqual(wentTo(command), {
            instanceId: ProviderInstanceId.make("claudeAgent"),
            model: "claude-opus",
          });
          assert(command.type === "message.dispatch");
          assert.deepEqual(command.attachments, [attachment]);
          const hidden = hiddenInputs.get(command.messageId);
          assert.match(hidden?.text ?? "", /^You are Ada\.\n\nContinue where you left off\./);
        }),
    ),
  );

  it.effect("asks again each minute while the thread refuses to move", () =>
    run(
      {
        thread: limited(),
        accounts: [account("codex", 100), account("codex_b", 20)],
        settings: {
          providerInstances: {
            [ProviderInstanceId.make("codex_b")]: { driver: ProviderDriverKind.make("codex") },
          },
        },
        // The first one also arms the wait for the reset, which the next tick looks at.
        refusals: 2,
      },
      ({ sent }) =>
        Effect.gen(function* () {
          yield* TestClock.adjust("60 seconds");
          assert.equal(yield* Queue.size(sent), 0);
          yield* TestClock.adjust("10 seconds");
          assert.equal(wentTo(yield* Queue.take(sent))?.instanceId, "codex_b");
        }),
    ),
  );

  it.effect("with every account full waits armed for the first one that gets room", () =>
    run(
      { thread: limited(), accounts: [account("codex", 100), account("claudeAgent", 100)] },
      ({ armed, recovery, sent, setAccounts }) =>
        Effect.gen(function* () {
          assert.isTrue(yield* Queue.take(armed));
          const { id: threadId, latestRunId } = limited();
          const waiting = yield* recovery
            .continuation({ threadId, runId: latestRunId! })
            .pipe(Effect.orDie, Effect.forkChild);
          // Longer than a fresh failure counts.
          yield* TestClock.adjust("20 minutes");
          assert.equal(yield* Queue.size(sent), 0);
          assert.isUndefined(waiting.pollUnsafe());
          setAccounts([account("codex", 100), account("claudeAgent", 0)]);
          yield* TestClock.adjust("65 seconds");
          assert.equal(wentTo(yield* Queue.take(sent))?.instanceId, "claudeAgent");
          assert.equal(yield* Fiber.join(waiting), "run:next");
        }),
    ),
  );

  it.effect.each([
    ["the user turned it off", {}, { settings: { fallbackToAvailableAccounts: false } }],
    ["the failure is old", { latestRunCompletedAt: DateTime.makeUnsafe(nowMs - HOUR_MS) }, {}],
    [
      "the user picked another model since",
      { modelSelection: { instanceId: codex, model: "gpt-6-mini" } },
      {},
    ],
    ["the message is a provider's own command", {}, { text: "/review" }],
    [
      "its limit is over in three minutes",
      { usageLimitResetAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs + 180_000)) },
      {},
    ],
    ["a bot's dispatcher waits for it", { continuedBy: "bot" }, {}],
  ] as const)("a thread stays where it is when %s", ([, overrides, input]) =>
    run(
      {
        thread: limited(overrides),
        accounts: [account("codex", 100), account("claudeAgent", 0)],
        ...input,
      },
      ({ sent }) =>
        Effect.gen(function* () {
          yield* TestClock.adjust("2 minutes");
          assert.equal(yield* Queue.size(sent), 0);
        }),
    ),
  );

  const taskId = BotTaskId.make("task:1");
  const waitWithTask = (
    recovery: UsageLimitRecoveryWorker.UsageLimitRecovery["Service"],
    whileWaiting: Effect.Effect<unknown> = Effect.never,
  ) => {
    const { id: threadId, latestRunId } = limited();
    return recovery
      .continuation({ threadId, runId: latestRunId!, taskId, whileWaiting })
      .pipe(Effect.orDie, Effect.forkChild);
  };

  it.effect("moves a bot's task for the dispatcher that waits for it, an hour later too", () =>
    run(
      {
        thread: limited({
          continuedBy: "bot",
          // Its helpers worked since.
          latestRunCompletedAt: DateTime.makeUnsafe(nowMs - HOUR_MS),
        }),
        accounts: [account("codex", 100), account("claudeAgent", 0)],
      },
      ({ hiddenInputs, recovery, sent }) =>
        Effect.gen(function* () {
          const waiting = yield* waitWithTask(recovery, Effect.die("It never had to wait."));
          assert.equal(wentTo(yield* Queue.take(sent))?.instanceId, "claudeAgent");
          assert.deepEqual(
            [...hiddenInputs.values()].map((hidden) => hidden.taskId),
            [taskId],
          );
          yield* TestClock.adjust("1 second");
          assert.equal(yield* Fiber.join(waiting), "run:next");
        }),
    ),
  );

  it.effect.each([
    ["at the reset", DateTime.formatIso(DateTime.makeUnsafe(nowMs + 2 * HOUR_MS)), 120],
    ["after an hour where none was named", null, 60],
  ] as const)(
    "with every account full a bot's task asks its own again %s",
    ([, usageLimitResetAt, minutes]) =>
      run(
        {
          thread: limited({
            continuedBy: "bot",
            latestRunCompletedAt: DateTime.makeUnsafe(nowMs),
            usageLimitResetAt,
          }),
          accounts: [account("codex", 100), account("claudeAgent", 100)],
        },
        ({ recovery, sent }) =>
          Effect.gen(function* () {
            const waiting = yield* waitWithTask(recovery);
            yield* TestClock.adjust(`${minutes - 1} minutes`);
            assert.equal(yield* Queue.size(sent), 0);
            yield* TestClock.adjust("2 minutes");
            // No account of its own: it goes on where it stopped.
            const command = yield* Queue.take(sent);
            assert(command.type === "message.dispatch");
            assert.isUndefined(command.modelSelection);
            assert.equal(yield* Fiber.join(waiting), "run:next");
          }),
      ),
  );

  it.effect("a wait ends early once there is another way on", () =>
    run(
      {
        thread: limited({ continuedBy: "bot" }),
        accounts: [account("codex", 100)],
      },
      ({ recovery, sent }) =>
        Effect.gen(function* () {
          const otherWay = yield* Deferred.make<void>();
          const waiting = yield* waitWithTask(recovery, Deferred.await(otherWay));
          yield* TestClock.adjust("10 minutes");
          assert.isUndefined(waiting.pollUnsafe());
          yield* Deferred.succeed(otherWay, undefined);
          assert.isUndefined(yield* Fiber.join(waiting));
          assert.equal(yield* Queue.size(sent), 0);
        }),
    ),
  );

  it.effect("follows a chain of single accounts, and nothing else, when the user made one", () =>
    run(
      {
        thread: limited(),
        accounts: [account("codex", 100), account("codex_b", 0), account("claudeAgent", 0)],
        settings: {
          providerFailoverChains: {
            [ProviderFailoverChainId.make("chain")]: {
              enabled: true,
              returnToPreferred: false,
              hops: [{ instanceId: codex }, { instanceId: ProviderInstanceId.make("claudeAgent") }],
            },
          } as never,
        },
      },
      ({ sent }) =>
        Effect.gen(function* () {
          const target = wentTo(yield* Queue.take(sent));
          assert.equal(target?.instanceId, "claudeAgent");
          assert.equal(target?.chainHopIndex, 1);
        }),
    ),
  );
});

describe("limitRecoveryCommand arming", () => {
  it("does not freshly arm a failure whose reset passed days ago", () => {
    const thread = failedThread(5 * 24 * HOUR_MS, 4 * 24 * HOUR_MS);
    assert.isNull(limitRecoveryCommand(thread, true, nowMs));
    assert.isNull(limitRecoveryCommand(thread, true, nowMs, true));
  });

  it("still arms a failure whose reset only just passed", () => {
    const thread = failedThread(6 * HOUR_MS, HOUR_MS);
    const arm = limitRecoveryCommand(thread, true, nowMs);
    assert.equal(arm?.type, "thread.metadata.update");
  });
});

describe("decidePoolFailover", () => {
  const instanceA = ProviderInstanceId.make("claudeAgent");
  const instanceB = ProviderInstanceId.make("claudeAgent_work");
  const poolId = ProviderPoolId.make("claude-pool");
  const modelSelection = { instanceId: instanceA, model: "claude-sonnet-4-5", poolId } as const;
  const base = {
    failureClass: "usage_limit" as const,
    modelSelection,
    poolId,
    autoFailover: true,
    currentInstanceId: instanceA,
    providerResetAtMs: nowMs + HOUR_MS,
  };

  it("chooses restart_and_resume for a sibling with the same continuation key", () => {
    const decision = decidePoolFailover({
      ...base,
      resolution: { type: "resolved", instanceId: instanceB },
      continuationKeyMatches: true,
    });
    assert.deepEqual(decision, {
      type: "switch",
      transition: "restart_and_resume",
      targetModelSelection: { ...modelSelection, instanceId: instanceB },
    });
  });

  it("chooses create_with_handoff when continuation keys differ or are unknown", () => {
    for (const continuationKeyMatches of [false, undefined]) {
      const decision = decidePoolFailover({
        ...base,
        resolution: { type: "resolved", instanceId: instanceB },
        continuationKeyMatches,
      });
      assert.equal(decision.type, "switch");
      assert.equal(decision.type === "switch" ? decision.transition : null, "create_with_handoff");
    }
  });

  it("treats resolving the limited instance as a provider-reset wait for this attempt", () => {
    const decision = decidePoolFailover({
      ...base,
      resolution: { type: "resolved", instanceId: instanceA },
      continuationKeyMatches: true,
    });
    assert.deepEqual(decision, {
      type: "reset_wait",
      waitUntilMs: base.providerResetAtMs,
      waitSource: "provider_reset",
    });
  });

  it("prefers an earlier pool availability wait when the pool is exhausted", () => {
    const decision = decidePoolFailover({
      ...base,
      resolution: { type: "exhausted", nextAvailableAtMs: nowMs + 10_000 },
      continuationKeyMatches: undefined,
    });
    assert.deepEqual(decision, {
      type: "reset_wait",
      waitUntilMs: nowMs + 10_000,
      waitSource: "pool_availability",
    });
  });

  it("keeps the provider reset when the pool has no earlier availability", () => {
    const decision = decidePoolFailover({
      ...base,
      resolution: { type: "exhausted", nextAvailableAtMs: nowMs + 2 * HOUR_MS },
      continuationKeyMatches: undefined,
    });
    assert.deepEqual(decision, {
      type: "reset_wait",
      waitUntilMs: base.providerResetAtMs,
      waitSource: "provider_reset",
    });
  });

  it("does not fail over without usage-limit input, a pool, or auto-failover", () => {
    assert.equal(
      decidePoolFailover({
        ...base,
        failureClass: "provider_error",
        resolution: { type: "resolved", instanceId: instanceB },
        continuationKeyMatches: true,
      }).type,
      "none",
    );
    assert.equal(
      decidePoolFailover({
        ...base,
        poolId: undefined,
        resolution: { type: "resolved", instanceId: instanceB },
        continuationKeyMatches: true,
      }).type,
      "none",
    );
    assert.equal(
      decidePoolFailover({
        ...base,
        autoFailover: false,
        resolution: { type: "resolved", instanceId: instanceB },
        continuationKeyMatches: true,
      }).type,
      "none",
    );
  });

  it("advances to the next chain pool with a cross-provider handoff selection", () => {
    const codexPoolId = ProviderPoolId.make("codex-pool");
    const codexInstance = ProviderInstanceId.make("codex");
    const chainId = ProviderFailoverChainId.make("chain_claude_codex");
    const decision = decidePoolFailover({
      ...base,
      resolution: { type: "exhausted", nextAvailableAtMs: nowMs + HOUR_MS },
      continuationKeyMatches: undefined,
      chain: {
        chainId,
        enabled: true,
        currentHopIndex: 0,
        hops: [{ poolId }, { poolId: codexPoolId }],
        resolutions: [
          {
            type: "resolved",
            hopIndex: 1,
            instanceId: codexInstance,
            driver: ProviderDriverKind.make("codex"),
            model: "gpt-5-codex",
            poolId: codexPoolId,
          },
        ],
      },
    });
    assert.deepEqual(decision, {
      type: "switch",
      transition: "create_with_handoff",
      targetModelSelection: {
        instanceId: codexInstance,
        model: "gpt-5-codex",
        poolId: codexPoolId,
        chainId,
        chainHopIndex: 1,
      },
    });
  });

  it("keeps in-pool failover ahead of chain advancement", () => {
    const codexPoolId = ProviderPoolId.make("codex-pool");
    const decision = decidePoolFailover({
      ...base,
      resolution: { type: "resolved", instanceId: instanceB },
      continuationKeyMatches: true,
      chain: {
        chainId: ProviderFailoverChainId.make("chain_claude_codex"),
        enabled: true,
        currentHopIndex: 0,
        hops: [{ poolId }, { poolId: codexPoolId }],
        resolutions: [],
      },
    });
    assert.deepEqual(decision, {
      type: "switch",
      transition: "restart_and_resume",
      targetModelSelection: {
        ...modelSelection,
        instanceId: instanceB,
        chainId: ProviderFailoverChainId.make("chain_claude_codex"),
        chainHopIndex: 0,
      },
    });
  });

  it("does not use a disabled chain", () => {
    const codexPoolId = ProviderPoolId.make("codex-pool");
    const decision = decidePoolFailover({
      ...base,
      resolution: { type: "exhausted", nextAvailableAtMs: null },
      continuationKeyMatches: undefined,
      chain: {
        chainId: ProviderFailoverChainId.make("chain_claude_codex"),
        enabled: false,
        currentHopIndex: 0,
        hops: [{ poolId }, { poolId: codexPoolId }],
        resolutions: [
          {
            type: "resolved",
            hopIndex: 1,
            instanceId: ProviderInstanceId.make("codex"),
            driver: ProviderDriverKind.make("codex"),
            model: "gpt-5-codex",
            poolId: codexPoolId,
          },
        ],
      },
    });
    assert.deepEqual(decision, {
      type: "reset_wait",
      waitUntilMs: base.providerResetAtMs,
      waitSource: "provider_reset",
    });
  });

  it("waits for the earliest final-link recovery estimate when the chain is exhausted", () => {
    const codexPoolId = ProviderPoolId.make("codex-pool");
    const decision = decidePoolFailover({
      ...base,
      resolution: { type: "exhausted", nextAvailableAtMs: nowMs + 45_000 },
      continuationKeyMatches: undefined,
      chain: {
        chainId: ProviderFailoverChainId.make("chain_claude_codex"),
        enabled: true,
        currentHopIndex: 0,
        hops: [{ poolId }, { poolId: codexPoolId }],
        resolutions: [{ type: "unavailable", hopIndex: 1, nextAvailableAtMs: nowMs + 20_000 }],
      },
    });
    assert.deepEqual(decision, {
      type: "reset_wait",
      waitUntilMs: nowMs + 20_000,
      waitSource: "chain_availability",
    });
  });

  it("skips repeated and backward chain targets so cycles cannot loop", () => {
    const otherPoolId = ProviderPoolId.make("other-pool");
    const hops = [{ poolId }, { poolId: otherPoolId }, { poolId }];
    assert.deepEqual(
      failoverChainCandidateIndexes({ hops, currentHopIndex: 0, currentInstanceId: instanceA }),
      [1],
    );
    assert.deepEqual(
      failoverChainCandidateIndexes({ hops, currentHopIndex: 1, currentInstanceId: instanceA }),
      [],
    );
    const decision = decidePoolFailover({
      ...base,
      resolution: { type: "exhausted", nextAvailableAtMs: null },
      continuationKeyMatches: undefined,
      chain: {
        chainId: ProviderFailoverChainId.make("chain_cycle"),
        enabled: true,
        currentHopIndex: 0,
        hops,
        resolutions: [
          {
            type: "resolved",
            hopIndex: 2,
            instanceId: instanceB,
            driver: ProviderDriverKind.make("claudeAgent"),
            model: "claude-sonnet-4-5",
            poolId,
          },
        ],
      },
    });
    assert.equal(decision.type, "reset_wait");
  });

  it("switches to a pool sibling even when providerResetAtMs is missing", () => {
    const decision = decidePoolFailover({
      ...base,
      providerResetAtMs: undefined,
      resolution: { type: "resolved", instanceId: instanceB },
      continuationKeyMatches: true,
    });
    assert.deepEqual(decision, {
      type: "switch",
      transition: "restart_and_resume",
      targetModelSelection: { ...modelSelection, instanceId: instanceB },
    });
  });

  it("advances to the next chain hop when providerResetAtMs is missing and current pool is exhausted", () => {
    const codexPoolId = ProviderPoolId.make("codex-pool");
    const codexInstance = ProviderInstanceId.make("codex");
    const chainId = ProviderFailoverChainId.make("chain_no_reset");
    const decision = decidePoolFailover({
      ...base,
      providerResetAtMs: undefined,
      resolution: { type: "exhausted", nextAvailableAtMs: null },
      continuationKeyMatches: undefined,
      chain: {
        chainId,
        enabled: true,
        currentHopIndex: 0,
        hops: [{ poolId }, { poolId: codexPoolId }],
        resolutions: [
          {
            type: "resolved",
            hopIndex: 1,
            instanceId: codexInstance,
            driver: ProviderDriverKind.make("codex"),
            model: "gpt-5-codex",
            poolId: codexPoolId,
          },
        ],
      },
    });
    assert.deepEqual(decision, {
      type: "switch",
      transition: "create_with_handoff",
      targetModelSelection: {
        instanceId: codexInstance,
        model: "gpt-5-codex",
        poolId: codexPoolId,
        chainId,
        chainHopIndex: 1,
      },
    });
  });

  it("waits on pool availability when providerResetAtMs is missing and pool reports nextAvailableAtMs", () => {
    const decision = decidePoolFailover({
      ...base,
      providerResetAtMs: undefined,
      resolution: { type: "exhausted", nextAvailableAtMs: nowMs + 15_000 },
      continuationKeyMatches: undefined,
    });
    assert.deepEqual(decision, {
      type: "reset_wait",
      waitUntilMs: nowMs + 15_000,
      waitSource: "pool_availability",
    });
  });

  it("returns missing_provider_reset only when providerResetAtMs and every fallback wait are absent", () => {
    const codexPoolId = ProviderPoolId.make("codex-pool");
    const decision = decidePoolFailover({
      ...base,
      providerResetAtMs: undefined,
      resolution: { type: "exhausted", nextAvailableAtMs: null },
      continuationKeyMatches: undefined,
      chain: {
        chainId: ProviderFailoverChainId.make("chain_no_wait"),
        enabled: true,
        currentHopIndex: 0,
        hops: [{ poolId }, { poolId: codexPoolId }],
        resolutions: [{ type: "unavailable", hopIndex: 1, nextAvailableAtMs: null }],
      },
    });
    assert.deepEqual(decision, {
      type: "none",
      reason: "missing_provider_reset",
    });
  });

  it.effect(
    "fails over an Antigravity pooled thread to a sibling account when QUOTA_EXHAUSTED hits",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(nowMs);
        const antigravityPoolId = ProviderPoolId.make("antigravity_pool");
        const primaryAccount = ProviderInstanceId.make("antigravity");
        const secondaryAccount = ProviderInstanceId.make("antigravity_account_2");
        const failedAt = DateTime.makeUnsafe(nowMs);
        const resetAtIso = DateTime.formatIso(DateTime.makeUnsafe(nowMs + 5 * HOUR_MS));
        const modelSelection = {
          instanceId: primaryAccount,
          model: ANTIGRAVITY_DEFAULT_MODEL,
          poolId: antigravityPoolId,
        } as const;
        const thread: ProjectionStore.ProjectionLimitRecoveryCandidate = {
          id: ThreadId.make("thread:antigravity-limited"),
          status: "failed",
          lastErrorClass: "usage_limit",
          usageLimitResetAt: resetAtIso,
          latestRunId: RunId.make("run:antigravity-quota"),
          providerInstanceId: primaryAccount,
          modelSelection,
          latestRunProviderInstanceId: primaryAccount,
          latestRunModelSelection: modelSelection,
          latestRunCompletedAt: failedAt,
          updatedAt: failedAt,
          archivedAt: null,
          settledOverride: null,
          pendingRuntimeRequest: null,
          limitRecovery: null,
          snoozedUntil: null,
        };
        const quotaReports = yield* Queue.unbounded<{
          readonly instanceId: ProviderInstanceId;
          readonly resetAtMs?: number;
        }>();
        const dispatched = yield* Queue.unbounded<OrchestrationV2ServerCommand>();
        const poolService = PoolService.PoolService.of({
          resolveInstance: (input) =>
            input.poolId === antigravityPoolId
              ? Effect.succeed({ instanceId: secondaryAccount, reason: "policy" as const })
              : Effect.fail(
                  new PooldClient.PoolExhausted({
                    poolId: input.poolId,
                    threadId: input.threadId,
                    nextAvailableAtMs: null,
                  }),
                ),
          acquireTurn: () => Effect.void,
          releaseTurn: () => Effect.void,
          reportUsageLimit: (input) => Queue.offer(quotaReports, input).pipe(Effect.asVoid),
          reportRpmLimit: () => Effect.void,
          reportSuccess: () => Effect.void,
          releaseAffinity: () => Effect.void,
          listPoolStates: Effect.succeed({ pools: [] }),
        });
        const layer = UsageLimitRecoveryWorker.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              Scheduler.layer,
              Layer.succeed(PoolService.PoolService, poolService),
              Layer.mock(ProjectionStore.ProjectionStoreV2)({
                getLimitRecoveryCandidates: () => Effect.succeed([thread]),
                getLimitRecoveryWakeAt: () => Effect.succeed(null),
              }),
              Layer.mock(ThreadManagement.ThreadManagementService)({
                dispatch: (command) =>
                  Queue.offer(dispatched, command).pipe(
                    Effect.as({ sequence: 1, storedEvents: [] }),
                  ),
              }),
              Layer.mock(Orchestrator.OrchestratorV2)({ streamDomainEvents: Stream.never }),
              layerNoOtherAccounts,
              Layer.mock(ServerSettings.ServerSettingsService)({
                getSettings: Effect.succeed({
                  autoResumeLimitedThreads: false,
                  snoozeLimitedThreads: false,
                  providerPools: {
                    [antigravityPoolId]: {
                      enabled: true,
                      autoFailover: true,
                      driver: ProviderDriverKind.make("antigravity"),
                    },
                  },
                  providerFailoverChains: {},
                } as never),
                streamChanges: Stream.never,
              }),
            ),
          ),
        );
        yield* Effect.gen(function* () {
          yield* TestClock.adjust("5 seconds");
          const report = yield* Queue.take(quotaReports);
          assert.equal(report.instanceId, primaryAccount);
          assert.equal(report.resetAtMs, Date.parse(resetAtIso));
          const command = yield* Queue.take(dispatched);
          assert.equal(command.type, "message.dispatch");
          if (command.type !== "message.dispatch") return;
          assert.equal(command.usageLimitContinuationOfRunId, thread.latestRunId);
          assert.equal(command.modelSelection?.instanceId, secondaryAccount);
          assert.equal(command.modelSelection?.poolId, antigravityPoolId);
          assert.equal(command.modelSelection?.model, ANTIGRAVITY_DEFAULT_MODEL);
        }).pipe(Effect.provide(layer));
      }),
  );
});
