import {
  AuthProvidersManageScope,
  PROVIDER_DISPLAY_NAMES,
  ProviderFailoverChainId,
  ProviderPoolId,
  type EnvironmentId,
  type ProviderFailoverChainConfig,
  type PoolMemberState,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
  type ProviderPoolConfig,
  type ServerProvider,
} from "@stego-dev/contracts";
import { useAtomValue } from "@effect/atom-react";
import { msg, T, useGT, useLocale, useMessages } from "gt-react";
import { ChevronDownIcon, LayersIcon, PlusIcon } from "lucide-react";
import { useState } from "react";

import {
  useEnvironmentSettings,
  usePersistEnvironmentProviderPoolMutation,
} from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import {
  driverDisplayLabel,
  poolAvailabilitySummary,
  poolDisplayName,
  poolMemberViews,
  poolStateById,
  poolStrategyLabel,
  quickCreatableDrivers,
} from "../../providerPools";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { ProviderPoolEditorDialog, type PoolEditorTarget } from "./ProviderPoolEditorDialog";
import {
  ProviderFailoverChainEditorDialog,
  type ChainEditorTarget,
} from "./ProviderFailoverChainEditorDialog";
import { useSearchableSetting } from "./settingsSearch";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { RefreshIcon } from "../ui/refresh-icon";
import { providerClients } from "./providerDriverMeta";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@stego-dev/client-runtime/state/runtime";
import { thrownErrorMessage } from "@stego-dev/client-runtime/errors";
import { m as resolveNow } from "../../i18n/messages";

function formatClockTime(untilMs: number, locale: string): string {
  const until = new Date(untilMs);
  const now = new Date();
  const sameDay =
    until.getFullYear() === now.getFullYear() &&
    until.getMonth() === now.getMonth() &&
    until.getDate() === now.getDate();
  return new Intl.DateTimeFormat(locale, {
    ...(sameDay ? {} : { month: "short" as const, day: "numeric" as const }),
    hour: "numeric",
    minute: "2-digit",
  }).format(until);
}

function cooldownKindLabel(
  kind: PoolMemberState["cooldown"] extends undefined ? never : string,
  resolve: ReturnType<typeof useMessages>,
): string {
  if (kind === "quota") return resolve(msg("quota"));
  if (kind === "rpm") return resolve(msg("rate limit"));
  return resolve(msg("error"));
}

function instanceDisplayName(
  instanceId: ProviderInstanceId,
  instance: ProviderInstanceConfig | undefined,
  providers: ReadonlyArray<ServerProvider>,
): string {
  const snapshot = providers.find((provider) => provider.instanceId === instanceId);
  const explicit = (instance?.displayName ?? snapshot?.displayName)?.trim();
  if (explicit) return explicit;
  const humanized = String(instanceId)
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
    .replace(/\b\w/g, (char) => char.toUpperCase());
  if (instance !== undefined && humanized.length > 0) return humanized;
  return (PROVIDER_DISPLAY_NAMES[instance?.driver ?? ("" as never)] ?? humanized.length > 0)
    ? humanized
    : String(instanceId);
}

const DEFAULT_EXHAUSTION_THRESHOLD_PERCENT = 95;

function MemberStatusRow({
  instanceId,
  instance,
  member,
  providers,
  driver,
  exhaustionThresholdPercent,
}: {
  readonly instanceId: ProviderInstanceId;
  readonly instance: ProviderInstanceConfig | undefined;
  readonly member: PoolMemberState | undefined;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly driver: ProviderPoolConfig["driver"];
  readonly exhaustionThresholdPercent: number;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const name = instanceDisplayName(instanceId, instance, providers);
  const usedPercent = member !== undefined ? Math.round(member.effectiveUsedFraction * 100) : null;
  const warningThresholdPercent = Math.max(0, exhaustionThresholdPercent - 15);
  // The daemon drops elapsed cooldowns and the atom polls, so a reported cooldown is live.
  const cooledDownUntil = member?.cooldown;
  return (
    <div className="flex items-center gap-2.5 px-3 py-2 sm:px-4">
      <span
        aria-hidden
        className={cn(
          "size-1.5 shrink-0 rounded-full",
          member === undefined
            ? "bg-muted-foreground/40"
            : member.eligible
              ? "bg-success"
              : "bg-warning",
        )}
      />
      <ProviderInstanceIcon
        driverKind={driver}
        displayName={name}
        accentColor={instance?.accentColor}
        showBadge={instance?.accentColor !== undefined}
        className="size-5"
        iconClassName="size-4"
      />
      <span className="min-w-0 flex-1 truncate text-sm text-foreground">{name}</span>
      {member === undefined ? (
        <span className="shrink-0 text-xs text-muted-foreground">
          <T>No live state yet</T>
        </span>
      ) : (
        <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
          {member.inFlight !== undefined && member.inFlight > 0 ? (
            <Badge variant="info" size="sm">
              <span className="tabular-nums">{gt`${{ count: member.inFlight }} active`}</span>
            </Badge>
          ) : null}
          {cooledDownUntil ? (
            <span className="text-warning-foreground">
              {gt`${{ kind: cooldownKindLabel(cooledDownUntil.kind, m) }} cooldown until ${{ until: formatClockTime(cooledDownUntil.untilMs, locale) }}`}
            </span>
          ) : member.eligible ? (
            <T>Available</T>
          ) : (
            <T>Exhausted</T>
          )}
          {usedPercent !== null ? (
            <span className="flex items-center gap-1.5 tabular-nums">
              <span aria-hidden className="relative h-1 w-12 overflow-hidden rounded-full bg-muted">
                <span
                  className={cn(
                    "absolute inset-y-0 left-0 rounded-full",
                    usedPercent >= exhaustionThresholdPercent
                      ? "bg-destructive"
                      : usedPercent >= warningThresholdPercent
                        ? "bg-warning"
                        : "bg-success",
                  )}
                  style={{ width: `${Math.min(100, usedPercent)}%` }}
                />
              </span>
              {gt`${{ percent: usedPercent }}% used`}
            </span>
          ) : null}
        </span>
      )}
    </div>
  );
}

function PoolRow({
  environmentId,
  poolId,
  pool,
  instances,
  providers,
  memberStates,
  liveStateUnavailable,
  readOnly,
  expanded,
  onToggleExpanded,
  onEdit,
}: {
  readonly environmentId: EnvironmentId;
  readonly poolId: ProviderPoolId;
  readonly pool: ProviderPoolConfig;
  readonly instances: Readonly<Record<string, ProviderInstanceConfig>>;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly memberStates: Parameters<typeof poolMemberViews>[1];
  readonly liveStateUnavailable: boolean;
  readonly readOnly: boolean;
  readonly expanded: boolean;
  readonly onToggleExpanded: () => void;
  readonly onEdit: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const persistPool = usePersistEnvironmentProviderPoolMutation(environmentId);
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const name = poolDisplayName(poolId, pool);
  const availability = poolAvailabilitySummary(pool, memberStates);
  const members = poolMemberViews(pool, memberStates);
  const exhaustionThresholdPercent = Math.round(
    (pool.exhaustionThreshold ?? DEFAULT_EXHAUSTION_THRESHOLD_PERCENT / 100) * 100,
  );
  const hasCustomThreshold =
    pool.exhaustionThreshold !== undefined &&
    exhaustionThresholdPercent !== DEFAULT_EXHAUSTION_THRESHOLD_PERCENT;

  const toggleEnabled = async (enabled: boolean) => {
    const result = await persistPool({
      operation: "upsert",
      poolId,
      pool: { ...pool, enabled },
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not update pool`,
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, resolveNow) ?? error.message)
            : gt`The settings update failed.`,
      });
    }
  };

  return (
    <div className="py-1">
      <div className="flex items-center gap-2.5 px-3 py-2 sm:px-4">
        <button
          type="button"
          aria-expanded={expanded}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          onClick={onToggleExpanded}
        >
          <span className="relative inline-flex shrink-0">
            <ProviderInstanceIcon
              driverKind={pool.driver}
              displayName={name}
              accentColor={pool.accentColor}
              className="size-6"
              iconClassName="size-5"
            />
            <span
              aria-hidden
              className="absolute -bottom-0.5 -right-0.5 grid size-3 place-items-center rounded-full bg-background ring-1 ring-border"
            >
              <LayersIcon className="size-2 text-muted-foreground" />
            </span>
          </span>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-sm font-medium text-foreground">{name}</span>
            <span className="truncate text-xs text-muted-foreground">
              {[
                `${driverDisplayLabel(pool.driver)} · ${poolStrategyLabel(pool.strategy, m)}`,
                pool.stickyThread === false ? gt`Non-sticky` : null,
                hasCustomThreshold
                  ? gt`Rotate at ${{ percent: exhaustionThresholdPercent }}%`
                  : null,
                availability !== null
                  ? gt`${{ eligible: availability.eligible }} of ${{ total: availability.total }} accounts available`
                  : liveStateUnavailable
                    ? gt`live state unavailable`
                    : null,
                pool.enabled ? null : gt`Disabled`,
              ]
                .filter((part) => part !== null)
                .join(" · ")}
            </span>
          </span>
          <ChevronDownIcon
            aria-hidden
            className={cn(
              "size-4 shrink-0 text-muted-foreground transition-transform",
              expanded && "rotate-180",
            )}
          />
        </button>
        {!readOnly ? (
          <span className="flex shrink-0 items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
            <SharedTooltipTrigger
              render={
                <span className="inline-flex">
                  <Switch
                    size="sm"
                    checked={pool.enabled}
                    disabled={!canManage}
                    aria-label={gt`Enable pool ${{ name }}`}
                    onCheckedChange={(checked) => void toggleEnabled(checked === true)}
                  />
                </span>
              }
              label={pool.enabled ? <T>Pool enabled</T> : <T>Pool disabled</T>}
            />
            <Button size="xs" variant="outline" disabled={!canManage} onClick={onEdit}>
              <T>Edit</T>
            </Button>
          </span>
        ) : null}
      </div>
      {expanded ? (
        <div className="mt-1 border-t border-border/50 pt-1">
          {members.map(({ instanceId, member }) => (
            <MemberStatusRow
              key={instanceId}
              instanceId={instanceId}
              instance={instances[instanceId as string]}
              member={member}
              providers={providers}
              driver={pool.driver}
              exhaustionThresholdPercent={exhaustionThresholdPercent}
            />
          ))}
          {members.length === 0 ? (
            <p className="px-3 py-2 text-xs text-muted-foreground sm:px-4">
              <T>No accounts in this pool. Edit it to add members.</T>
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function ChainRow({
  environmentId,
  chainId,
  chain,
  pools,
  readOnly,
  onEdit,
}: {
  readonly environmentId: EnvironmentId;
  readonly chainId: ProviderFailoverChainId;
  readonly chain: ProviderFailoverChainConfig;
  readonly pools: Readonly<Record<string, ProviderPoolConfig>>;
  readonly readOnly: boolean;
  readonly onEdit: () => void;
}) {
  const gt = useGT();
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const name = chain.displayName?.trim() || chainId;
  const route = chain.hops
    .map((hop) => {
      if (hop.poolId !== undefined) {
        const pool = pools[hop.poolId as string];
        return pool === undefined ? String(hop.poolId) : poolDisplayName(hop.poolId, pool);
      }
      return hop.instanceId === undefined ? gt`Invalid hop` : String(hop.instanceId);
    })
    .join(" → ");

  const toggleEnabled = async (enabled: boolean) => {
    const result = await updateSettings({
      environmentId,
      input: {
        patch: { providerFailoverChains: { [chainId]: { ...chain, enabled } } },
      },
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not update fallback chain`,
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, resolveNow) ?? error.message)
            : gt`The settings update failed.`,
      });
    }
  };

  return (
    <div className="flex items-center gap-2.5 px-3 py-2 sm:px-4">
      <span className="grid size-6 shrink-0 place-items-center rounded-full bg-muted text-muted-foreground">
        <LayersIcon className="size-3.5" aria-hidden />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm font-medium text-foreground">{name}</span>
        <span className="truncate text-xs text-muted-foreground">
          {[route, chain.enabled ? null : gt`Disabled`].filter((part) => part !== null).join(" · ")}
        </span>
      </span>
      {!readOnly ? (
        <span className="flex shrink-0 items-center gap-1.5">
          <SharedTooltipTrigger
            render={
              <span className="inline-flex">
                <Switch
                  size="sm"
                  checked={chain.enabled}
                  disabled={!canManage}
                  aria-label={gt`Enable fallback chain ${{ name }}`}
                  onCheckedChange={(checked) => void toggleEnabled(checked === true)}
                />
              </span>
            }
            label={chain.enabled ? <T>Chain enabled</T> : <T>Chain disabled</T>}
          />
          <Button size="xs" variant="outline" disabled={!canManage} onClick={onEdit}>
            <T>Edit</T>
          </Button>
        </span>
      ) : null}
    </div>
  );
}

export function ProviderPoolsSettings({
  environmentId,
  environmentLabel,
  readOnly,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly readOnly: boolean;
}) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const settings = useEnvironmentSettings(environmentId);
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? [];
  const persistPool = usePersistEnvironmentProviderPoolMutation(environmentId);
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const [editorTarget, setEditorTarget] = useState<PoolEditorTarget | null>(null);
  const [chainEditorTarget, setChainEditorTarget] = useState<ChainEditorTarget | null>(null);
  const [expandedPoolIds, setExpandedPoolIds] = useState<ReadonlySet<string>>(new Set());

  const pools = settings.providerPools ?? {};
  const chains = settings.providerFailoverChains ?? {};
  const poolEntries = Object.entries(pools);
  const chainEntries = Object.entries(chains);
  const poolStatesQuery = useEnvironmentQuery(
    poolEntries.length > 0
      ? serverEnvironment.providerPoolStates({ environmentId, input: {} })
      : null,
  );
  const statesById = poolStateById(poolStatesQuery.data?.pools);
  const liveStateUnavailable = poolStatesQuery.error !== null;

  const driverKinds = providerDriverKindsInUse(settings.providerInstances ?? {});
  const quickCreatable = quickCreatableDrivers({
    pools,
    instances: settings.providerInstances ?? {},
    drivers: driverKinds,
  });

  const quickCreate = async (
    driver: (typeof quickCreatable)[number]["driver"],
    memberInstanceIds: ReadonlyArray<ProviderInstanceId>,
  ) => {
    if (!canManage) return;
    const existing = new Set(Object.keys(pools));
    const base = `${driver}_pool`;
    let poolId = base;
    for (let suffix = 2; existing.has(poolId); suffix += 1) poolId = `${base}_${suffix}`;
    const result = await persistPool({
      operation: "create",
      poolId: ProviderPoolId.make(poolId),
      pool: {
        driver,
        memberInstanceIds: [...memberInstanceIds],
        strategy: "leastUsed",
        autoFailover: true,
        stickyThread: true,
        enabled: true,
      },
    });
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not create pool`,
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, resolveNow) ?? error.message)
            : gt`The settings update failed.`,
      });
      return;
    }
    toastManager.add({
      type: "success",
      title: gt`Pool created`,
      description: gt`Threads will now switch automatically across your ${{ driver: driverDisplayLabel(driver) }} accounts when one hits its limit. Pick the pool in the model picker to use it.`,
    });
  };

  const toggleExpanded = (poolId: string) => {
    setExpandedPoolIds((current) => {
      const next = new Set(current);
      if (!next.delete(poolId)) next.add(poolId);
      return next;
    });
  };

  return (
    <>
      <SettingsSection
        {...searchableSetting("provider-pools")}
        description={gt`Account pools spread conversations across several accounts of the same provider and switch automatically when one reaches its usage limit. The Usage page only displays quota bars and does not switch accounts.`}
        headerAction={
          <div className="flex items-center gap-2">
            {poolEntries.length > 0 ? (
              <SharedTooltipTrigger
                render={
                  <Button
                    size="xs"
                    variant="ghost-muted"
                    disabled={poolStatesQuery.isPending}
                    aria-busy={poolStatesQuery.isPending}
                    onClick={() => poolStatesQuery.refresh()}
                  >
                    <RefreshIcon refreshing={poolStatesQuery.isPending} />
                    <span className="sr-only">
                      <T>Refresh pool status</T>
                    </span>
                  </Button>
                }
                label={<T>Refresh pool status</T>}
              />
            ) : null}
            {!readOnly ? (
              <Button
                size="xs"
                variant="outline"
                disabled={!canManage}
                onClick={() => setEditorTarget({ mode: "create" })}
              >
                <PlusIcon className="size-3" aria-hidden />
                <T>Create pool</T>
              </Button>
            ) : null}
          </div>
        }
      >
        {poolEntries.length === 0 ? (
          <SettingsRow title={gt`No pools configured.`} />
        ) : (
          poolEntries.map(([rawPoolId, pool]) => (
            <PoolRow
              key={rawPoolId}
              environmentId={environmentId}
              poolId={ProviderPoolId.make(rawPoolId)}
              pool={pool}
              instances={settings.providerInstances ?? {}}
              providers={providers}
              memberStates={statesById.get(rawPoolId)}
              liveStateUnavailable={liveStateUnavailable}
              readOnly={readOnly}
              expanded={expandedPoolIds.has(rawPoolId)}
              onToggleExpanded={() => toggleExpanded(rawPoolId)}
              onEdit={() =>
                setEditorTarget({ mode: "edit", poolId: ProviderPoolId.make(rawPoolId) })
              }
            />
          ))
        )}
        {quickCreatable.length > 0 && !readOnly
          ? quickCreatable.map(({ driver, memberInstanceIds }) => (
              <SettingsRow
                key={driver}
                title={gt`Auto-switch across your ${{ driver: driverDisplayLabel(driver) }} accounts`}
                description={gt`Group these accounts into an account pool in one click.`}
                control={
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={!canManage}
                    onClick={() => void quickCreate(driver, memberInstanceIds)}
                  >
                    <PlusIcon className="size-3" aria-hidden />
                    <T>Create pool</T>
                  </Button>
                }
              />
            ))
          : null}
      </SettingsSection>
      <SettingsSection
        {...searchableSetting("provider-failover-chains")}
        description={gt`Fallback chains continue a conversation on the next account pool when the current pool runs out. Start on the chain's first pool to enable auto-switching; moving to a different provider sends the conversation history and uses extra tokens.`}
        headerAction={
          !readOnly ? (
            <Button
              size="xs"
              variant="outline"
              disabled={!canManage}
              onClick={() => setChainEditorTarget({ mode: "create" })}
            >
              <PlusIcon className="size-3" aria-hidden />
              <T>Create chain</T>
            </Button>
          ) : null
        }
      >
        {chainEntries.length === 0 ? (
          <SettingsRow
            title={gt`No fallback chains configured.`}
            description={gt`Set up at least two account pools first, then link them here.`}
          />
        ) : (
          chainEntries.map(([rawChainId, chain]) => (
            <ChainRow
              key={rawChainId}
              environmentId={environmentId}
              chainId={ProviderFailoverChainId.make(rawChainId)}
              chain={chain}
              pools={pools}
              readOnly={readOnly}
              onEdit={() =>
                setChainEditorTarget({
                  mode: "edit",
                  chainId: ProviderFailoverChainId.make(rawChainId),
                })
              }
            />
          ))
        )}
      </SettingsSection>
      {editorTarget !== null && !readOnly ? (
        <ProviderPoolEditorDialog
          open
          environmentId={environmentId}
          environmentLabel={environmentLabel}
          target={editorTarget}
          pools={pools}
          instances={settings.providerInstances ?? {}}
          onOpenChange={(open) => {
            if (!open) setEditorTarget(null);
          }}
        />
      ) : null}
      {chainEditorTarget !== null && !readOnly ? (
        <ProviderFailoverChainEditorDialog
          open
          environmentId={environmentId}
          environmentLabel={environmentLabel}
          target={chainEditorTarget}
          chains={chains}
          pools={pools}
          onOpenChange={(open) => {
            if (!open) setChainEditorTarget(null);
          }}
        />
      ) : null}
    </>
  );
}

function providerDriverKindsInUse(
  instances: Readonly<Record<string, ProviderInstanceConfig>>,
): ReadonlyArray<ProviderPoolConfig["driver"]> {
  const seen = new Set<string>();
  for (const instance of Object.values(instances)) {
    seen.add(instance.driver);
  }
  return providerClients.definitions
    .map((definition) => definition.driverKind)
    .filter((driver) => seen.has(driver));
}
