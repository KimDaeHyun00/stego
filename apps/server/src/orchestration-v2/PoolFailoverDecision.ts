import type {
  ModelSelection,
  OrchestrationV2ProviderFailureClass,
  ProviderDriverKind,
  ProviderFailoverChainHop,
  ProviderInstanceId,
  ProviderPoolId,
  ProviderFailoverChainId,
} from "@stego-dev/contracts";

/**
 * The pool daemon answer, reduced to the facts a recovery decision needs. The
 * worker performs the daemon call; this function stays synchronous and unit-testable.
 */
export type PoolFailoverResolution =
  | {
      readonly type: "resolved";
      readonly instanceId: ProviderInstanceId;
    }
  | {
      readonly type: "exhausted";
      readonly nextAvailableAtMs: number | null;
    };

/** A chain hop the worker already probed, in chain order and stopping at the first hit. */
export type ProviderFailoverChainHopResolution =
  | {
      readonly type: "resolved";
      readonly hopIndex: number;
      readonly instanceId: ProviderInstanceId;
      readonly driver: ProviderDriverKind;
      readonly model: string;
      readonly poolId?: ProviderPoolId | undefined;
    }
  | {
      readonly type: "unavailable";
      readonly hopIndex: number;
      readonly nextAvailableAtMs: number | null;
    };

export interface PoolFailoverChainEvaluation {
  readonly chainId: ProviderFailoverChainId;
  readonly enabled: boolean;
  readonly currentHopIndex: number;
  readonly hops: ReadonlyArray<ProviderFailoverChainHop>;
  readonly resolutions: ReadonlyArray<ProviderFailoverChainHopResolution>;
}

export type PoolFailoverDecision =
  | {
      readonly type: "switch";
      readonly transition: "restart_and_resume" | "create_with_handoff";
      readonly targetModelSelection: ModelSelection;
    }
  | {
      readonly type: "reset_wait";
      readonly waitUntilMs: number;
      readonly waitSource: "provider_reset" | "pool_availability" | "chain_availability";
    }
  | {
      readonly type: "none";
      readonly reason:
        | "not_usage_limit"
        | "no_pool"
        | "auto_failover_disabled"
        | "missing_provider_reset";
    };

const targetKey = (hop: ProviderFailoverChainHop): string | null => {
  if (hop.poolId !== undefined && hop.instanceId === undefined) return `pool:${hop.poolId}`;
  if (hop.instanceId !== undefined && hop.poolId === undefined) {
    return `instance:${hop.instanceId}`;
  }
  return null;
};

/**
 * Later hops the chain may still try for this thread. The cursor only moves
 * forward; a repeated target, an invalid hop, and the just-limited concrete
 * account are skipped so a cyclic chain cannot route the thread back into the
 * same exhaustion loop.
 */
export function failoverChainCandidateIndexes(input: {
  readonly hops: ReadonlyArray<ProviderFailoverChainHop>;
  readonly currentHopIndex: number;
  readonly currentInstanceId: ProviderInstanceId;
}): ReadonlyArray<number> {
  if (
    !Number.isInteger(input.currentHopIndex) ||
    input.currentHopIndex < 0 ||
    input.currentHopIndex >= input.hops.length
  ) {
    return [];
  }
  const seen = new Set<string>();
  for (const hop of input.hops.slice(0, input.currentHopIndex + 1)) {
    const key = targetKey(hop);
    if (key !== null) seen.add(key);
  }
  const indexes: number[] = [];
  for (let index = input.currentHopIndex + 1; index < input.hops.length; index += 1) {
    const hop = input.hops[index]!;
    const key = targetKey(hop);
    if (key === null || seen.has(key)) continue;
    seen.add(key);
    if (hop.instanceId === input.currentInstanceId) continue;
    indexes.push(index);
  }
  return indexes;
}

const resolutionMatchesHop = (
  hop: ProviderFailoverChainHop,
  resolution: Extract<ProviderFailoverChainHopResolution, { readonly type: "resolved" }>,
): boolean =>
  (hop.poolId !== undefined && resolution.poolId === hop.poolId) ||
  (hop.instanceId !== undefined &&
    resolution.poolId === undefined &&
    resolution.instanceId === hop.instanceId);

/**
 * Decides what a usage-limited pooled or chained thread should do before
 * falling back to the historical provider-reset wait. The worker resolves the
 * current pool and probes chain hops lazily (selection mutates pool affinity);
 * this pure function owns ordering, loop prevention, and target-selection shape.
 */
export function decidePoolFailover(input: {
  readonly failureClass: OrchestrationV2ProviderFailureClass;
  readonly modelSelection: ModelSelection;
  readonly poolId: ProviderPoolId | undefined;
  readonly autoFailover: boolean;
  readonly currentInstanceId: ProviderInstanceId;
  readonly providerResetAtMs: number | undefined;
  readonly resolution: PoolFailoverResolution;
  /** Undefined means the registry could not prove either outcome; a handoff is the safe shape. */
  readonly continuationKeyMatches: boolean | undefined;
  readonly chain?: PoolFailoverChainEvaluation | undefined;
}): PoolFailoverDecision {
  if (input.failureClass !== "usage_limit") return { type: "none", reason: "not_usage_limit" };
  if (input.poolId === undefined && input.chain === undefined) {
    return { type: "none", reason: "no_pool" };
  }
  if (input.poolId !== undefined && !input.autoFailover) {
    return { type: "none", reason: "auto_failover_disabled" };
  }

  if (
    input.resolution.type === "resolved" &&
    input.resolution.instanceId !== input.currentInstanceId
  ) {
    return {
      type: "switch",
      transition:
        input.continuationKeyMatches === true ? "restart_and_resume" : "create_with_handoff",
      targetModelSelection: {
        ...input.modelSelection,
        instanceId: input.resolution.instanceId,
        ...(input.chain?.enabled === true
          ? { chainId: input.chain.chainId, chainHopIndex: input.chain.currentHopIndex }
          : {}),
      },
    };
  }

  const currentPoolNextAvailableAtMs =
    input.resolution.type === "exhausted" ? input.resolution.nextAvailableAtMs : null;
  const chainWaits: Array<number> = [];

  if (input.chain?.enabled === true) {
    const candidateIndexes = failoverChainCandidateIndexes({
      hops: input.chain.hops,
      currentHopIndex: input.chain.currentHopIndex,
      currentInstanceId: input.currentInstanceId,
    });
    const resolutionsByIndex = new Map(
      input.chain.resolutions.map((resolution) => [resolution.hopIndex, resolution] as const),
    );
    for (const hopIndex of candidateIndexes) {
      const resolution = resolutionsByIndex.get(hopIndex);
      if (resolution?.type === "unavailable") {
        if (resolution.nextAvailableAtMs !== null) chainWaits.push(resolution.nextAvailableAtMs);
        continue;
      }
      if (resolution?.type !== "resolved") continue;
      const hop = input.chain.hops[hopIndex];
      if (
        hop === undefined ||
        resolution.instanceId === input.currentInstanceId ||
        !resolutionMatchesHop(hop, resolution)
      ) {
        continue;
      }
      return {
        type: "switch",
        // Cross-provider continuation keys never match. Even a same-driver chain
        // hop takes the handoff shape: it is a new routing link, not an in-pool resume.
        transition: "create_with_handoff",
        targetModelSelection: {
          instanceId: resolution.instanceId,
          model: resolution.model,
          ...(resolution.poolId !== undefined ? { poolId: resolution.poolId } : {}),
          chainId: input.chain.chainId,
          chainHopIndex: hopIndex,
        },
      };
    }
  }

  let waitUntilMs: number | undefined =
    input.providerResetAtMs !== undefined && Number.isFinite(input.providerResetAtMs)
      ? input.providerResetAtMs
      : undefined;
  let waitSource: Extract<PoolFailoverDecision, { readonly type: "reset_wait" }>["waitSource"] =
    "provider_reset";
  if (
    currentPoolNextAvailableAtMs !== null &&
    Number.isFinite(currentPoolNextAvailableAtMs) &&
    (waitUntilMs === undefined || currentPoolNextAvailableAtMs < waitUntilMs)
  ) {
    waitUntilMs = currentPoolNextAvailableAtMs;
    waitSource = "pool_availability";
  }
  for (const chainWait of chainWaits) {
    if (!Number.isFinite(chainWait)) continue;
    if (waitUntilMs !== undefined && chainWait >= waitUntilMs) continue;
    waitUntilMs = chainWait;
    waitSource = "chain_availability";
  }
  if (waitUntilMs === undefined) {
    return { type: "none", reason: "missing_provider_reset" };
  }
  return { type: "reset_wait", waitUntilMs, waitSource };
}
