import {
  defaultInstanceIdForDriver,
  PROVIDER_DISPLAY_NAMES,
  ProviderPoolId,
  type PoolMemberState,
  type ProviderDriverKind,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
  type ProviderPoolConfig,
  type ProviderPoolState,
  type ProviderPoolStrategy,
} from "@t3tools/contracts";
import {
  deriveAvailableInstanceId,
  deriveInstanceId,
} from "@t3tools/client-runtime/provider-instance-ids";
import { msg } from "gt-react";
import type { MessageResolver } from "./i18n/messages";
import { isProviderInstancePickerReady, type ProviderInstanceEntry } from "./providerInstances";

// Keep in sync with the contract's pool slug rule (packages/contracts/src/providerPool.ts).
export const POOL_ID_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]*$/;
export const POOL_ID_MAX_CHARS = 64;

export function validatePoolId(
  id: string,
  existing: ReadonlySet<string>,
  resolve: MessageResolver,
): string | null {
  if (id.length === 0) return resolve(msg("Pool ID is required."));
  if (id.length > POOL_ID_MAX_CHARS) {
    return resolve(msg("Pool ID must be 64 characters or fewer."));
  }
  if (!POOL_ID_PATTERN.test(id)) {
    return resolve(
      msg("Pool ID must start with a letter and use only letters, digits, '-', or '_'."),
    );
  }
  if (existing.has(id)) return resolve(msg("A pool with this ID already exists."));
  return null;
}

/** Pool ids derive like instance ids, with a `_pool` fallback when the label carries no slug. */
export function derivePoolId(
  driver: ProviderDriverKind,
  label: string,
  existing: ReadonlySet<string>,
): string {
  return deriveAvailableInstanceId(
    (candidateLabel) => deriveInstanceId(driver, candidateLabel) || `${driver}_pool`,
    label,
    existing,
  );
}

export function poolDisplayName(
  poolId: ProviderPoolId,
  pool: Pick<ProviderPoolConfig, "displayName">,
): string {
  return pool.displayName?.trim() || poolId;
}

export function driverDisplayLabel(driver: ProviderDriverKind): string {
  return PROVIDER_DISPLAY_NAMES[driver] ?? String(driver);
}

export const POOL_STRATEGIES = [
  "leastUsed",
  "earliestReset",
  "roundRobin",
  "priority",
] as const satisfies ReadonlyArray<ProviderPoolStrategy>;

export function poolStrategyLabel(strategy: ProviderPoolStrategy, resolve: MessageResolver) {
  switch (strategy) {
    case "leastUsed":
      return resolve(msg("Least used"));
    case "earliestReset":
      return resolve(msg("Earliest reset"));
    case "roundRobin":
      return resolve(msg("Round robin"));
    case "priority":
      return resolve(msg("Priority order"));
  }
}

export function poolStrategyDescription(strategy: ProviderPoolStrategy, resolve: MessageResolver) {
  switch (strategy) {
    case "leastUsed":
      return resolve(msg("Start each thread on the account with the most quota left."));
    case "earliestReset":
      return resolve(msg("Spend the quota that renews soonest first."));
    case "roundRobin":
      return resolve(msg("Rotate through the accounts in turn."));
    case "priority":
      return resolve(msg("Use the first available account in member order."));
  }
}

/**
 * The account a pool pick stands in for before the server resolves it. The first member that is
 * ready in the picker wins; any picker-visible member is the fallback, because a pool whose
 * accounts are all disabled or uninstalled has no models to offer.
 */
export function resolvePoolRepresentativeInstance(
  memberInstanceIds: ReadonlyArray<ProviderInstanceId>,
  instanceEntries: ReadonlyArray<ProviderInstanceEntry>,
): ProviderInstanceId | null {
  const entryById = new Map(instanceEntries.map((entry) => [entry.instanceId, entry]));
  const entries = memberInstanceIds.map((instanceId) => ({
    instanceId,
    entry: entryById.get(instanceId),
  }));
  for (const { instanceId, entry } of entries) {
    if (entry && isProviderInstancePickerReady(entry)) return instanceId;
  }
  // A pool with no ready member can still point at an enabled, available account so the picker
  // can show that account's setup or retained catalog instead of silently disappearing.
  for (const { instanceId, entry } of entries) {
    if (entry && entry.enabled && entry.isAvailable) return instanceId;
  }
  return null;
}

/** Sidebar rows and model keys use this pseudo instance id for a pool target. */
export type PoolPickerKey = `pool:${string}`;

export function poolPickerKey(poolId: ProviderPoolId): PoolPickerKey {
  return `pool:${poolId}`;
}

export function parsePoolPickerKey(key: string): ProviderPoolId | null {
  if (!key.startsWith("pool:")) return null;
  const poolId = key.slice("pool:".length);
  return poolId.length <= POOL_ID_MAX_CHARS && POOL_ID_PATTERN.test(poolId)
    ? ProviderPoolId.make(poolId)
    : null;
}

/** A pool as the model picker offers it: one entry, routed through its representative account. */
export interface PoolPickerEntry {
  readonly poolId: ProviderPoolId;
  readonly driverKind: ProviderDriverKind;
  readonly displayName: string;
  readonly accentColor?: string | undefined;
  readonly memberInstanceIds: ReadonlyArray<ProviderInstanceId>;
  readonly representativeInstanceId: ProviderInstanceId;
}

export function derivePoolPickerEntries(input: {
  readonly pools: Readonly<Record<string, ProviderPoolConfig>>;
  readonly instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
}): ReadonlyArray<PoolPickerEntry> {
  const entries: PoolPickerEntry[] = [];
  for (const [rawPoolId, pool] of Object.entries(input.pools)) {
    if (!pool.enabled) continue;
    const poolId = ProviderPoolId.make(rawPoolId);
    const representativeInstanceId = resolvePoolRepresentativeInstance(
      pool.memberInstanceIds,
      input.instanceEntries.filter((entry) => entry.driverKind === pool.driver),
    );
    if (representativeInstanceId === null) continue;
    entries.push({
      poolId,
      driverKind: pool.driver,
      displayName: poolDisplayName(poolId, pool),
      ...(pool.accentColor !== undefined ? { accentColor: pool.accentColor } : {}),
      memberInstanceIds: pool.memberInstanceIds,
      representativeInstanceId,
    });
  }
  return entries;
}

/** Instances a quick-create pool would gather: the driver's default slot first, then customs. */
export function quickCreateMembers(
  driver: ProviderDriverKind,
  instances: Readonly<Record<string, ProviderInstanceConfig>>,
): ReadonlyArray<ProviderInstanceId> {
  const defaultId = defaultInstanceIdForDriver(driver);
  const members: ProviderInstanceId[] = [defaultId];
  for (const rawId of Object.keys(instances)) {
    const instanceId = rawId as ProviderInstanceId;
    if (instanceId === defaultId) continue;
    if (instances[rawId]?.driver !== driver) continue;
    members.push(instanceId);
  }
  return members;
}

/**
 * One-click creation applies while a driver has two or more accounts and no pool yet:
 * past that point the editor is the honest path, because a second pool is a deliberate shape.
 */
export function quickCreatableDrivers(input: {
  readonly pools: Readonly<Record<string, ProviderPoolConfig>>;
  readonly instances: Readonly<Record<string, ProviderInstanceConfig>>;
  readonly drivers: ReadonlyArray<ProviderDriverKind>;
}): ReadonlyArray<{
  readonly driver: ProviderDriverKind;
  readonly memberInstanceIds: ReadonlyArray<ProviderInstanceId>;
}> {
  const pooledDrivers = new Set<ProviderDriverKind>();
  for (const pool of Object.values(input.pools)) {
    pooledDrivers.add(pool.driver);
  }
  const out: Array<{
    driver: ProviderDriverKind;
    memberInstanceIds: ReadonlyArray<ProviderInstanceId>;
  }> = [];
  for (const driver of input.drivers) {
    if (pooledDrivers.has(driver)) continue;
    const memberInstanceIds = quickCreateMembers(driver, input.instances);
    if (memberInstanceIds.length < 2) continue;
    out.push({ driver, memberInstanceIds });
  }
  return out;
}

/** Live state of one pool, or null while the daemon has not answered for it. */
export function poolStateById(
  states: ReadonlyArray<ProviderPoolState> | null | undefined,
): ReadonlyMap<string, ProviderPoolState> {
  return new Map((states ?? []).map((state) => [state.poolId as string, state]));
}

export function poolMemberStateById(
  state: ProviderPoolState | undefined,
): ReadonlyMap<string, PoolMemberState> {
  return new Map((state?.members ?? []).map((member) => [member.instanceId as string, member]));
}

/** Members the daemon still knows, in pool order, with their live state where reported. */
export function poolMemberViews(
  pool: ProviderPoolConfig,
  state: ProviderPoolState | undefined,
): ReadonlyArray<{
  readonly instanceId: ProviderInstanceId;
  readonly member: PoolMemberState | undefined;
}> {
  const byId = poolMemberStateById(state);
  return pool.memberInstanceIds.map((instanceId) => ({
    instanceId,
    member: byId.get(instanceId as string),
  }));
}

export function poolAvailabilitySummary(
  pool: ProviderPoolConfig,
  state: ProviderPoolState | undefined,
): { readonly eligible: number; readonly total: number } | null {
  if (state === undefined) return null;
  const byId = poolMemberStateById(state);
  let eligible = 0;
  let total = 0;
  for (const instanceId of pool.memberInstanceIds) {
    const member = byId.get(instanceId as string);
    if (member === undefined) continue;
    total += 1;
    if (member.eligible) eligible += 1;
  }
  return { eligible, total };
}
