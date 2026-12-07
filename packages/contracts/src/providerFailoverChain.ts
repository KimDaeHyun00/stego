import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";
import { ProviderPoolId } from "./providerPool.ts";

const CHAIN_SLUG_MAX_CHARS = 64;
const CHAIN_SLUG_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]*$/;

const slugSchema = TrimmedNonEmptyString.check(
  Schema.isMaxLength(CHAIN_SLUG_MAX_CHARS),
  Schema.isPattern(CHAIN_SLUG_PATTERN),
);

export const ProviderFailoverChainId = slugSchema.pipe(Schema.brand("ProviderFailoverChainId"));
export type ProviderFailoverChainId = typeof ProviderFailoverChainId.Type;
export const isProviderFailoverChainId = Schema.is(ProviderFailoverChainId);

/**
 * One link in a cross-provider failover chain. Exactly one target is set: a
 * pool resolves through the pool daemon first, while an instance is a direct
 * provider-account target. `model` overrides the target provider's default.
 */
export const ProviderFailoverChainHop = Schema.Struct({
  poolId: Schema.optionalKey(ProviderPoolId),
  instanceId: Schema.optionalKey(ProviderInstanceId),
  model: Schema.optionalKey(TrimmedNonEmptyString),
}).check(
  Schema.makeFilter(
    (hop) =>
      (hop.poolId === undefined) !== (hop.instanceId === undefined) ||
      "A failover chain hop needs exactly one of poolId or instanceId.",
  ),
);
export type ProviderFailoverChainHop = typeof ProviderFailoverChainHop.Type;

/**
 * Ordered provider fallback intent. The first hop is the primary route; later
 * hops are tried only after the current hop is exhausted. Runtime chain state
 * lives on the thread's model selection, never in this settings document.
 */
export const ProviderFailoverChainConfig = Schema.Struct({
  displayName: Schema.optional(TrimmedNonEmptyString),
  hops: Schema.Array(ProviderFailoverChainHop).check(Schema.isMinLength(1)),
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  /** Reserved for recovery-driven return-to-preferred behavior; off by default. */
  returnToPreferred: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
});
export type ProviderFailoverChainConfig = typeof ProviderFailoverChainConfig.Type;

export const ProviderFailoverChainConfigMap = Schema.Record(
  ProviderFailoverChainId,
  ProviderFailoverChainConfig,
);
export type ProviderFailoverChainConfigMap = typeof ProviderFailoverChainConfigMap.Type;
