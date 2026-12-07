import {
  CommandId,
  MessageId,
  type OrchestrationV2Command,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts";
import * as DueHint from "../scheduling/DueHint.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as PoolService from "../pool/PoolService.ts";
import * as PooldClient from "../pool/PooldClient.ts";
import { decidePoolFailover } from "./PoolFailoverDecision.ts";
import { routineSpan } from "@t3tools/shared/observability";

export const MAX_OVERDUE_ARM_MS = 24 * 60 * 60 * 1000;

export function limitRecoveryCommand(
  thread: ProjectionStore.ProjectionLimitRecoveryCandidate,
  autoResume: boolean,
  nowMs: number,
  snooze = false,
): OrchestrationV2Command | null {
  if (
    thread.status !== "failed" ||
    thread.lastErrorClass !== "usage_limit" ||
    !thread.latestRunId ||
    !thread.usageLimitResetAt ||
    thread.archivedAt !== null ||
    thread.settledOverride === "settled" ||
    thread.pendingRuntimeRequest !== null
  )
    return null;
  const resetMs = Date.parse(thread.usageLimitResetAt);
  // An already-expired window reported with a fresh failure cannot start a retry loop.
  if (
    !Number.isFinite(resetMs) ||
    resetMs <= DateTime.toEpochMillis(thread.latestRunCompletedAt ?? thread.updatedAt)
  )
    return null;
  const identity = `${thread.id}:${thread.latestRunId}:${resetMs}`;
  const recovery = thread.limitRecovery;
  if (recovery?.runId !== thread.latestRunId || recovery.resetAt !== thread.usageLimitResetAt) {
    if (nowMs - resetMs > MAX_OVERDUE_ARM_MS) return null;
    if (!autoResume && (!snooze || resetMs <= nowMs)) return null;
    return {
      type: "thread.metadata.update",
      commandId: CommandId.make(`limit-arm:${identity}`),
      threadId: thread.id,
      limitRecovery: {
        runId: thread.latestRunId,
        resetAt: thread.usageLimitResetAt,
        autoResume,
        snooze: snooze && resetMs > nowMs,
      },
    };
  }
  if (
    !recovery.autoResume ||
    resetMs > nowMs ||
    (thread.snoozedUntil != null && DateTime.toEpochMillis(thread.snoozedUntil) > nowMs)
  )
    return null;
  const deliveryIdentity = `${identity}:${recovery.requestId ?? "legacy"}`;
  return {
    type: "message.dispatch",
    commandId: CommandId.make(`limit-resume:${deliveryIdentity}`),
    messageId: MessageId.make(`limit-resume:${deliveryIdentity}`),
    threadId: thread.id,
    usageLimitContinuationOfRunId: thread.latestRunId,
    ...(recovery.requestId === undefined
      ? {}
      : { usageLimitRecoveryRequestId: recovery.requestId }),
    text: "Continue where you left off.",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "agent",
    creationSource: "server",
  };
}

// Events that can make a thread a candidate or change its command; streaming items cannot.
const affectsLimitRecovery = (event: OrchestrationV2DomainEvent) =>
  event.type.startsWith("thread.") ||
  event.type === "run.created" ||
  event.type === "run.updated" ||
  event.type === "runtime-request.updated" ||
  event.type.startsWith("provider-session.") ||
  (event.type === "turn-item.updated" && event.payload.type === "error");

const makeSweep = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const due = DueHint.make();

  type PoolFailoverSweepResult =
    | { readonly type: "dispatched" }
    | { readonly type: "wait"; readonly waitUntilMs?: number }
    | { readonly type: "none" };

  const continuationKeysMatch = Effect.fn("UsageLimitRecoveryWorker.continuationKeysMatch")(
    function* (input: {
      readonly currentInstanceId: ProviderInstanceId;
      readonly targetInstanceId: ProviderInstanceId;
    }) {
      const adapters = yield* Effect.serviceOption(
        ProviderAdapterRegistry.ProviderAdapterRegistryV2,
      );
      if (Option.isNone(adapters) || adapters.value.getMetadata === undefined) return undefined;
      const current = yield* Effect.option(adapters.value.getMetadata(input.currentInstanceId));
      const target = yield* Effect.option(adapters.value.getMetadata(input.targetInstanceId));
      if (Option.isNone(current) || Option.isNone(target)) return undefined;
      return (
        current.value.driver === target.value.driver &&
        current.value.continuationKey === target.value.continuationKey
      );
    },
  );

  /** Returns the failover dispatch outcome; reset-wait remains the caller's existing path. */
  const attemptPoolFailover = Effect.fn("UsageLimitRecoveryWorker.attemptPoolFailover")(function* (
    thread: ProjectionStore.ProjectionLimitRecoveryCandidate,
    preferences: {
      readonly autoResumeLimitedThreads: boolean;
      readonly providerPools?: Record<
        string,
        { readonly enabled: boolean; readonly autoFailover: boolean }
      >;
    },
  ): Effect.fn.Return<PoolFailoverSweepResult, never> {
    const poolId = thread.modelSelection?.poolId;
    const currentInstanceId = thread.latestRunProviderInstanceId;
    if (
      poolId === undefined ||
      thread.modelSelection === undefined ||
      currentInstanceId === undefined ||
      thread.latestRunId === null ||
      thread.usageLimitResetAt == null ||
      thread.latestRunModelSelection?.poolId !== poolId ||
      // A manual provider change after the failure is the user's way out of the automatic path.
      thread.providerInstanceId !== currentInstanceId
    ) {
      return { type: "none" };
    }
    const pool = preferences.providerPools?.[poolId];
    if (pool?.enabled !== true || pool.autoFailover !== true) return { type: "none" };
    const poolService = yield* Effect.serviceOption(PoolService.PoolService);
    if (Option.isNone(poolService)) return { type: "none" };
    const providerResetAtMs = Date.parse(thread.usageLimitResetAt);
    if (!Number.isFinite(providerResetAtMs)) return { type: "none" };

    // Ingestion normally reports this already; reporting here as well makes the
    // re-resolution deterministic even when recovery starts from a rebuilt event log.
    yield* poolService.value.reportUsageLimit({
      instanceId: currentInstanceId,
      resetAtMs: providerResetAtMs,
    });
    const resolution = yield* poolService.value
      .resolveInstance({ poolId, threadId: thread.id })
      .pipe(
        Effect.map((selection) => ({
          type: "resolved" as const,
          instanceId: selection.instanceId,
        })),
        Effect.catchTags({
          PoolExhausted: (error: PooldClient.PoolExhausted) =>
            Effect.succeed({
              type: "exhausted" as const,
              nextAvailableAtMs: error.nextAvailableAtMs,
            }),
          ProviderPoolError: () => Effect.succeed({ type: "unavailable" as const }),
        }),
      );
    if (resolution.type === "unavailable") return { type: "none" };

    const decision = decidePoolFailover({
      failureClass: thread.lastErrorClass ?? "unknown",
      modelSelection: thread.modelSelection,
      poolId,
      autoFailover: true,
      currentInstanceId,
      providerResetAtMs,
      resolution,
      continuationKeyMatches:
        resolution.type === "resolved"
          ? yield* continuationKeysMatch({
              currentInstanceId,
              targetInstanceId: resolution.instanceId,
            })
          : undefined,
    });
    if (decision.type === "none") return { type: "none" };
    if (decision.type === "reset_wait") {
      return { type: "wait", waitUntilMs: decision.waitUntilMs };
    }

    const identity = `${thread.id}:${thread.latestRunId}:${providerResetAtMs}:${decision.targetModelSelection.instanceId}`;
    const command = {
      type: "message.dispatch",
      commandId: CommandId.make(`limit-pool-resume:${identity}`),
      messageId: MessageId.make(`limit-pool-resume:${identity}`),
      threadId: thread.id,
      usageLimitContinuationOfRunId: thread.latestRunId,
      modelSelection: decision.targetModelSelection,
      text: "Continue where you left off.",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "agent",
      creationSource: "server",
    } satisfies OrchestrationV2Command;
    return yield* threads.dispatch(command).pipe(
      Effect.as({ type: "dispatched" as const } satisfies PoolFailoverSweepResult),
      Effect.catchCause((cause) =>
        Effect.logWarning("orchestration-v2.limit-recovery.pool-failover-failed", {
          threadId: thread.id,
          targetInstanceId: decision.targetModelSelection.instanceId,
          transition: decision.transition,
          cause,
        }).pipe(
          Effect.as({
            type: "wait",
            waitUntilMs: providerResetAtMs,
          } satisfies PoolFailoverSweepResult),
        ),
      ),
    );
  });

  yield* forkParked(
    Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
      affectsLimitRecovery(event) ? due.invalidate : Effect.void,
    ),
  );
  yield* forkParked(Stream.runForEach(settings.streamChanges, () => due.invalidate));
  return Effect.fn("UsageLimitRecoveryWorker.sweep", { attributes: routineSpan })(function* () {
    const now = yield* DateTime.now;
    const nowMs = DateTime.toEpochMillis(now);
    if (yield* due.isIdle(nowMs)) return;
    const readVersion = yield* due.version;
    const preferences = yield* settings.getSettings;
    const candidates = yield* projections.getLimitRecoveryCandidates({
      now,
      autoResume: preferences.autoResumeLimitedThreads,
      snooze: preferences.snoozeLimitedThreads,
    });
    let acted = false;
    let earliestPoolWaitAtMs: number | null = null;
    for (const thread of candidates) {
      const failover = yield* attemptPoolFailover(thread, preferences);
      if (failover.type === "dispatched") {
        acted = true;
        continue;
      }
      if (failover.type === "wait" && failover.waitUntilMs !== undefined) {
        earliestPoolWaitAtMs =
          earliestPoolWaitAtMs === null
            ? failover.waitUntilMs
            : Math.min(earliestPoolWaitAtMs, failover.waitUntilMs);
      }
      const command = limitRecoveryCommand(
        thread,
        preferences.autoResumeLimitedThreads,
        nowMs,
        preferences.snoozeLimitedThreads,
      );
      if (command === null) continue;
      acted = true;
      yield* Effect.gen(function* () {
        if (command.type === "thread.metadata.update" && command.limitRecovery != null) {
          yield* orchestrator.autoArmLimitRecovery({
            commandId: command.commandId,
            threadId: command.threadId,
            limitRecovery: command.limitRecovery,
          });
        } else {
          yield* threads.dispatch(command);
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestration-v2.limit-recovery.dispatch-failed", {
            threadId: thread.id,
            cause,
          }),
        ),
      );
    }
    // A sweep that acted, or failed to, re-checks on the next tick.
    if (acted) return;
    const wakeAt = yield* projections.getLimitRecoveryWakeAt(now);
    const nextWakeAt =
      earliestPoolWaitAtMs === null
        ? (wakeAt ?? Infinity)
        : Math.min(wakeAt ?? Infinity, earliestPoolWaitAtMs);
    yield* due.record(readVersion, nextWakeAt, nowMs);
  });
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const sweep = yield* makeSweep;
    const scheduler = yield* Scheduler.Scheduler;
    yield* scheduler.register("usage-limit-recovery", sweep());
  }),
);
