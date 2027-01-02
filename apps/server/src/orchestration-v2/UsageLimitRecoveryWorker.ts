import {
  BotTaskId,
  CommandId,
  DEFAULT_MODEL_BY_PROVIDER,
  MessageId,
  type ModelSelection,
  type OrchestrationV2Command,
  type OrchestrationV2ConversationMessage,
  type ProviderFailoverChainConfig,
  type ProviderInstanceId,
  type ProviderPoolId,
  type ProviderFailoverChainId,
  type RunId,
  type ServerSettings as ServerSettingsValue,
  type ServerSettingsError,
  type ThreadId,
} from "@stego-dev/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import type { OrchestrationV2DomainEvent } from "@stego-dev/contracts";
import { latestExecutedRun } from "@stego-dev/shared/orchestrationV2ThreadError";
import { availableAccountSelection } from "@stego-dev/shared/usageLimits";
import * as BotTaskInputs from "../bots/BotTaskInputs.ts";
import * as DueHint from "../scheduling/DueHint.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import { isSlashCommandMessage } from "./ContextHandoffDelivery.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import { usageLimitContinuation } from "./RestartBackgroundNote.ts";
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
/** How long after its failure a thread still moves by itself, so nothing old starts to work. */
export const FALLBACK_WINDOW_MS = 10 * 60_000;
/** How often a thread that found no account with room asks again. */
const RECHECK_MS = 60_000;
/** How soon a wait looks at what was done for its thread, and later each time it led nowhere. */
const ACTED_RECHECK_MS = 1_000;

/**
 * What a new session is told on top of the conversation so far.
 *
 * From the T3 Code fork MikaMcFlurry/t3code (MIT).
 */
const LIMIT_SWITCH_PROMPT =
  "Continue where you left off. Your last turn stopped at a usage limit, so this turn continues on another account with usage left. A command or other action the last turn started may have finished or may still be running. Before you repeat one that changes state, confirm it did not take effect and is not still running; if you cannot tell, say so instead of repeating it.";

export class UsageLimitRecovery extends Context.Service<
  UsageLimitRecovery,
  {
    /**
     * The run that goes on with the work of one a usage limit ended. It is waited for while the thread
     * goes on by itself, on an account with room or at the reset. Undefined when the thread does not.
     */
    readonly continuation: (input: {
      readonly threadId: ThreadId;
      readonly runId: RunId;
      /** The bot's task that waits. The sweep leaves its thread alone, so the wait moves it on. */
      readonly taskId?: BotTaskId;
      /** Runs while the work has to wait. When it ends, so does the wait: there is another way on. */
      readonly whileWaiting?: Effect.Effect<unknown>;
    }) => Effect.Effect<
      RunId | undefined,
      | ProjectionStore.ProjectionStoreV2Error
      | Orchestrator.OrchestratorV2Error
      | ServerSettingsError
    >;
  }
>()("stego/orchestration-v2/UsageLimitRecoveryWorker/UsageLimitRecovery") {}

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
  if (!Number.isFinite(resetMs) || resetMs <= failedAtMs(thread)) return null;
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

const failedAtMs = (thread: ProjectionStore.ProjectionLimitRecoveryCandidate) =>
  DateTime.toEpochMillis(thread.latestRunCompletedAt ?? thread.updatedAt);

/** Asks the same account again, as a person's "Continue" does, where no reset says when to. */
function retryCommand(
  thread: ProjectionStore.ProjectionLimitRecoveryCandidate,
  nowMs: number,
): OrchestrationV2Command | null {
  if (
    thread.latestRunId === null ||
    thread.limitRecovery?.runId === thread.latestRunId ||
    Date.parse(thread.usageLimitResetAt ?? "") > nowMs ||
    nowMs - failedAtMs(thread) < ProjectionStore.UNKNOWN_RESET_RETRY_MS
  )
    return null;
  const identity = `limit-retry:${thread.id}:${thread.latestRunId}`;
  return {
    type: "message.dispatch",
    commandId: CommandId.make(identity),
    messageId: MessageId.make(identity),
    threadId: thread.id,
    manualContinuationOfRunId: thread.latestRunId,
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
  (event.type === "turn-item.updated" &&
    (event.payload.type === "error" || event.payload.type === "run_interrupt_request"));

const make = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const pools = yield* PoolService.PoolService;
  const adapters = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const inputs = yield* BotTaskInputs.BotTaskInputStore;
  const due = DueHint.make();

  type FailoverResult =
    | { readonly type: "dispatched" }
    | { readonly type: "wait"; readonly waitUntilMs: number }
    | { readonly type: "none" };
  const stays: FailoverResult = { type: "none" };
  const waitsUntil = (waitUntilMs: number): FailoverResult => ({ type: "wait", waitUntilMs });

  const continuationKeysMatch = Effect.fn("UsageLimitRecoveryWorker.continuationKeysMatch")(
    function* (input: {
      readonly currentInstanceId: ProviderInstanceId;
      readonly targetInstanceId: ProviderInstanceId;
    }) {
      if (adapters.getMetadata === undefined) return undefined;
      const current = yield* Effect.option(adapters.getMetadata(input.currentInstanceId));
      const target = yield* Effect.option(adapters.getMetadata(input.targetInstanceId));
      if (Option.isNone(current) || Option.isNone(target)) return undefined;
      return (
        current.value.driver === target.value.driver &&
        current.value.continuationKey === target.value.continuationKey
      );
    },
  );

  interface LimitedWork {
    readonly runId: RunId;
    readonly message: OrchestrationV2ConversationMessage | undefined;
    readonly selection: ModelSelection;
    readonly resetAtMs: number | undefined;
    /** The bot's task it belongs to. */
    readonly taskId: BotTaskId | undefined;
  }

  /** Goes on with the thread's work on another account. */
  const continueOn = Effect.fn("UsageLimitRecoveryWorker.continueOn")(function* (
    thread: ProjectionStore.ProjectionLimitRecoveryCandidate,
    work: LimitedWork,
    to: ModelSelection,
  ) {
    const unsent = thread.unsentContinuations ?? 0;
    const identity = [
      thread.id,
      work.runId,
      work.resetAtMs ?? "no-reset",
      to.instanceId,
      ...(unsent === 0 ? [] : [unsent]),
    ].join(":");
    const messageId = MessageId.make(`limit-pool-resume:${identity}`);
    const resumesNatively = yield* continuationKeysMatch({
      currentInstanceId: work.selection.instanceId,
      targetInstanceId: to.instanceId,
    });
    // A new session gets the conversation as text, without its files or the rules a bot works by.
    if (resumesNatively !== true) {
      const rules = yield* inputs.forRun({ threadId: thread.id, runId: work.runId });
      yield* inputs.put({
        messageId,
        taskId: work.taskId ?? BotTaskId.make(messageId),
        phase: "execute",
        renderedInput:
          rules === undefined
            ? LIMIT_SWITCH_PROMPT
            : rules.endsWith(LIMIT_SWITCH_PROMPT)
              ? rules
              : `${rules}\n\n${LIMIT_SWITCH_PROMPT}`,
      });
    }
    yield* threads.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`limit-pool-resume:${identity}`),
      messageId,
      threadId: thread.id,
      usageLimitContinuationOfRunId: work.runId,
      modelSelection: to,
      text: "Continue where you left off.",
      attachments: resumesNatively === true ? [] : (work.message?.attachments ?? []),
      dispatchMode: { type: "start_immediately" },
      createdBy: "agent",
      creationSource: "server",
    });
    return { type: "dispatched" } satisfies FailoverResult;
  });

  /** Whether a thread goes on by itself: right after its failure, or while it waits for room. */
  const goesOnByItself = (
    thread: ProjectionStore.ProjectionLimitRecoveryCandidate,
    preferences: ServerSettingsValue,
    nowMs: number,
  ) =>
    preferences.fallbackToAvailableAccounts &&
    // A bot's dispatcher asks only while it waits for the task, so that one is never old work.
    (thread.continuedBy === "bot" ||
      thread.limitRecovery?.runId === thread.latestRunId ||
      nowMs - failedAtMs(thread) < FALLBACK_WINDOW_MS);

  /** Where no pool of the user's has room, any other account of theirs may. */
  const moveToAvailableAccount = Effect.fn("UsageLimitRecoveryWorker.moveToAvailableAccount")(
    function* (
      thread: ProjectionStore.ProjectionLimitRecoveryCandidate,
      preferences: ServerSettingsValue,
      work: LimitedWork,
      otherwise: FailoverResult,
    ) {
      const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
      const { message, resetAtMs, selection } = work;
      if (
        !goesOnByItself(thread, preferences, nowMs) ||
        // Another model picked since then is the user's own way on.
        thread.modelSelection?.model !== selection.model ||
        // Only the provider it was typed for knows its command.
        (message !== undefined &&
          isSlashCommandMessage(message) &&
          (yield* inputs.forMessage(message.id)) === undefined)
      )
        return otherwise;
      // A few minutes on the same account beat handing the conversation over.
      if (
        resetAtMs !== undefined &&
        resetAtMs > failedAtMs(thread) &&
        resetAtMs - nowMs <= ProjectionStore.RPM_RATE_LIMIT_WINDOW_MS &&
        // Refused once more after such a wait, it asks another account.
        thread.previousFailoverInstances?.includes(selection.instanceId) !== true
      )
        return waitsUntil(resetAtMs);
      const to = availableAccountSelection({
        providers: yield* providerRegistry.getProviders,
        now: nowMs,
        settings: preferences,
        projectId: thread.projectId ?? null,
        selection,
        fallbackSelection: preferences.fallbackModelSelection,
        // An account that refused another thread a while ago refuses this one as well.
        triedInstances: [
          ...(thread.previousFailoverInstances ?? []),
          ...(yield* pools.restingWithRoom ?? Effect.succeed([])),
        ],
      });
      return to === null
        ? waitsUntil(Math.min(resetAtMs ?? Infinity, nowMs + RECHECK_MS))
        : yield* continueOn(thread, work, to);
    },
  );

  const attemptFailover = Effect.fn("UsageLimitRecoveryWorker.attemptFailover")(function* (
    thread: ProjectionStore.ProjectionLimitRecoveryCandidate,
    preferences: ServerSettingsValue,
    taskId: BotTaskId | undefined,
  ) {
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
      return stays;
    }
    const pool = poolId === undefined ? undefined : preferences.providerPools[poolId];
    if (poolId !== undefined && (pool?.enabled !== true || pool.autoFailover !== true)) {
      return stays;
    }
    const parsedResetAtMs =
      thread.usageLimitResetAt == null ? Number.NaN : Date.parse(thread.usageLimitResetAt);
    const providerResetAtMs = Number.isFinite(parsedResetAtMs) ? parsedResetAtMs : undefined;
    // A snoozed thread refuses the continuation, and its command id would then be used up.
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    const snoozedUntilMs =
      thread.snoozedUntil == null ? 0 : DateTime.toEpochMillis(thread.snoozedUntil);
    if (snoozedUntilMs > nowMs) return waitsUntil(snoozedUntilMs);

    const messageId = thread.workMessageId;
    const work: LimitedWork = {
      runId: thread.latestRunId,
      message:
        messageId === undefined
          ? undefined
          : (yield* projections.getMessagesById(thread.id, [messageId])).get(messageId),
      selection: { ...latestRunModelSelection, instanceId: currentInstanceId },
      resetAtMs: providerResetAtMs,
      taskId,
    };
    const chains = preferences.providerFailoverChains;
    if (
      poolId === undefined &&
      modelSelection.chainId === undefined &&
      !Object.values(chains).some(
        (chain) => chain.hops[0]?.instanceId === modelSelection.instanceId,
      )
    ) {
      return yield* moveToAvailableAccount(thread, preferences, work, stays);
    }

    // Ingestion normally reports this already; reporting here as well makes the
    // re-resolution deterministic even when recovery starts from a rebuilt event log.
    if (
      providerResetAtMs === undefined ||
      providerResetAtMs - nowMs <= ProjectionStore.RPM_RATE_LIMIT_WINDOW_MS
    ) {
      yield* pools.reportRpmLimit({
        instanceId: currentInstanceId,
        ...(providerResetAtMs !== undefined ? { untilMs: providerResetAtMs } : {}),
      });
    } else {
      yield* pools.reportUsageLimit({
        instanceId: currentInstanceId,
        resetAtMs: providerResetAtMs,
      });
    }
    const alreadyFailed = (id: ProviderInstanceId) =>
      thread.previousFailoverInstances?.includes(id) === true;
    const resolvePool = (targetPoolId: ProviderPoolId) =>
      pools.resolveInstance({ poolId: targetPoolId, threadId: thread.id }).pipe(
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
    if (resolution.type === "unavailable") return stays;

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
        const targetPool = preferences.providerPools[hop.poolId];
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
      if (adapters.getMetadata === undefined) {
        return { type: "unavailable", hopIndex, nextAvailableAtMs: null };
      }
      const metadata = yield* Effect.option(adapters.getMetadata(hop.instanceId));
      if (Option.isNone(metadata) || !metadata.value.enabled) {
        return { type: "unavailable", hopIndex, nextAvailableAtMs: null };
      }
      // Direct hops do not participate in the pool daemon's cooldown ledger.
      // Use the registry's freshest usage snapshot as a best-effort recovery
      // estimate so an obviously exhausted account does not receive a costly
      // handoff merely to fail again. Unknown windows stay eligible.
      const snapshot = (yield* providerRegistry.getProviders).find(
        (provider) => provider.instanceId === hop.instanceId,
      );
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
    if (decision.type === "switch") {
      return yield* continueOn(thread, work, decision.targetModelSelection);
    }
    const otherwise = decision.type === "none" ? stays : waitsUntil(decision.waitUntilMs);
    // A chain is the user's own full list of where to go.
    return chainEntry === undefined
      ? yield* moveToAvailableAccount(thread, preferences, work, otherwise)
      : otherwise;
  });

  /** Moves a limited thread on; reset-wait remains the caller's existing path. */
  const failover = (
    thread: ProjectionStore.ProjectionLimitRecoveryCandidate,
    preferences: ServerSettingsValue,
    taskId?: BotTaskId,
  ) =>
    attemptFailover(thread, preferences, taskId).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("orchestration-v2.limit-recovery.failover-failed", {
          threadId: thread.id,
          cause,
        }).pipe(
          Effect.andThen(DateTime.now),
          Effect.map((now) => waitsUntil(DateTime.toEpochMillis(now) + RECHECK_MS)),
        ),
      ),
    );

  const readCandidates = (
    now: DateTime.Utc,
    preferences: ServerSettingsValue,
    threadId?: ThreadId,
  ) =>
    projections.getLimitRecoveryCandidates({
      now,
      autoResume: preferences.autoResumeLimitedThreads,
      snooze: preferences.snoozeLimitedThreads,
      ...(preferences.fallbackToAvailableAccounts
        ? {
            // As in goesOnByItself: a bot's dispatcher still waits for its task.
            fallbackSince:
              threadId === undefined
                ? DateTime.subtract(now, { milliseconds: FALLBACK_WINDOW_MS })
                : DateTime.makeUnsafe(0),
          }
        : {}),
      ...(threadId === undefined ? {} : { threadId }),
    });

  /** Moves one thread on, or plans when it goes on. */
  const advance = Effect.fnUntraced(function* (
    thread: ProjectionStore.ProjectionLimitRecoveryCandidate,
    preferences: ServerSettingsValue,
    nowMs: number,
    taskId?: BotTaskId,
  ) {
    // Whoever waits for a bot's task moves it on.
    const moved =
      thread.continuedBy === "bot" && taskId === undefined
        ? stays
        : yield* failover(thread, preferences, taskId);
    if (moved.type === "dispatched") return { acted: true, waitUntilMs: Infinity };
    const waits = moved.type === "wait";
    const waitUntilMs = waits ? moved.waitUntilMs : Infinity;
    const command =
      limitRecoveryCommand(
        thread,
        preferences.autoResumeLimitedThreads ||
          // With every account full, the first one that has room again goes on. A swarm wakes its
          // members itself.
          (waits &&
            thread.continuedBy !== "swarm" &&
            (taskId !== undefined || goesOnByItself(thread, preferences, nowMs))),
        nowMs,
        // Nobody looks for a bot's work among snoozed threads, and a snoozed one does not move.
        preferences.snoozeLimitedThreads && thread.continuedBy !== "bot",
      ) ?? (waits && taskId !== undefined ? retryCommand(thread, nowMs) : null);
    if (command === null) return { acted: false, waitUntilMs };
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
    return { acted: true, waitUntilMs };
  });

  /** Ends once something happened to the thread that can change how it goes on, such as Stop. */
  const changed = (threadId: ThreadId, afterSequence: number) =>
    orchestrator.streamStoredEventsFrom({ threadId, afterSequence }).pipe(
      Stream.filter(({ event }) => affectsLimitRecovery(event)),
      Stream.take(1),
      Stream.runDrain,
      Effect.catchCause(() => Effect.never),
    );

  const continuation: UsageLimitRecovery["Service"]["continuation"] = Effect.fn(
    "UsageLimitRecoveryWorker.continuation",
  )(function* ({ runId, taskId, threadId, whileWaiting = Effect.never }) {
    let actions = 0;
    while (true) {
      const sequence = yield* orchestrator.getThreadEventSequence(threadId);
      const now = yield* DateTime.now;
      const nowMs = DateTime.toEpochMillis(now);
      const preferences = yield* settings.getSettings;
      const candidate = (yield* readCandidates(now, preferences, threadId)).find(
        ({ latestRunId }) => latestRunId === runId,
      );
      // Read last: the sweep can move the thread on at any time, which also makes it no candidate.
      const { runs, thread } = yield* projections.getThreadRecords(threadId, ["runs"]);
      const next = usageLimitContinuation(runs, runId);
      if (next !== undefined) return next.id;
      const recovery = thread.limitRecovery;
      const resumesAtReset =
        recovery?.runId === runId &&
        recovery.autoResume &&
        latestExecutedRun(runs)?.id === runId &&
        thread.archivedAt === null &&
        thread.deletedAt === null &&
        thread.settledOverride !== "settled";
      const { acted, waitUntilMs } =
        candidate === undefined
          ? { acted: false, waitUntilMs: Infinity }
          : yield* advance(candidate, preferences, nowMs, taskId);
      if (acted) {
        yield* Effect.sleep(Math.min(ACTED_RECHECK_MS * 2 ** actions++, RECHECK_MS));
        continue;
      }
      if (!resumesAtReset && waitUntilMs === Infinity) return undefined;
      const waits = [waitUntilMs, resumesAtReset ? Date.parse(recovery.resetAt) : Infinity];
      const pauseMs = Math.min(...waits.map((ms) => ms - nowMs).filter((ms) => ms > 0), RECHECK_MS);
      const isOver = yield* changed(threadId, sequence).pipe(
        Effect.timeoutOption(pauseMs),
        Effect.as(false),
        Effect.raceFirst(Effect.as(whileWaiting, true)),
      );
      if (isOver) return undefined;
    }
  });

  yield* forkParked(
    Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
      affectsLimitRecovery(event) ? due.invalidate : Effect.void,
    ),
  );
  yield* forkParked(Stream.runForEach(settings.streamChanges, () => due.invalidate));
  const sweep = Effect.fn("UsageLimitRecoveryWorker.sweep", { attributes: routineSpan })(
    function* () {
      const now = yield* DateTime.now;
      const nowMs = DateTime.toEpochMillis(now);
      if (yield* due.isIdle(nowMs)) return;
      const readVersion = yield* due.version;
      const preferences = yield* settings.getSettings;
      const candidates = yield* readCandidates(now, preferences);
      let acted = false;
      let earliestWaitAtMs = Infinity;
      for (const thread of candidates) {
        const advanced = yield* advance(thread, preferences, nowMs);
        acted ||= advanced.acted;
        earliestWaitAtMs = Math.min(earliestWaitAtMs, advanced.waitUntilMs);
      }
      // A sweep that acted, or failed to, re-checks on the next tick.
      if (acted) return;
      const wakeAt = yield* projections.getLimitRecoveryWakeAt(now);
      yield* due.record(readVersion, Math.min(wakeAt ?? Infinity, earliestWaitAtMs), nowMs);
    },
  );
  const scheduler = yield* Scheduler.Scheduler;
  yield* scheduler.register("usage-limit-recovery", sweep());
  return UsageLimitRecovery.of({ continuation });
});

export const layer = Layer.effect(UsageLimitRecovery, make);
