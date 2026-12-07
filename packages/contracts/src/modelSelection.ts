import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";

import { NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProviderOptionSelections } from "./model.ts";
import { ProviderInstanceId } from "./providerInstance.ts";
import { ProviderPoolId } from "./providerPool.ts";
import { ProviderFailoverChainId } from "./providerFailoverChain.ts";

const ModelSelectionWire = Schema.Struct({
  instanceId: ProviderInstanceId,
  model: TrimmedNonEmptyString,
  options: Schema.optionalKey(ProviderOptionSelections),
  /**
   * The routing pool this selection resolves through, when the user picked one.
   * `instanceId` stays the concrete account the pool last resolved to; the server
   * re-resolves at dispatch while the pool intent survives on the thread.
   */
  poolId: Schema.optionalKey(ProviderPoolId),
  /** The failover chain this selection belongs to after a chain hop. */
  chainId: Schema.optionalKey(ProviderFailoverChainId),
  /** Zero-based chain hop currently serving the thread. */
  chainHopIndex: Schema.optionalKey(NonNegativeInt),
});

const ModelSelectionSource = Schema.Struct({
  provider: Schema.optional(Schema.Unknown),
  instanceId: Schema.optional(Schema.Unknown),
  model: Schema.Unknown,
  // Keep decoding array or object forms; advertised MCP JSON Schema uses the object map.
  options: Schema.optional(Schema.NullOr(ProviderOptionSelections)),
  poolId: Schema.optionalKey(ProviderPoolId),
  chainId: Schema.optionalKey(ProviderFailoverChainId),
  chainHopIndex: Schema.optionalKey(NonNegativeInt),
});

export const ModelSelection = ModelSelectionSource.pipe(
  Schema.decodeTo(
    ModelSelectionWire,
    SchemaTransformation.transform({
      decode: (raw) => {
        const instanceIdSource =
          raw.instanceId !== undefined
            ? raw.instanceId
            : typeof raw.provider === "string"
              ? raw.provider
              : undefined;
        const base: Record<string, unknown> = {
          instanceId: instanceIdSource,
          model: raw.model,
        };
        if (raw.options !== undefined && raw.options !== null) base.options = raw.options;
        if (raw.poolId !== undefined) base.poolId = raw.poolId;
        if (raw.chainId !== undefined) base.chainId = raw.chainId;
        if (raw.chainHopIndex !== undefined) base.chainHopIndex = raw.chainHopIndex;
        return base as typeof ModelSelectionWire.Encoded;
      },
      encode: (value) => {
        const base: Record<string, unknown> = {
          instanceId: value.instanceId,
          model: value.model,
        };
        if (value.options !== undefined) base.options = value.options;
        if (value.poolId !== undefined) base.poolId = value.poolId;
        if (value.chainId !== undefined) base.chainId = value.chainId;
        if (value.chainHopIndex !== undefined) base.chainHopIndex = value.chainHopIndex;
        return base as typeof ModelSelectionSource.Type;
      },
    }),
  ),
);
export type ModelSelection = typeof ModelSelection.Type;
