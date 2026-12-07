import { assert, describe, it } from "@effect/vitest";
import {
  ProviderInstanceId,
  ProviderPoolId,
  RunId,
  ThreadId,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2DomainEvent,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as Scheduler from "../scheduling/Scheduler.ts";
import * as PoolService from "../pool/PoolService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as UsageLimitRecoveryWorker from "./UsageLimitRecoveryWorker.ts";
import { limitRecoveryCommand } from "./UsageLimitRecoveryWorker.ts";
import { decidePoolFailover } from "./PoolFailoverDecision.ts";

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

it.effect("pooled usage-limit recovery re-resolves and dispatches a sibling continuation", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(nowMs);
    const targetInstanceId = ProviderInstanceId.make("claudeAgent_work");
    const thread = failedThread(0, -HOUR_MS);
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
          Layer.mock(ServerSettings.ServerSettingsService)({
            getSettings: Effect.succeed({
              autoResumeLimitedThreads: true,
              snoozeLimitedThreads: false,
              providerPools: {
                [thread.modelSelection!.poolId!]: { enabled: true, autoFailover: true },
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
      assert.equal(command.modelSelection?.poolId, thread.modelSelection?.poolId);
      assert.equal((yield* Queue.take(reports)).instanceId, thread.latestRunProviderInstanceId);
      assert.deepEqual(yield* Queue.take(resolutions), {
        poolId: thread.modelSelection!.poolId!,
        threadId: thread.id,
      });
    }).pipe(Effect.provide(layer));
  }),
);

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
});
