import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@stego-dev/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@stego-dev/client-runtime/state/runtime";
import {
  AuthProvidersManageScope,
  ProviderFailoverChainId,
  ProviderPoolId,
  type EnvironmentId,
  type ProviderFailoverChainConfig,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
  type ProviderPoolConfig,
} from "@stego-dev/contracts";
import { T, useGT } from "gt-react";
import { PlusIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { useListMotion } from "../../hooks/useListMotion";
import { useNowMinute } from "../../hooks/useNowMinute";
import {
  useEnvironmentSettings,
  usePersistEnvironmentProviderPoolMutation,
} from "../../hooks/useSettings";
import { m as resolveNow } from "../../i18n/messages";
import { driverDisplayLabel, poolStateById, quickCreatableDrivers } from "../../providerPools";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { shelfDelay, shelfItemClassName } from "../marketplace/MarketplacePrimitives";
import { Button } from "../ui/button";
import { RefreshIcon } from "../ui/refresh-icon";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";
import { ProviderChainCard } from "./ProviderChainCard";
import { providerClients } from "./providerDriverMeta";
import {
  ProviderFailoverChainEditorDialog,
  type ChainEditorTarget,
} from "./ProviderFailoverChainEditorDialog";
import { ProviderPoolCard } from "./ProviderPoolCard";
import { ProviderPoolEditorDialog, type PoolEditorTarget } from "./ProviderPoolEditorDialog";
import { SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

/** One row that says what is missing here, or what could be set up. */
function RoutingHint({
  icon,
  title,
  description,
  action,
}: {
  readonly icon?: ReactNode;
  readonly title: ReactNode;
  readonly description: ReactNode;
  readonly action?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5 glass-panel rounded-xl px-3 py-3 sm:px-4">
      <div className="flex min-w-0 flex-1 basis-64 flex-col gap-0.5">
        <div className="flex min-w-0 items-center gap-2">
          {icon}
          <h3 className="text-sm leading-5 font-medium text-foreground">{title}</h3>
        </div>
        <p className="text-xs leading-4.5 text-pretty text-muted-foreground">{description}</p>
      </div>
      {action}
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
  const now = Date.parse(`${useNowMinute()}:00.000Z`);
  const settings = useEnvironmentSettings(environmentId);
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? [];
  const persistPool = usePersistEnvironmentProviderPoolMutation(environmentId);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const [editorTarget, setEditorTarget] = useState<PoolEditorTarget | null>(null);
  const [chainEditorTarget, setChainEditorTarget] = useState<ChainEditorTarget | null>(null);

  const instances = settings.providerInstances ?? {};
  const pools = settings.providerPools ?? {};
  const chains = settings.providerFailoverChains ?? {};
  const poolEntries = Object.entries(pools);
  const chainEntries = Object.entries(chains);
  const poolStatesQuery = useEnvironmentQuery(
    poolEntries.length > 0
      ? serverEnvironment.providerPoolStates({ environmentId, input: {} })
      : null,
  );
  const poolStates = poolStateById(poolStatesQuery.data?.pools);
  const suggestions = readOnly
    ? []
    : quickCreatableDrivers({
        pools,
        instances,
        drivers: providerDriverKindsInUse(instances),
      });

  const reportFailure = (result: AtomCommandResult<unknown, unknown>, title: string) => {
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    toastManager.add({
      type: "error",
      title,
      description:
        error instanceof Error
          ? (thrownErrorMessage(error, resolveNow) ?? error.message)
          : gt`The settings update failed.`,
    });
  };

  const togglePool = async (poolId: ProviderPoolId, pool: ProviderPoolConfig, enabled: boolean) => {
    const result = await persistPool({ operation: "upsert", poolId, pool: { ...pool, enabled } });
    reportFailure(result, gt`Could not update pool`);
  };

  const toggleChain = async (
    chainId: ProviderFailoverChainId,
    chain: ProviderFailoverChainConfig,
    enabled: boolean,
  ) => {
    const result = await updateSettings({
      environmentId,
      input: { patch: { providerFailoverChains: { [chainId]: { ...chain, enabled } } } },
    });
    reportFailure(result, gt`Could not update fallback chain`);
  };

  const quickCreate = async (
    driver: (typeof suggestions)[number]["driver"],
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
      reportFailure(result, gt`Could not create pool`);
      return;
    }
    toastManager.add({
      type: "success",
      title: gt`Pool created`,
      description: gt`Threads will now switch automatically across your ${{ driver: driverDisplayLabel(driver) }} accounts when one hits its limit. Pick the pool in the model picker to use it.`,
    });
  };

  const attachPoolMotion = useListMotion(
    [...poolEntries.map(([poolId]) => poolId), ...suggestions.map(({ driver }) => driver)].join(
      "\n",
    ),
  );
  const attachChainMotion = useListMotion(chainEntries.map(([chainId]) => chainId).join("\n"));

  return (
    <>
      <SettingsSection
        {...searchableSetting("provider-pools")}
        variant="plain"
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
                <PlusIcon aria-hidden />
                <T>Create pool</T>
              </Button>
            ) : null}
          </div>
        }
      >
        {poolEntries.length === 0 && suggestions.length === 0 ? (
          <RoutingHint
            title={<T>No account pools yet</T>}
            description={
              <T>
                Add a second account of the same provider, then pool the two. When one reaches its
                limit, chats carry on with the other.
              </T>
            }
          />
        ) : (
          <ul ref={attachPoolMotion} className="relative flex flex-col gap-3">
            {poolEntries.map(([rawPoolId, pool], index) => {
              const poolId = ProviderPoolId.make(rawPoolId);
              return (
                <ProviderPoolCard
                  key={rawPoolId}
                  index={index}
                  poolId={poolId}
                  pool={pool}
                  instances={instances}
                  state={poolStates.get(rawPoolId)}
                  stateUnavailable={poolStatesQuery.error !== null}
                  now={now}
                  readOnly={readOnly}
                  canManage={canManage}
                  onToggle={(enabled) => void togglePool(poolId, pool, enabled)}
                  onEdit={() => setEditorTarget({ mode: "edit", poolId })}
                />
              );
            })}
            {suggestions.map(({ driver, memberInstanceIds }, index) => (
              <li
                key={`suggested:${driver}`}
                style={shelfDelay(poolEntries.length + index)}
                className={shelfItemClassName}
              >
                <RoutingHint
                  icon={
                    <ProviderInstanceIcon
                      driverKind={driver}
                      displayName={driverDisplayLabel(driver)}
                      className="size-4"
                      iconClassName="size-4"
                    />
                  }
                  title={gt`Auto-switch across your ${{ driver: driverDisplayLabel(driver) }} accounts`}
                  description={<T>Group these accounts into an account pool in one click.</T>}
                  action={
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={!canManage}
                      onClick={() => void quickCreate(driver, memberInstanceIds)}
                    >
                      <PlusIcon aria-hidden />
                      <T>Create pool</T>
                    </Button>
                  }
                />
              </li>
            ))}
          </ul>
        )}
      </SettingsSection>
      <SettingsSection
        {...searchableSetting("provider-failover-chains")}
        variant="plain"
        description={gt`Fallback chains continue a conversation on the next account pool when the current pool runs out. Start on the chain's first pool to enable auto-switching; moving to a different provider sends the conversation history and uses extra tokens.`}
        headerAction={
          !readOnly ? (
            <Button
              size="xs"
              variant="outline"
              disabled={!canManage}
              onClick={() => setChainEditorTarget({ mode: "create" })}
            >
              <PlusIcon aria-hidden />
              <T>Create chain</T>
            </Button>
          ) : null
        }
      >
        {chainEntries.length === 0 ? (
          <RoutingHint
            title={<T>No fallback chains yet</T>}
            description={
              poolEntries.length < 2 ? (
                <T>Set up at least two account pools first, then link them here.</T>
              ) : (
                <T>
                  Link two of your pools. When every account in the first is out, chats carry on
                  with the second.
                </T>
              )
            }
          />
        ) : (
          <ul ref={attachChainMotion} className="relative flex flex-col gap-3">
            {chainEntries.map(([rawChainId, chain], index) => {
              const chainId = ProviderFailoverChainId.make(rawChainId);
              return (
                <ProviderChainCard
                  key={rawChainId}
                  index={index}
                  name={chain.displayName?.trim() || rawChainId}
                  chain={chain}
                  around={{ pools, poolStates, instances, providers }}
                  now={now}
                  readOnly={readOnly}
                  canManage={canManage}
                  onToggle={(enabled) => void toggleChain(chainId, chain, enabled)}
                  onEdit={() => setChainEditorTarget({ mode: "edit", chainId })}
                />
              );
            })}
          </ul>
        )}
      </SettingsSection>
      {editorTarget !== null && !readOnly ? (
        <ProviderPoolEditorDialog
          open
          environmentId={environmentId}
          environmentLabel={environmentLabel}
          target={editorTarget}
          pools={pools}
          instances={instances}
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
