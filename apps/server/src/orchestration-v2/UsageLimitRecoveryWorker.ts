import {
  CommandId,
  DEFAULT_MODEL_BY_PROVIDER,
  MessageId,
  type OrchestrationV2Command,
  type ProviderDriverKind,
  type ProviderFailoverChainConfig,
  type ProviderInstanceId,
  type ProviderPoolId,
  type ProviderFailoverChainId,
} from "@stego-dev/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import type { OrchestrationV2DomainEvent } from "@stego-dev/contracts";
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
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import {
  decidePoolFailover,
  failoverChainCandidateIndexes,
  type PoolFailoverResolution,
  type ProviderFailoverChainHopResolution,
} from "./PoolFailoverDecision.ts";
import { routineSpan } from "@stego-dev/shared/observability";

export const MAX_OVERDUE_ARM_MS = 24 * 60 * 60 * 1000;
const RPM_RATE_LIMIT_WINDOW_MS = 5 * 60_000;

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
        {
          readonly enabled: boolean;
          readonly autoFailover: boolean;
          readonly driver: ProviderDriverKind;
        }
      >;
      readonly providerFailoverChains?: Record<string, ProviderFailoverChainConfig>;
    },
  ): Effect.fn.Return<PoolFailoverSweepResult, never> {
    const modelSelection = thread.modelSelection;
    const latestRunModelSelection = thread.latestRunModelSelection;
    const poolId = modelSelection?.poolId;
    const currentInstanceId = thread.latestRunProviderInstanceId;
    if (
      modelSelection === undefined ||
      latestRunModelSelection === undefined ||
      currentInstanceId === undefined ||
      thread.latestRunId === null ||
      latestRunModelSelection.poolId !== modelSelection.poolId ||
      latestRunModelSelection.chainId !== modelSelection.chainId ||
      latestRunModelSelection.chainHopIndex !== modelSelection.chainHopIndex ||
      // A manual provider change after the failure is the user's way out of the automatic path.
      thread.providerInstanceId !== currentInstanceId
    ) {
      return { type: "none" };
    }
    const pool = poolId === undefined ? undefined : preferences.providerPools?.[poolId];
    if (poolId !== undefined && (pool?.enabled !== true || pool.autoFailover !== true)) {
      return { type: "none" };
    }
    const chains = preferences.providerFailoverChains ?? {};
    if (
      poolId === undefined &&
      modelSelection.chainId === undefined &&
      !Object.values(chains).some(
        (chain) => chain.hops[0]?.instanceId === modelSelection.instanceId,
      )
    ) {
      return { type: "none" };
    }
    const poolService = yield* Effect.serviceOption(PoolService.PoolService);
    if (Option.isNone(poolService)) return { type: "none" };
    const parsedResetAtMs =
      thread.usageLimitResetAt == null ? Number.NaN : Date.parse(thread.usageLimitResetAt);
    const providerResetAtMs = Number.isFinite(parsedResetAtMs) ? parsedResetAtMs : undefined;
    // A snoozed thread refuses the continuation, and its command id would then be used up.
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    const snoozedUntilMs =
      thread.snoozedUntil == null ? 0 : DateTime.toEpochMillis(thread.snoozedUntil);
    if (snoozedUntilMs > nowMs) {
      return { type: "wait", waitUntilMs: snoozedUntilMs };
    }

    // Ingestion normally reports this already; reporting here as well makes the
    // re-resolution deterministic even when recovery starts from a rebuilt event log.
    if (providerResetAtMs === undefined || providerResetAtMs - nowMs <= RPM_RATE_LIMIT_WINDOW_MS) {
      yield* poolService.value.reportRpmLimit({
        instanceId: currentInstanceId,
        ...(providerResetAtMs !== undefined ? { untilMs: providerResetAtMs } : {}),
      });
    } else {
      yield* poolService.value.reportUsageLimit({
        instanceId: currentInstanceId,
        resetAtMs: providerResetAtMs,
      });
    }
    const alreadyFailed = (id: ProviderInstanceId) =>
      thread.previousFailoverInstances?.includes(id) === true;
    const resolvePool = (targetPoolId: ProviderPoolId) =>
      poolService.value.resolveInstance({ poolId: targetPoolId, threadId: thread.id }).pipe(
        Effect.map((selection): PoolFailoverResolution =>
          alreadyFailed(selection.instanceId)
            ? { type: "exhausted", nextAvailableAtMs: null }
            : { type: "resolved", instanceId: selection.instanceId },
        ),
        Effect.catchTags({
          PoolExhausted: (error: PooldClient.PoolExhausted) =>
            Effect.succeed({
              type: "exhausted" as const,
              nextAvailableAtMs: error.nextAvailableAtMs,
            }),
          ProviderPoolError: () => Effect.succeed({ type: "unavailable" as const }),
        }),
      );
    const resolution: PoolFailoverResolution | { readonly type: "unavailable" } =
      poolId === undefined
        ? { type: "exhausted", nextAvailableAtMs: null }
        : yield* resolvePool(poolId);
    if (resolution.type === "unavailable") return { type: "none" };

    const chainEntry = (() => {
      if (modelSelection.chainId !== undefined) {
        const chain = chains[modelSelection.chainId];
        return chain === undefined
          ? undefined
          : ({ chainId: modelSelection.chainId, chain } as const);
      }
      // A chain's first hop is its attachment point: picking that pool or
      // concrete instance opts the thread into the chain rooted there. The
      // settings UI keeps pool roots unique; key order only breaks edit races
      // deterministically.
      const rooted = Object.entries(chains)
        .filter(([, chain]) => {
          const firstHop = chain.hops[0];
          return (
            chain.enabled &&
            ((firstHop?.poolId !== undefined && firstHop.poolId === poolId) ||
              (firstHop?.instanceId !== undefined &&
                poolId === undefined &&
                firstHop.instanceId === modelSelection.instanceId))
          );
        })
        .sort(([left], [right]) => left.localeCompare(right));
      const [chainId, chain] = rooted[0] ?? [];
      return chainId === undefined || chain === undefined
        ? undefined
        : ({ chainId: chainId as ProviderFailoverChainId, chain } as const);
    })();
    const hopMatchesSelection = (hop: ProviderFailoverChainConfig["hops"][number]) =>
      (hop.poolId !== undefined && hop.poolId === modelSelection.poolId) ||
      (hop.instanceId !== undefined &&
        modelSelection.poolId === undefined &&
        hop.instanceId === modelSelection.instanceId);
    const currentHopIndex = (() => {
      if (chainEntry === undefined) return undefined;
      if (
        modelSelection.chainId === chainEntry.chainId &&
        modelSelection.chainHopIndex !== undefined &&
        modelSelection.chainHopIndex < chainEntry.chain.hops.length
      ) {
        return modelSelection.chainHopIndex;
      }
      const inferred = chainEntry.chain.hops.findIndex(hopMatchesSelection);
      return inferred >= 0 ? inferred : undefined;
    })();

    const resolveChainHop = Effect.fn("UsageLimitRecoveryWorker.resolveChainHop")(function* (
      hop: ProviderFailoverChainConfig["hops"][number],
      hopIndex: number,
    ): Effect.fn.Return<ProviderFailoverChainHopResolution, never> {
      if (hop.poolId !== undefined) {
        const targetPool = preferences.providerPools?.[hop.poolId];
        if (targetPool?.enabled !== true) {
          return { type: "unavailable", hopIndex, nextAvailableAtMs: null };
        }
        const selected = yield* resolvePool(hop.poolId);
        if (selected.type !== "resolved" || selected.instanceId === currentInstanceId) {
          return {
            type: "unavailable",
            hopIndex,
            nextAvailableAtMs: selected.type === "exhausted" ? selected.nextAvailableAtMs : null,
          };
        }
        const model = hop.model ?? DEFAULT_MODEL_BY_PROVIDER[targetPool.driver];
        return model === undefined
          ? { type: "unavailable", hopIndex, nextAvailableAtMs: null }
          : {
              type: "resolved",
              hopIndex,
              instanceId: selected.instanceId,
              driver: targetPool.driver,
              model,
              poolId: hop.poolId,
            };
      }
      if (
        hop.instanceId === undefined ||
        hop.instanceId === currentInstanceId ||
        alreadyFailed(hop.instanceId)
      ) {
        return { type: "unavailable", hopIndex, nextAvailableAtMs: null };
      }
      const adapters = yield* Effect.serviceOption(
        ProviderAdapterRegistry.ProviderAdapterRegistryV2,
      );
      if (Option.isNone(adapters) || adapters.value.getMetadata === undefined) {
        return { type: "unavailable", hopIndex, nextAvailableAtMs: null };
      }
      const metadata = yield* Effect.option(adapters.value.getMetadata(hop.instanceId));
      if (Option.isNone(metadata) || !metadata.value.enabled) {
        return { type: "unavailable", hopIndex, nextAvailableAtMs: null };
      }
      // Direct hops do not participate in the pool daemon's cooldown ledger.
      // Use the registry's freshest usage snapshot as a best-effort recovery
      // estimate so an obviously exhausted account does not receive a costly
      // handoff merely to fail again. Unknown windows stay eligible.
      const providerRegistry = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
      if (Option.isSome(providerRegistry)) {
        const providers = yield* providerRegistry.value.getProviders.pipe(
          Effect.catchCause(() => Effect.succeed([])),
        );
        const snapshot = providers.find((provider) => provider.instanceId === hop.instanceId);
        if (snapshot?.usageLimits?.zeroSpendCap === true) {
          return { type: "unavailable", hopIndex, nextAvailableAtMs: null };
        }
        const now = DateTime.toEpochMillis(yield* DateTime.now);
        const recoveryAtMs = Math.min(
          ...(snapshot?.usageLimits?.windows ?? [])
            .filter((window) => window.usedPercent >= 100 && window.resetsAt !== undefined)
            .map((window) => Date.parse(window.resetsAt!))
            .filter((resetAtMs) => Number.isFinite(resetAtMs) && resetAtMs > now),
        );
        if (Number.isFinite(recoveryAtMs)) {
          return { type: "unavailable", hopIndex, nextAvailableAtMs: recoveryAtMs };
        }
      }
      const model = hop.model ?? DEFAULT_MODEL_BY_PROVIDER[metadata.value.driver];
      return model === undefined
        ? { type: "unavailable", hopIndex, nextAvailableAtMs: null }
        : {
            type: "resolved",
            hopIndex,
            instanceId: hop.instanceId,
            driver: metadata.value.driver,
            model,
          };
    });

    const chainResolutions: Array<ProviderFailoverChainHopResolution> = [];
    if (chainEntry !== undefined && currentHopIndex !== undefined && chainEntry.chain.enabled) {
      for (const hopIndex of failoverChainCandidateIndexes({
        hops: chainEntry.chain.hops,
        currentHopIndex,
        currentInstanceId,
      })) {
        const hop = chainEntry.chain.hops[hopIndex];
        if (hop === undefined) continue;
        const hopResolution = yield* resolveChainHop(hop, hopIndex);
        chainResolutions.push(hopResolution);
        if (hopResolution.type === "resolved") break;
      }
    }

    const decision = decidePoolFailover({
      failureClass: thread.lastErrorClass ?? "unknown",
      modelSelection,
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
      ...(chainEntry !== undefined && currentHopIndex !== undefined
        ? {
            chain: {
              chainId: chainEntry.chainId,
              enabled: chainEntry.chain.enabled,
              currentHopIndex,
              hops: chainEntry.chain.hops,
              resolutions: chainResolutions,
            },
          }
        : {}),
    });
    if (decision.type === "none") return { type: "none" };
    if (decision.type === "reset_wait") {
      return { type: "wait", waitUntilMs: decision.waitUntilMs };
    }

    const identity = `${thread.id}:${thread.latestRunId}:${providerResetAtMs ?? "no-reset"}:${decision.targetModelSelection.instanceId}`;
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
            waitUntilMs: providerResetAtMs ?? nowMs + 60_000,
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
