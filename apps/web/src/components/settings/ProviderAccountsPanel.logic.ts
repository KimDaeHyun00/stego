import {
  deriveAvailableInstanceId,
  deriveInstanceId,
} from "@stego-dev/client-runtime/provider-instance-ids";
import {
  DEFAULT_PROVIDER_HEALTH_REFRESH_INTERVAL,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderPoolId,
  defaultInstanceIdForDriver,
  resolveProviderInstanceEnabled,
  type ModelSelection,
  type OrchestrationV2ThreadShell,
  type ProviderInstanceConfig,
  type ProviderPoolConfig,
  type ServerProvider,
  type ServerProviderUsageWindow,
  type ThreadId,
  type UnifiedSettings,
} from "@stego-dev/contracts";
import {
  getBackgroundActivityPresetSettings,
  resolveServerBackgroundActivitySettings,
} from "@stego-dev/shared/backgroundActivitySettings";
import * as Duration from "effect/Duration";
import { msg } from "gt-react";

import { m } from "../../i18n/messages";
import { poolDisplayName } from "../../providerPools";
import { readCodexSetupMode } from "./CodexSetupSection.logic";
import { providerClients } from "./providerDriverMeta";
import { backgroundActivityOverrideSettings, durationToSeconds } from "./SettingsPanels.logic";

export const CLAUDE_DRIVER_KIND = ProviderDriverKind.make("claudeAgent");
export const CODEX_DRIVER_KIND = ProviderDriverKind.make("codex");
export const ANTIGRAVITY_DRIVER_KIND = ProviderDriverKind.make("antigravity");

export const ACCOUNT_PROVIDER_DRIVERS = [
  CLAUDE_DRIVER_KIND,
  CODEX_DRIVER_KIND,
  ANTIGRAVITY_DRIVER_KIND,
] as const;

export type AccountProviderDriver = (typeof ACCOUNT_PROVIDER_DRIVERS)[number];

const ACCOUNT_PROVIDER_DRIVER_SET: ReadonlySet<string> = new Set(ACCOUNT_PROVIDER_DRIVERS);

export interface AccountUsageWindowSummary {
  readonly id: string;
  readonly shortLabel: string;
  readonly label: string;
  readonly usedPercent: number;
  readonly remainingPercent: number;
  readonly resetsAt?: string | undefined;
}

export type AccountProfileKind = "system" | "isolated" | "chatgpt" | "custom";

export interface ProviderAccountCardModel {
  readonly instanceId: ProviderInstanceId;
  readonly driver: AccountProviderDriver;
  readonly isDefault: boolean;
  readonly explicitInstance: ProviderInstanceConfig | undefined;
  readonly liveProvider: ServerProvider | undefined;
  readonly enabled: boolean;
  readonly displayName: string | null;
  readonly email: string | null;
  readonly authTypeLabel: string | null;
  readonly organizationLabel: string | null;
  readonly profileKind: AccountProfileKind;
  readonly environmentBadge: string;
  readonly isActive: boolean;
  readonly isAuthenticated: boolean;
  readonly needsSignIn: boolean;
  readonly poolNames: ReadonlyArray<string>;
  readonly usageWindows: ReadonlyArray<AccountUsageWindowSummary>;
}

/** Whether an account can take chats, and if not, why. `unsure` is a sign-in nobody could confirm. */
export type AccountStanding = "ready" | "signedOut" | "off" | "missing" | "checking" | "unsure";

export function accountStanding({
  enabled,
  isAuthenticated,
  needsSignIn,
  liveProvider,
}: Pick<
  ProviderAccountCardModel,
  "enabled" | "isAuthenticated" | "needsSignIn" | "liveProvider"
>): AccountStanding {
  if (!enabled) return "off";
  if (isAuthenticated) return "ready";
  if (needsSignIn) return "signedOut";
  if (liveProvider === undefined) return "checking";
  return liveProvider.installed ? "unsure" : "missing";
}

/** Chats sent to one of these fail until somebody acts. */
export const isAccountBlocked = (standing: AccountStanding) =>
  standing === "signedOut" || standing === "off" || standing === "missing";

export interface DriverPoolSummary {
  readonly poolId: ProviderPoolId;
  readonly displayName: string;
  readonly memberCount: number;
}

export interface DriverAccountSectionView {
  readonly driver: AccountProviderDriver;
  readonly systemDefault: ProviderAccountCardModel;
  readonly managedAccounts: ReadonlyArray<ProviderAccountCardModel>;
  readonly totalAccountCount: number;
  readonly poolsForDriver: ReadonlyArray<DriverPoolSummary>;
  readonly pooledAccountCount: number;
  readonly canOpenFailoverPool: boolean;
}

export interface OtherProviderSummaryEntry {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly label: string;
  readonly enabled: boolean;
}

function readConfigObject(config: unknown): Record<string, unknown> {
  return config !== null && typeof config === "object" && !Array.isArray(config)
    ? { ...(config as Record<string, unknown>) }
    : {};
}

function readConfigString(config: unknown, key: string): string | null {
  const obj = readConfigObject(config);
  const value = obj[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

export function resolveEnvironmentPlatformLabel(
  platform: string | null | undefined,
  fallback: string,
): string {
  const normalized = platform?.trim().toLowerCase() ?? "";
  if (normalized === "win32" || normalized === "windows") return "Windows";
  if (normalized === "darwin" || normalized === "macos") return "macOS";
  if (normalized === "linux") return "Linux";
  return fallback;
}

function usageWindowShortLabel(window: ServerProviderUsageWindow): string {
  if (
    window.kind === "session" ||
    (window.windowDurationMins !== undefined &&
      window.windowDurationMins > 0 &&
      window.windowDurationMins <= 360) ||
    /(five_hour|5h|session)/i.test(window.id)
  ) {
    return "5h";
  }
  if (window.kind === "weekly" || /(seven_day|7d|weekly)/i.test(window.id)) {
    return "7d";
  }
  return window.label;
}

function usageWindowPriority(shortLabel: string): number {
  if (shortLabel === "5h") return 0;
  if (shortLabel === "7d") return 1;
  return 2;
}

export function extractUsageSummary(
  provider: ServerProvider | undefined,
  nowMs: number = Date.now(),
): ReadonlyArray<AccountUsageWindowSummary> {
  const windows = provider?.usageLimits?.windows ?? [];
  if (windows.length === 0) return [];
  const active = windows.filter((window) => {
    if (!window.resetsAt) return true;
    const resetsMs = Date.parse(window.resetsAt);
    return !Number.isFinite(resetsMs) || resetsMs > nowMs;
  });
  const candidates = active.length > 0 ? active : windows;
  const seenLabels = new Set<string>();
  return candidates
    .map((window) => {
      const shortLabel = usageWindowShortLabel(window);
      const usedPercent = Math.max(0, Math.min(100, Math.round(window.usedPercent)));
      return {
        id: window.id,
        shortLabel,
        label: window.label,
        usedPercent,
        remainingPercent: Math.max(0, Math.min(100, 100 - usedPercent)),
        ...(window.resetsAt ? { resetsAt: window.resetsAt } : {}),
      };
    })
    .toSorted(
      (left, right) => usageWindowPriority(left.shortLabel) - usageWindowPriority(right.shortLabel),
    )
    .filter((entry) => {
      if (seenLabels.has(entry.shortLabel)) return false;
      seenLabels.add(entry.shortLabel);
      return true;
    })
    .slice(0, 2);
}

function resolveAccountProfileKind(
  driver: AccountProviderDriver,
  isDefault: boolean,
  config: unknown,
): AccountProfileKind {
  if (isDefault) return "system";
  if (driver === CODEX_DRIVER_KIND && readCodexSetupMode(config) === "managed") {
    return "chatgpt";
  }
  const profileMode = readConfigString(config, "profileMode");
  if (profileMode === "isolated") return "isolated";
  if (driver === CLAUDE_DRIVER_KIND && readConfigString(config, "homePath") !== null) {
    return "isolated";
  }
  if (
    driver === CODEX_DRIVER_KIND &&
    (readConfigString(config, "shadowHomePath") !== null ||
      readConfigString(config, "homePath") !== null)
  ) {
    return "isolated";
  }
  if (driver === ANTIGRAVITY_DRIVER_KIND) return "isolated";
  return "custom";
}

export function buildDriverAccountSectionView(input: {
  readonly driver: AccountProviderDriver;
  readonly settings: Pick<
    UnifiedSettings,
    "providerInstances" | "providerPools" | "defaultModelSelection"
  >;
  readonly serverProviders: ReadonlyArray<ServerProvider>;
  readonly environmentPlatformLabel: string;
  readonly nowMs?: number;
}): DriverAccountSectionView {
  const { driver, settings, serverProviders, environmentPlatformLabel } = input;
  const nowMs = input.nowMs ?? Date.now();
  const defaultId = defaultInstanceIdForDriver(driver);
  const liveById = new Map(serverProviders.map((provider) => [provider.instanceId, provider]));

  const poolsForDriver: DriverPoolSummary[] = [];
  const poolNamesByInstanceId = new Map<string, string[]>();
  const pooledMemberIds = new Set<string>();
  for (const [rawPoolId, pool] of Object.entries(settings.providerPools ?? {})) {
    if (pool.driver !== driver) continue;
    const poolId = ProviderPoolId.make(rawPoolId);
    const name = poolDisplayName(poolId, pool);
    poolsForDriver.push({
      poolId,
      displayName: name,
      memberCount: pool.memberInstanceIds.length,
    });
    for (const memberId of pool.memberInstanceIds) {
      pooledMemberIds.add(String(memberId));
      const existing = poolNamesByInstanceId.get(String(memberId)) ?? [];
      existing.push(name);
      poolNamesByInstanceId.set(String(memberId), existing);
    }
  }

  const managedEntries: Array<[ProviderInstanceId, ProviderInstanceConfig | undefined]> = [];
  const seenManagedIds = new Set<string>();
  for (const [rawId, instance] of Object.entries(settings.providerInstances ?? {})) {
    if (instance.driver !== driver) continue;
    const instanceId = rawId as ProviderInstanceId;
    if (instanceId === defaultId) continue;
    seenManagedIds.add(String(instanceId));
    managedEntries.push([instanceId, instance]);
  }
  for (const provider of serverProviders) {
    if (provider.driver !== driver || provider.instanceId === defaultId) continue;
    if (seenManagedIds.has(String(provider.instanceId))) continue;
    seenManagedIds.add(String(provider.instanceId));
    managedEntries.push([provider.instanceId, undefined]);
  }

  const allDriverInstanceIds = new Set<string>([
    String(defaultId),
    ...managedEntries.map(([id]) => String(id)),
  ]);
  const defaultSelectionInstanceId = settings.defaultModelSelection?.instanceId;
  const driverMatchesDefaultSelection =
    defaultSelectionInstanceId !== undefined &&
    allDriverInstanceIds.has(String(defaultSelectionInstanceId));

  const toCardModel = (
    instanceId: ProviderInstanceId,
    explicitInstance: ProviderInstanceConfig | undefined,
    isDefault: boolean,
  ): ProviderAccountCardModel => {
    const liveProvider = liveById.get(instanceId);
    const enabled = resolveProviderInstanceEnabled(explicitInstance ?? { driver });
    const displayName =
      explicitInstance?.displayName?.trim() || liveProvider?.displayName?.trim() || null;
    const email = liveProvider?.auth.email?.trim() || null;
    const isAuthenticated = liveProvider?.auth.status === "authenticated";
    const needsSignIn =
      enabled &&
      liveProvider !== undefined &&
      liveProvider.installed &&
      liveProvider.auth.status === "unauthenticated";
    const isActive = driverMatchesDefaultSelection
      ? defaultSelectionInstanceId === instanceId
      : isDefault && enabled && isAuthenticated;
    const authTypeLabel =
      liveProvider?.auth.label?.trim() || liveProvider?.auth.type?.trim() || null;
    const organizationLabel = liveProvider?.auth.workspaceId?.trim() || null;

    return {
      instanceId,
      driver,
      isDefault,
      explicitInstance,
      liveProvider,
      enabled,
      displayName,
      email,
      authTypeLabel,
      organizationLabel,
      profileKind: resolveAccountProfileKind(driver, isDefault, explicitInstance?.config),
      environmentBadge: environmentPlatformLabel,
      isActive,
      isAuthenticated,
      needsSignIn,
      poolNames: poolNamesByInstanceId.get(String(instanceId)) ?? [],
      usageWindows: extractUsageSummary(liveProvider, nowMs),
    };
  };

  const systemDefault = toCardModel(defaultId, settings.providerInstances?.[defaultId], true);
  const managedAccounts = managedEntries.map(([instanceId, instance]) =>
    toCardModel(instanceId, instance, false),
  );
  const totalAccountCount = 1 + managedAccounts.length;

  return {
    driver,
    systemDefault,
    managedAccounts,
    totalAccountCount,
    poolsForDriver,
    pooledAccountCount: pooledMemberIds.size,
    canOpenFailoverPool: totalAccountCount >= 2,
  };
}

function normalizeSearchValue(value: string): string {
  return value.normalize("NFKC").toLowerCase().trim();
}

function accountCardSearchText(account: ProviderAccountCardModel): string {
  return [
    account.displayName,
    account.email,
    String(account.instanceId),
    account.authTypeLabel,
    account.organizationLabel,
    account.profileKind,
    account.environmentBadge,
    ...account.poolNames,
  ]
    .filter(Boolean)
    .join(" ");
}

export function filterAccountCards(
  accounts: ReadonlyArray<ProviderAccountCardModel>,
  query: string,
): ReadonlyArray<ProviderAccountCardModel> {
  const normalized = normalizeSearchValue(query);
  if (normalized.length === 0) return accounts;
  const tokens = normalized.split(/\s+/);
  return accounts.filter((account) => {
    const haystack = normalizeSearchValue(accountCardSearchText(account));
    return tokens.every((token) => haystack.includes(token));
  });
}

function defaultAccountLabelBase(driver: AccountProviderDriver): string {
  if (driver === CLAUDE_DRIVER_KIND) return m(msg("Claude Account"));
  if (driver === CODEX_DRIVER_KIND) return m(msg("Codex CLI"));
  return m(msg("Antigravity Account"));
}

function nextAccountDisplayName(
  driver: AccountProviderDriver,
  existingInstances: Readonly<Record<string, ProviderInstanceConfig>>,
  explicitDisplayName?: string,
): string {
  const trimmed = explicitDisplayName?.trim();
  if (trimmed) return trimmed;
  const existingForDriver = Object.entries(existingInstances).filter(
    ([id, instance]) =>
      instance.driver === driver && id !== String(defaultInstanceIdForDriver(driver)),
  );
  const existingNames = new Set(
    existingForDriver.map(([, instance]) => instance.displayName?.trim().toLowerCase() ?? ""),
  );
  const base = defaultAccountLabelBase(driver);
  let index = existingForDriver.length + 2;
  while (existingNames.has(`${base} ${index}`.toLowerCase())) {
    index += 1;
  }
  return `${base} ${index}`;
}

export function buildIsolatedAccountCreatePayload(input: {
  readonly driver: AccountProviderDriver;
  readonly existingInstances: Readonly<Record<string, ProviderInstanceConfig>>;
  readonly displayName?: string;
}): {
  readonly instanceId: ProviderInstanceId;
  readonly instance: ProviderInstanceConfig;
} {
  const { driver, existingInstances } = input;
  const existingIds = new Set<string>([
    String(CLAUDE_DRIVER_KIND),
    String(CODEX_DRIVER_KIND),
    String(ANTIGRAVITY_DRIVER_KIND),
    ...Object.keys(existingInstances),
  ]);
  const displayName = nextAccountDisplayName(driver, existingInstances, input.displayName);
  const rawInstanceId = deriveAvailableInstanceId(
    (candidateLabel) => deriveInstanceId(driver, candidateLabel) || `${driver}_account`,
    displayName,
    existingIds,
  );
  const instanceId = ProviderInstanceId.make(rawInstanceId);

  if (driver === CLAUDE_DRIVER_KIND) {
    return {
      instanceId,
      instance: {
        driver,
        displayName,
        enabled: true,
        config: { enabled: true, profileMode: "isolated" },
      },
    };
  }
  if (driver === CODEX_DRIVER_KIND) {
    return {
      instanceId,
      instance: {
        driver,
        displayName,
        enabled: true,
        config: { enabled: true, setupMode: "existing", profileMode: "isolated" },
      },
    };
  }
  return {
    instanceId,
    instance: {
      driver,
      displayName,
      enabled: true,
      config: { enabled: true, authMethod: "oauth-personal" },
    },
  };
}

export type AntigravityImportTarget =
  | {
      readonly kind: "default";
      readonly instanceId: ProviderInstanceId;
      readonly needsUpsert: boolean;
      readonly instance: ProviderInstanceConfig;
    }
  | {
      readonly kind: "create-isolated";
      readonly instanceId: ProviderInstanceId;
      readonly instance: ProviderInstanceConfig;
    };

export function resolveAntigravityImportTarget(input: {
  readonly settings: Pick<UnifiedSettings, "providerInstances">;
  readonly serverProviders: ReadonlyArray<ServerProvider>;
  readonly displayName?: string;
}): AntigravityImportTarget {
  const defaultId = defaultInstanceIdForDriver(ANTIGRAVITY_DRIVER_KIND);
  const defaultLive = input.serverProviders.find((provider) => provider.instanceId === defaultId);
  const defaultExplicit = input.settings.providerInstances?.[defaultId];
  const defaultAuthenticated = defaultLive?.auth.status === "authenticated";

  if (!defaultAuthenticated) {
    const existingConfig = readConfigObject(defaultExplicit?.config);
    const defaultEnabled = resolveProviderInstanceEnabled(
      defaultExplicit ?? { driver: ANTIGRAVITY_DRIVER_KIND },
    );
    return {
      kind: "default",
      instanceId: defaultId,
      needsUpsert: !defaultEnabled || defaultExplicit === undefined,
      instance: {
        ...(defaultExplicit ?? { driver: ANTIGRAVITY_DRIVER_KIND }),
        driver: ANTIGRAVITY_DRIVER_KIND,
        enabled: true,
        config: {
          ...existingConfig,
          enabled: true,
          authMethod:
            typeof existingConfig.authMethod === "string"
              ? existingConfig.authMethod
              : "oauth-personal",
        },
      },
    };
  }

  const created = buildIsolatedAccountCreatePayload({
    driver: ANTIGRAVITY_DRIVER_KIND,
    existingInstances: input.settings.providerInstances ?? {},
    ...(input.displayName ? { displayName: input.displayName } : {}),
  });
  return {
    kind: "create-isolated",
    instanceId: created.instanceId,
    instance: created.instance,
  };
}

export function buildAccountRenameInstance(
  current: ProviderInstanceConfig,
  nextName: string,
): ProviderInstanceConfig {
  const trimmed = nextName.trim();
  if (trimmed.length === 0) {
    const { displayName: _removed, ...rest } = current;
    return rest;
  }
  return {
    ...current,
    displayName: trimmed,
  };
}

export function buildAccountSwitchModelSelection(
  instanceId: ProviderInstanceId,
  liveProvider: ServerProvider | undefined,
): ModelSelection | null {
  const defaultModel =
    liveProvider?.models.find((model) => model.isDefault)?.slug ?? liveProvider?.models[0]?.slug;
  if (!defaultModel) return null;
  return {
    instanceId,
    model: defaultModel,
    options: [],
  };
}

export interface AccountSwitchIdleThread {
  readonly id: ThreadId;
  readonly title: string;
  readonly currentInstanceId: ProviderInstanceId;
  readonly nextModelSelection: ModelSelection;
}

export interface AccountSwitchRunningThread {
  readonly id: ThreadId;
  readonly title: string;
  readonly currentInstanceId: ProviderInstanceId;
}

export interface AccountSwitchThreadImpact {
  readonly idleThreads: ReadonlyArray<AccountSwitchIdleThread>;
  readonly runningThreads: ReadonlyArray<AccountSwitchRunningThread>;
}

const RUNNING_THREAD_STATUSES: ReadonlySet<string> = new Set([
  "preparing",
  "queued",
  "starting",
  "running",
]);

function isThreadRunningForAccountSwitch(
  thread: Pick<OrchestrationV2ThreadShell, "status" | "activeRunId">,
): boolean {
  return thread.activeRunId !== null || RUNNING_THREAD_STATUSES.has(thread.status);
}

export function classifyDriverThreadsForAccountSwitch(input: {
  readonly driver: AccountProviderDriver;
  readonly targetInstanceId: ProviderInstanceId;
  readonly targetLiveProvider: ServerProvider | undefined;
  readonly fallbackModelSelection: ModelSelection;
  readonly settings: Pick<UnifiedSettings, "providerInstances">;
  readonly serverProviders: ReadonlyArray<ServerProvider>;
  readonly threads: ReadonlyArray<
    Pick<
      OrchestrationV2ThreadShell,
      | "id"
      | "title"
      | "status"
      | "activeRunId"
      | "archivedAt"
      | "settledAt"
      | "providerInstanceId"
      | "modelSelection"
    >
  >;
}): AccountSwitchThreadImpact {
  const driverInstanceIds = new Set<string>([String(defaultInstanceIdForDriver(input.driver))]);
  for (const [rawId, instance] of Object.entries(input.settings.providerInstances ?? {})) {
    if (instance.driver === input.driver) {
      driverInstanceIds.add(rawId);
    }
  }
  for (const provider of input.serverProviders) {
    if (provider.driver === input.driver) {
      driverInstanceIds.add(String(provider.instanceId));
    }
  }

  const targetModelSlugs = new Set(
    (input.targetLiveProvider?.models ?? []).map((model) => model.slug),
  );
  const idleThreads: Array<AccountSwitchIdleThread> = [];
  const runningThreads: Array<AccountSwitchRunningThread> = [];

  for (const thread of input.threads) {
    if (thread.archivedAt !== null || thread.settledAt !== null) continue;
    // Pooled threads are managed by automatic pool rotation; manual account clicks should not detach them.
    if (thread.modelSelection.poolId !== undefined) continue;
    const currentInstanceId = thread.providerInstanceId;
    if (!driverInstanceIds.has(String(currentInstanceId))) continue;
    if (currentInstanceId === input.targetInstanceId) continue;

    if (isThreadRunningForAccountSwitch(thread)) {
      runningThreads.push({
        id: thread.id,
        title: thread.title,
        currentInstanceId,
      });
      continue;
    }

    const canKeepModel =
      targetModelSlugs.size > 0 && targetModelSlugs.has(thread.modelSelection.model);
    const nextModelSelection: ModelSelection = canKeepModel
      ? {
          instanceId: input.targetInstanceId,
          model: thread.modelSelection.model,
          ...(thread.modelSelection.options ? { options: thread.modelSelection.options } : {}),
        }
      : input.fallbackModelSelection;

    idleThreads.push({
      id: thread.id,
      title: thread.title,
      currentInstanceId,
      nextModelSelection,
    });
  }

  return { idleThreads, runningThreads };
}

export function buildQuickFailoverPoolCreatePayload(input: {
  readonly driver: AccountProviderDriver;
  readonly section: Pick<DriverAccountSectionView, "systemDefault" | "managedAccounts">;
  readonly existingPools: Readonly<Record<string, ProviderPoolConfig>>;
}): {
  readonly poolId: ProviderPoolId;
  readonly pool: ProviderPoolConfig;
} | null {
  const members: Array<ProviderInstanceId> = [];
  const seen = new Set<string>();
  for (const card of [input.section.systemDefault, ...input.section.managedAccounts]) {
    if (!card.enabled) continue;
    const key = String(card.instanceId);
    if (seen.has(key)) continue;
    seen.add(key);
    members.push(card.instanceId);
  }
  if (members.length < 2) return null;

  const existingIds = new Set(Object.keys(input.existingPools));
  const base = `${input.driver}_pool`;
  let rawPoolId = base;
  for (let suffix = 2; existingIds.has(rawPoolId); suffix += 1) {
    rawPoolId = `${base}_${suffix}`;
  }

  return {
    poolId: ProviderPoolId.make(rawPoolId),
    pool: {
      driver: input.driver,
      memberInstanceIds: members,
      strategy: "leastUsed",
      autoFailover: true,
      stickyThread: true,
      enabled: true,
    },
  };
}

export function isPeriodicUsageChecksEnabled(
  settings: Pick<
    UnifiedSettings,
    | "backgroundActivity"
    | "backgroundActivityProfile"
    | "automaticGitFetchInterval"
    | "providerHealthRefreshInterval"
  >,
): boolean {
  const resolved = resolveServerBackgroundActivitySettings(settings as UnifiedSettings);
  return durationToSeconds(resolved.providerHealthRefreshInterval) > 0;
}

export function buildPeriodicUsageChecksPatch(
  settings: Pick<
    UnifiedSettings,
    | "backgroundActivity"
    | "backgroundActivityProfile"
    | "automaticGitFetchInterval"
    | "providerHealthRefreshInterval"
  >,
  enabled: boolean,
) {
  const resolved = resolveServerBackgroundActivitySettings(settings as UnifiedSettings);
  const presetInterval = getBackgroundActivityPresetSettings(
    resolved.profile,
  ).providerHealthRefreshInterval;
  const restoredInterval =
    durationToSeconds(presetInterval) > 0 ? undefined : DEFAULT_PROVIDER_HEALTH_REFRESH_INTERVAL;
  return backgroundActivityOverrideSettings(settings.backgroundActivity, resolved, {
    providerHealthRefreshInterval: enabled ? restoredInterval : Duration.zero,
  });
}

export function buildOtherProvidersSummary(input: {
  readonly settings: Pick<UnifiedSettings, "providerInstances">;
  readonly serverProviders: ReadonlyArray<ServerProvider>;
}): ReadonlyArray<OtherProviderSummaryEntry> {
  const seen = new Set<string>();
  const entries: OtherProviderSummaryEntry[] = [];

  for (const [rawId, instance] of Object.entries(input.settings.providerInstances ?? {})) {
    if (ACCOUNT_PROVIDER_DRIVER_SET.has(String(instance.driver))) continue;
    seen.add(rawId);
    entries.push({
      instanceId: rawId as ProviderInstanceId,
      driver: instance.driver,
      label:
        instance.displayName?.trim() ||
        providerClients.get(instance.driver)?.label ||
        String(instance.driver),
      enabled: resolveProviderInstanceEnabled(instance),
    });
  }

  for (const provider of input.serverProviders) {
    if (ACCOUNT_PROVIDER_DRIVER_SET.has(String(provider.driver))) continue;
    if (seen.has(String(provider.instanceId))) continue;
    seen.add(String(provider.instanceId));
    entries.push({
      instanceId: provider.instanceId,
      driver: provider.driver,
      label:
        provider.displayName?.trim() ||
        providerClients.get(provider.driver)?.label ||
        String(provider.driver),
      enabled: provider.enabled,
    });
  }

  return entries;
}
