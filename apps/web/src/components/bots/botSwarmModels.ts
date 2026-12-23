import type {
  Bot,
  ProviderDriverKind,
  ProviderFailoverChainConfig,
  ProviderInstanceConfig,
  ProviderInstanceId,
  ProviderPoolConfig,
  ProviderPoolId,
} from "@stego-dev/contracts";
import { formatModelSlugName } from "@stego-dev/shared/model";

import { poolDisplayName } from "~/providerPools";
import type { SwarmPlanModelView } from "./masterSwarm.logic";

export type SwarmPools = Readonly<Record<string, ProviderPoolConfig>>;
export type SwarmChains = Readonly<Record<string, ProviderFailoverChainConfig>>;

export function swarmPoolLabel(poolId: string, pools: SwarmPools): string {
  const pool = pools[poolId];
  return pool !== undefined ? poolDisplayName(poolId as ProviderPoolId, pool) : poolId;
}

export function swarmChainLabel(chainId: string, chains: SwarmChains): string {
  const displayName = chains[chainId]?.displayName?.trim();
  return displayName ? displayName : chainId;
}

/** Where work goes, from the widest choice to the model: chain, pool, model. */
export function swarmModelLabel(
  model:
    | Pick<SwarmPlanModelView, "model" | "poolId" | "chainId">
    | Bot["modelSelection"]
    | null
    | undefined,
  pools: SwarmPools,
  chains: SwarmChains,
): string | null {
  if (model === null || model === undefined) return null;
  return [
    ...(model.chainId === undefined ? [] : [swarmChainLabel(model.chainId, chains)]),
    ...(model.poolId === undefined ? [] : [swarmPoolLabel(model.poolId, pools)]),
    formatModelSlugName(model.model),
  ].join(" · ");
}

export interface SwarmWorkerAccount {
  readonly displayName: string;
  readonly driverKind: ProviderDriverKind;
  readonly accentColor?: string | undefined;
}

export function swarmWorkerAccount(
  instanceId: ProviderInstanceId,
  poolId: ProviderPoolId | undefined,
  instances: Readonly<Record<string, ProviderInstanceConfig>>,
  pools: SwarmPools,
): SwarmWorkerAccount {
  const instance = Object.hasOwn(instances, instanceId) ? instances[instanceId] : undefined;
  const poolDriver =
    poolId !== undefined && Object.hasOwn(pools, poolId) ? pools[poolId]?.driver : undefined;
  return {
    displayName: instance?.displayName?.trim() || String(instanceId),
    driverKind: instance?.driver ?? poolDriver ?? (instanceId as unknown as ProviderDriverKind),
    ...(instance?.accentColor !== undefined ? { accentColor: instance.accentColor } : {}),
  };
}
