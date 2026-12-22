import { useAtomValue } from "@effect/atom-react";
import {
  DEFAULT_MODEL_BY_PROVIDER,
  type EnvironmentId,
  type ModelSelection,
  type ProjectId,
  ProviderFailoverChainId,
  type ProviderInstanceId,
  type ProviderPoolId,
} from "@stego-dev/contracts";
import { createModelSelection } from "@stego-dev/shared/model";

import { useEnvironmentSettings } from "~/hooks/useSettings";
import { getCustomModelOptionsByInstance } from "~/modelSelection";
import { providerInstanceEntriesFor, type ProviderInstanceEntry } from "~/providerInstances";
import { derivePoolPickerEntries, type PoolPickerEntry } from "~/providerPools";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "~/state/server";

export interface BotChainPick {
  readonly chainId: ProviderFailoverChainId;
  readonly displayName: string;
  /** Null when the first hop's target is missing, disabled or unavailable — still visible, never silently substituted. */
  readonly selection: ModelSelection | null;
}

/**
 * The bot model picker's full option surface: provider accounts, pools, and the first hop of each
 * failover chain. The chain first-hop resolution mirrors UsageLimitRecoveryWorker: a pool hop
 * resolves to its representative instance, an instance hop targets the account directly.
 */
export function useBotModelOptions(
  environmentId: EnvironmentId,
  projectId: ProjectId | null,
  value: ModelSelection | null,
) {
  const settings = useEnvironmentSettings(environmentId);
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const instanceEntries = providerInstanceEntriesFor(providers, settings, projectId);
  const activeInstanceId = value?.instanceId ?? instanceEntries[0]?.instanceId ?? null;
  const modelOptionsByInstance = getCustomModelOptionsByInstance(
    settings,
    providers,
    activeInstanceId,
    value?.model ?? null,
  );
  const poolEntries = derivePoolPickerEntries({ pools: settings.providerPools, instanceEntries });

  const chains: BotChainPick[] = [];
  for (const [rawId, chain] of Object.entries(settings.providerFailoverChains)) {
    if (!chain.enabled) continue;
    const chainId = ProviderFailoverChainId.make(rawId);
    const displayName = chain.displayName ?? rawId;
    const selection = resolveChainFirstHopSelection({
      chainId,
      hops: chain.hops,
      enabled: chain.enabled,
      poolEntries,
      instanceEntries,
    });
    chains.push({ chainId, displayName, selection });
  }

  const activeChain =
    value?.chainId !== undefined ? (chains.find((c) => c.chainId === value.chainId) ?? null) : null;
  // A chain that was deleted or disabled after the bot picked it stays visible by name so the
  // mismatch is resettable, never silently substituted.
  const missingChainName =
    value?.chainId !== undefined && activeChain === null ? value.chainId : null;
  const activePool =
    value?.poolId !== undefined
      ? (poolEntries.find((pool) => pool.poolId === value.poolId) ?? null)
      : null;

  return {
    settings,
    providers,
    instanceEntries,
    activeInstanceId,
    modelOptionsByInstance,
    poolEntries,
    activePool,
    chains,
    activeChain,
    missingChainName,
  };
}

export function resolveChainFirstHopSelection(input: {
  readonly chainId: ProviderFailoverChainId;
  readonly hops: ReadonlyArray<{
    readonly poolId?: ProviderPoolId | undefined;
    readonly instanceId?: ProviderInstanceId | undefined;
    readonly model?: string | undefined;
  }>;
  readonly enabled: boolean;
  readonly poolEntries: ReadonlyArray<PoolPickerEntry>;
  readonly instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
}): ModelSelection | null {
  const hop = input.hops[0];
  const pool = hop?.poolId ? input.poolEntries.find((p) => p.poolId === hop.poolId) : undefined;
  const instanceId = hop?.poolId ? pool?.representativeInstanceId : hop?.instanceId;
  const entry = input.instanceEntries.find(
    (e) => e.instanceId === instanceId && e.enabled && e.isAvailable,
  );
  if (!input.enabled || !hop || !entry) return null;
  const model = hop.model ?? DEFAULT_MODEL_BY_PROVIDER[entry.driverKind] ?? entry.models[0]?.slug;
  if (!model) return null;
  return createModelSelection(entry.instanceId, model, undefined, hop.poolId, {
    chainId: input.chainId,
    chainHopIndex: 0,
  });
}
