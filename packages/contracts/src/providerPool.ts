import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProviderDriverKind, ProviderInstanceId } from "./providerInstance.ts";

// Routing pools failover threads across provider accounts. They are not the
// usage page's visual pooling (`UsageLimitsPooled`), which only aggregates bars.
const POOL_SLUG_MAX_CHARS = 64;
const POOL_SLUG_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]*$/;

const slugSchema = TrimmedNonEmptyString.check(
  Schema.isMaxLength(POOL_SLUG_MAX_CHARS),
  Schema.isPattern(POOL_SLUG_PATTERN),
);

export const ProviderPoolId = slugSchema.pipe(Schema.brand("ProviderPoolId"));
export type ProviderPoolId = typeof ProviderPoolId.Type;

/** Account selection strategies, resolved by the Rust pool-core engine. */
export const ProviderPoolStrategy = Schema.Literals([
  "leastUsed",
  "earliestReset",
  "roundRobin",
  "priority",
]);
export type ProviderPoolStrategy = typeof ProviderPoolStrategy.Type;

/**
 * One routing pool over existing provider instances. Dynamic cooldown and
 * affinity state never lives here: it belongs to the pool daemon and its
 * server-persisted rehydration file, so settings stay a pure config document.
 */
export const ProviderPoolConfig = Schema.Struct({
  driver: ProviderDriverKind,
  displayName: Schema.optional(TrimmedNonEmptyString),
  accentColor: Schema.optional(TrimmedNonEmptyString),
  /** Member instance ids in user preference order (priority tiebreak/ordering). */
  memberInstanceIds: Schema.Array(ProviderInstanceId).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  strategy: ProviderPoolStrategy.pipe(
    Schema.withDecodingDefault(Effect.succeed("leastUsed" as const)),
  ),
  /** Automatically fail over to another member when the active one hits a quota wall. */
  autoFailover: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  /** Keep a thread on one account while it stays eligible (prompt-cache preservation). */
  stickyThread: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  /** Usage fraction at/above which a member counts as exhausted. 0.95 matches pool-core. */
  exhaustionThreshold: Schema.optionalKey(Schema.Number),
});
export type ProviderPoolConfig = typeof ProviderPoolConfig.Type;

export const ProviderPoolMutation = Schema.Union([
  Schema.Struct({
    operation: Schema.Literal("create"),
    poolId: ProviderPoolId,
    pool: ProviderPoolConfig,
  }),
  Schema.Struct({
    operation: Schema.Literal("upsert"),
    poolId: ProviderPoolId,
    pool: ProviderPoolConfig,
  }),
  Schema.Struct({
    operation: Schema.Literal("remove"),
    poolId: ProviderPoolId,
  }),
]);
export type ProviderPoolMutation = typeof ProviderPoolMutation.Type;

export const ProviderPoolConfigMap = Schema.Record(ProviderPoolId, ProviderPoolConfig);
export type ProviderPoolConfigMap = typeof ProviderPoolConfigMap.Type;

// Runtime state snapshots are the read model for UI; their source of truth is the daemon.
export const PoolMemberCooldown = Schema.Struct({
  kind: Schema.Literals(["rpm", "quota", "error"]),
  untilMs: Schema.Number,
  errorCount: Schema.optionalKey(Schema.Number),
});
export type PoolMemberCooldown = typeof PoolMemberCooldown.Type;

export const PoolMemberUsageWindow = Schema.Struct({
  kind: TrimmedNonEmptyString,
  usedFraction: Schema.Number,
  resetAtMs: Schema.optionalKey(Schema.Number),
});
export type PoolMemberUsageWindow = typeof PoolMemberUsageWindow.Type;

export const PoolMemberState = Schema.Struct({
  instanceId: ProviderInstanceId,
  eligible: Schema.Boolean,
  effectiveUsedFraction: Schema.Number,
  windows: Schema.Array(PoolMemberUsageWindow).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  cooldown: Schema.optionalKey(PoolMemberCooldown),
  inFlight: Schema.optionalKey(Schema.Number),
});
export type PoolMemberState = typeof PoolMemberState.Type;

/** Live pool runtime view consumed by settings UI, model picker, and usage surfaces. */
export const ProviderPoolState = Schema.Struct({
  poolId: ProviderPoolId,
  members: Schema.Array(PoolMemberState),
  /** Wall-clock ms when the next member becomes available if all are exhausted. */
  nextAvailableAtMs: Schema.optionalKey(Schema.Number),
});
export type ProviderPoolState = typeof ProviderPoolState.Type;

export const ProviderPoolStatesResult = Schema.Struct({
  pools: Schema.Array(ProviderPoolState),
});
export type ProviderPoolStatesResult = typeof ProviderPoolStatesResult.Type;

/** Why the daemon backing the pools cannot answer: not installed, or it stopped responding. */
export class ProviderPoolError extends Schema.TaggedError<ProviderPoolError>()(
  "ProviderPoolError",
  {
    detail: Schema.String,
  },
) {
  override get message(): string {
    return this.detail;
  }
}
