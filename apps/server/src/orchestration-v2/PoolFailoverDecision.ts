import type {
  ModelSelection,
  OrchestrationV2ProviderFailureClass,
  ProviderInstanceId,
  ProviderPoolId,
} from "@t3tools/contracts";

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

export type PoolFailoverDecision =
  | {
      readonly type: "switch";
      readonly transition: "restart_and_resume" | "create_with_handoff";
      readonly targetModelSelection: ModelSelection;
    }
  | {
      readonly type: "reset_wait";
      readonly waitUntilMs: number;
      readonly waitSource: "provider_reset" | "pool_availability";
    }
  | {
      readonly type: "none";
      readonly reason:
        | "not_usage_limit"
        | "no_pool"
        | "auto_failover_disabled"
        | "missing_provider_reset";
    };

const earlierWait = (input: {
  readonly providerResetAtMs: number;
  readonly poolNextAvailableAtMs: number | null;
}): Pick<
  Extract<PoolFailoverDecision, { readonly type: "reset_wait" }>,
  "waitUntilMs" | "waitSource"
> =>
  input.poolNextAvailableAtMs !== null && input.poolNextAvailableAtMs < input.providerResetAtMs
    ? { waitUntilMs: input.poolNextAvailableAtMs, waitSource: "pool_availability" }
    : { waitUntilMs: input.providerResetAtMs, waitSource: "provider_reset" };

/**
 * Decides what a usage-limited pooled thread should do before falling back to
 * the historical provider-reset wait. Cross-provider chaining plugs in beside
 * the in-pool resolution step later; dispatch side effects deliberately stay
 * outside this function.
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
}): PoolFailoverDecision {
  if (input.failureClass !== "usage_limit") return { type: "none", reason: "not_usage_limit" };
  if (input.poolId === undefined) return { type: "none", reason: "no_pool" };
  if (!input.autoFailover) return { type: "none", reason: "auto_failover_disabled" };
  if (input.providerResetAtMs === undefined) {
    return { type: "none", reason: "missing_provider_reset" };
  }

  if (input.resolution.type === "exhausted") {
    return {
      type: "reset_wait",
      ...earlierWait({
        providerResetAtMs: input.providerResetAtMs,
        poolNextAvailableAtMs: input.resolution.nextAvailableAtMs,
      }),
    };
  }

  if (input.resolution.instanceId === input.currentInstanceId) {
    // The daemon kept the limited affinity member. For this attempt that is
    // equivalent to exhaustion; the provider reset remains the only clock we
    // can trust because the daemon does not report a second-best member here.
    return {
      type: "reset_wait",
      waitUntilMs: input.providerResetAtMs,
      waitSource: "provider_reset",
    };
  }

  return {
    type: "switch",
    transition:
      input.continuationKeyMatches === true ? "restart_and_resume" : "create_with_handoff",
    targetModelSelection: {
      ...input.modelSelection,
      instanceId: input.resolution.instanceId,
    },
  };
}
