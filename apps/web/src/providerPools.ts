import {
  defaultInstanceIdForDriver,
  isUnconfiguredDefaultInstanceEnabled,
  PROVIDER_DISPLAY_NAMES,
  ProviderPoolId,
  resolveProviderInstanceEnabled,
  type PoolMemberState,
  type ProviderDriverKind,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
  type ProviderPoolConfig,
  type ProviderPoolState,
  type ProviderPoolStrategy,
  type ServerProvider,
} from "@stego-dev/contracts";
import {
  deriveAvailableInstanceId,
  deriveInstanceId,
} from "@stego-dev/client-runtime/provider-instance-ids";
import { MODEL_WINDOW_ID } from "@stego-dev/shared/usageLimits";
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

/** What an account is called among others of its provider. The usual login rarely has a name. */
export function providerAccountName(
  instanceId: ProviderInstanceId,
  instance: Pick<ProviderInstanceConfig, "displayName"> | undefined,
  driver: ProviderDriverKind,
  resolve: MessageResolver,
): string {
  const explicit = instance?.displayName?.trim();
  if (explicit) return explicit;
  if (instanceId === defaultInstanceIdForDriver(driver)) return resolve(msg("System default"));
  return (
    String(instanceId)
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .replace(/[_-]+/g, " ")
      .trim()
      .replace(/\b\w/g, (char) => char.toUpperCase()) || String(instanceId)
  );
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

/** Matches pool-core: the share of its limit where an account goes last in line. */
export const DEFAULT_POOL_THRESHOLD = 0.95;
/** Matches pool-core: how much of a limit one running turn weighs in a "least used" pick. */
const RUNNING_TURN_WEIGHT = 0.05;

/**
 * Where an account of a pool stands, as pool-core decides it (`select_with_model` in
 * crates/pool-core/src/engine.rs). Past the pool's limit it goes `last` in line but still takes
 * chats when nobody else can. Only a refusal from the provider puts it `out`.
 */
export type PoolStanding = "ready" | "last" | "out" | "off";

const BEST_FIRST = ["ready", "last", "out", "off"] as const satisfies ReadonlyArray<PoolStanding>;

export interface PoolMemberView {
  readonly instanceId: ProviderInstanceId;
  /** Missing while the daemon has not answered for this account. */
  readonly member: PoolMemberState | undefined;
  readonly standing: PoolStanding | null;
  /** When it is ready again. Null when it is, or when nobody can tell. */
  readonly backAtMs: number | null;
}

export interface PoolView {
  readonly members: ReadonlyArray<PoolMemberView>;
  /** How its best account stands. Null while that is not known. */
  readonly standing: PoolStanding | null;
  readonly ready: number;
  /**
   * The account the next new chat starts on. Null when nobody can take it, or when accounts take
   * turns: whose turn it is stays inside the engine.
   */
  readonly nextId: ProviderInstanceId | null;
  /** When the first account is back, while all of them are out. */
  readonly backAtMs: number | null;
}

const accountWindows = (member: PoolMemberState) =>
  // The server names a window that covers only some models after its id.
  member.windows.filter((window) => !MODEL_WINDOW_ID.test(window.kind));

const soonestReset = (windows: PoolMemberState["windows"]) =>
  Math.min(...windows.map((window) => window.resetAtMs ?? Infinity));

/** The server leaves out every other account before it hands a pool to the daemon. */
function canServe(
  instanceId: ProviderInstanceId,
  instance: ProviderInstanceConfig | undefined,
  driver: ProviderDriverKind,
): boolean {
  if (instance !== undefined) {
    return instance.driver === driver && resolveProviderInstanceEnabled(instance);
  }
  return (
    instanceId === defaultInstanceIdForDriver(driver) &&
    isUnconfiguredDefaultInstanceEnabled(instanceId)
  );
}

function memberStanding(member: PoolMemberState, threshold: number, now: number): PoolStanding {
  if (member.eligible) return "ready";
  if (member.cooldown !== undefined && member.cooldown.untilMs > now) return "out";
  return member.effectiveUsedFraction >= threshold ? "last" : "off";
}

function memberBackAtMs(
  member: PoolMemberState,
  standing: PoolStanding,
  threshold: number,
  now: number,
): number | null {
  let backAt = Infinity;
  if (standing === "out" && member.cooldown !== undefined) {
    const { kind, untilMs } = member.cooldown;
    // Asking again before a full limit renews only gets the next refusal.
    const full =
      kind === "quota" ? accountWindows(member).filter((window) => window.usedFraction >= 1) : [];
    backAt = Math.max(untilMs, ...full.map((window) => window.resetAtMs ?? 0));
  } else if (standing === "last") {
    const over = accountWindows(member).filter((window) => window.usedFraction >= threshold);
    backAt = Math.max(...over.map((window) => window.resetAtMs ?? Infinity));
  }
  return Number.isFinite(backAt) && backAt > now ? backAt : null;
}

/** Compares by the first pair that differs; `Infinity` stands for "unknown, so last". */
function compareRanks(left: ReadonlyArray<number>, right: ReadonlyArray<number>): number {
  for (const [index, value] of left.entries()) {
    if (value !== right[index]) return value < right[index]! ? -1 : 1;
  }
  return 0;
}

/** Weighs the accounts as `pick_by_policy` in crates/pool-core/src/engine.rs does. */
function nextMemberId(
  strategy: ProviderPoolStrategy,
  candidates: ReadonlyArray<PoolMemberState>,
  threshold: number,
): ProviderInstanceId | null {
  if (candidates.length < 2 || strategy === "priority") return candidates[0]?.instanceId ?? null;
  if (strategy === "roundRobin") return null;
  const rank = (member: PoolMemberState) => {
    const running = member.inFlight ?? 0;
    const windows = accountWindows(member);
    return strategy === "leastUsed"
      ? [
          member.effectiveUsedFraction + running * RUNNING_TURN_WEIGHT,
          running,
          soonestReset(windows),
        ]
      : [
          soonestReset(windows.filter((window) => window.usedFraction < threshold)),
          running,
          member.effectiveUsedFraction,
        ];
  };
  return candidates.toSorted(
    (left, right) =>
      compareRanks(rank(left), rank(right)) || (left.instanceId < right.instanceId ? -1 : 1),
  )[0]!.instanceId;
}

/** What a pool can do right now, account by account. */
export function readPool(
  pool: ProviderPoolConfig,
  state: ProviderPoolState | undefined,
  instances: Readonly<Record<string, ProviderInstanceConfig>>,
  now: number,
): PoolView {
  const threshold = pool.exhaustionThreshold ?? DEFAULT_POOL_THRESHOLD;
  // The daemon only runs pools that are on, so what it said about one that is off is old.
  const live = new Map(
    (pool.enabled ? (state?.members ?? []) : []).map((member) => [member.instanceId, member]),
  );
  const members = pool.memberInstanceIds.map((instanceId): PoolMemberView => {
    const member = live.get(instanceId);
    const standing = !canServe(instanceId, instances[instanceId as string], pool.driver)
      ? "off"
      : member === undefined
        ? null
        : memberStanding(member, threshold, now);
    const backAtMs =
      member === undefined || standing === null
        ? null
        : memberBackAtMs(member, standing, threshold, now);
    return { instanceId, member, standing, backAtMs };
  });
  const best =
    BEST_FIRST.find((standing) => members.some((member) => member.standing === standing)) ?? null;
  // An account nobody has heard of yet may still be ready.
  const standing =
    best === "ready" || members.every((member) => member.standing !== null) ? best : null;
  const waits = members.flatMap((member) =>
    member.standing === "out" && member.backAtMs !== null ? [member.backAtMs] : [],
  );
  return {
    members,
    standing,
    ready: members.filter((member) => member.standing === "ready").length,
    nextId:
      standing === "ready" || standing === "last"
        ? nextMemberId(
            pool.strategy,
            members.flatMap((view) =>
              view.standing === standing && view.member !== undefined ? [view.member] : [],
            ),
            threshold,
          )
        : null,
    backAtMs: standing === "out" && waits.length > 0 ? Math.min(...waits) : null,
  };
}

/**
 * When a chain can hand chats to one account again, by the server's own test for such a step
 * (`resolveChainHop` in UsageLimitRecoveryWorker.ts). Null while it can.
 */
export function accountFullUntilMs(
  provider: ServerProvider | undefined,
  now: number,
): number | null {
  const resets = (provider?.usageLimits?.windows ?? [])
    .filter((window) => window.usedPercent >= 100 && window.resetsAt !== undefined)
    .map((window) => Date.parse(window.resetsAt!))
    .filter((resetsAt) => resetsAt > now);
  return resets.length === 0 ? null : Math.min(...resets);
}
