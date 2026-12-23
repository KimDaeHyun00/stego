import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { connectionErrorText, connectionStatusTitle } from "@stego-dev/client-runtime/connection";
import { safeErrorLogAttributes, thrownErrorMessage } from "@stego-dev/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@stego-dev/client-runtime/state/runtime";
import {
  AuthOrchestrationReadScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  PROVIDER_DISPLAY_NAMES,
  type EnvironmentId,
  type ModelSelection,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
  resolveEnvironmentMachineKind,
} from "@stego-dev/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, Var, msg, part, plural, useGT, useMessages } from "gt-react";
import { ArrowRightIcon } from "lucide-react";
import { useContext, useRef, useState, type ReactNode } from "react";

import { isDesktopLocalConnectionTarget } from "../../connection/desktopLocal";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useRelativeTimeState } from "../../hooks/useRelativeTimeState";
import {
  useEnvironmentSettings,
  usePersistEnvironmentProviderInstanceMutation,
  usePersistEnvironmentProviderPoolMutation,
  useUpdateEnvironmentSettings,
} from "../../hooks/useSettings";
import { m as resolveNow, type MessageResolver } from "../../i18n/messages";
import { ensureLocalApi } from "../../localApi";
import {
  useEnvironments,
  usePrimaryEnvironmentId,
  type EnvironmentPresentation,
} from "../../state/environments";
import {
  EMPTY_SERVER_PROVIDERS,
  latestProviderCheckedAt,
  providerLastCheckedAtAtom,
  providerManualRefreshStampAtom,
  providersIgnoringCheckedAtAtom,
  serverEnvironment,
} from "../../state/server";
import {
  readEnvironmentScope,
  useEnvironmentScope,
  useEnvironmentSessionState,
} from "../../state/session";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import {
  ConnectionStatusDot,
  connectionPhaseDotClassName,
  isConnectionUnderWay,
} from "../ConnectionStatusDot";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { Button } from "../ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../ui/empty";
import { RefreshIcon } from "../ui/refresh-icon";
import { ScrollArea } from "../ui/scroll-area";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { AddManagedCodexAccountDialog } from "./CodexSetupSection";
import { ExpandableText } from "./ExpandableText";
import { useAccountName } from "./ProviderAccountRow";
import { driverHeadingLabel, ProviderAccountShelf } from "./ProviderAccountShelf";
import { ProviderAccountSignInDialog } from "./ProviderAccountSignIn";
import { ProviderAccountSwitchDialog, type PendingAccountSwitch } from "./ProviderAccountSwitch";
import {
  ACCOUNT_PROVIDER_DRIVERS,
  ANTIGRAVITY_DRIVER_KIND,
  buildAccountRenameInstance,
  buildAccountSwitchModelSelection,
  buildDriverAccountSectionView,
  buildIsolatedAccountCreatePayload,
  buildOtherProvidersSummary,
  buildPeriodicUsageChecksPatch,
  buildQuickFailoverPoolCreatePayload,
  classifyDriverThreadsForAccountSwitch,
  isPeriodicUsageChecksEnabled,
  resolveAntigravityImportTarget,
  resolveEnvironmentPlatformLabel,
  type AccountProviderDriver,
  type AccountSwitchThreadImpact,
  type DriverAccountSectionView,
  type ProviderAccountCardModel,
} from "./ProviderAccountsPanel.logic";
import {
  buildProviderEnvironmentOptions,
  classifyProviderEnvironmentAccess,
  resolveRemoteOperateAccess,
  resolveSelectedProviderEnvironmentId,
  type ProviderEnvironmentAccess,
  type ProviderOperateAccess,
} from "./ProviderSettingsPanel.logic";
import { readProviderAuthCallbackMode } from "./providerSignInRouting";
import { SettingsGroup } from "./SettingsGroup";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const STEGO_CONNECT_NAME = "Stego Connect";

function providerEnvironmentDetail(
  environment: EnvironmentPresentation,
  resolve: MessageResolver,
): string {
  if (environment.entry.target._tag === "PrimaryConnectionTarget")
    return resolve(msg("Primary device"));
  if (environment.relayManaged) return STEGO_CONNECT_NAME;
  if (environment.entry.target._tag === "SshConnectionTarget") return "SSH";
  if (isDesktopLocalConnectionTarget(environment.entry.target)) return resolve(msg("Local device"));
  return environment.displayUrl ?? resolve(msg("Remote device"));
}

function AccountsLastChecked({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const lastCheckedAt = useAtomValue(providerLastCheckedAtAtom(environmentId));
  const lastCheckedRelative = useRelativeTimeState(lastCheckedAt);
  const gt = useGT();

  if (lastCheckedRelative.status === "missing") return null;
  if (lastCheckedRelative.status === "invalid") {
    return (
      <span>
        <T>Checked unavailable</T>
      </span>
    );
  }
  return (
    <span>
      {lastCheckedRelative.suffix ? (
        <T context="the time is an elapsed time such as 5m">
          Checked{" "}
          <span className="font-mono tabular-nums">
            <Var>{lastCheckedRelative.value}</Var>
          </span>{" "}
          ago
        </T>
      ) : (
        gt`Checked ${{ time: lastCheckedRelative.value }}`
      )}
    </span>
  );
}

function AccountsPlaceholder({
  deviceTabs,
  icon,
  title,
  description,
  children,
}: {
  readonly deviceTabs?: ReactNode;
  readonly icon: ReactNode;
  readonly title: string;
  readonly description: string;
  readonly children?: ReactNode;
}) {
  const searchableSetting = useSearchableSetting();
  return (
    <SettingsSection {...searchableSetting("ai-provider-accounts")} variant="plain">
      {deviceTabs ? (
        <div className="flex min-h-11 min-w-0 items-center px-3 sm:px-4">{deviceTabs}</div>
      ) : null}
      <SettingsGroup divided={false} className="min-h-64 flex items-center justify-center p-6">
        <Empty>
          <EmptyMedia variant="icon">{icon}</EmptyMedia>
          <EmptyHeader>
            <EmptyTitle>{title}</EmptyTitle>
            <EmptyDescription>{description}</EmptyDescription>
          </EmptyHeader>
          {children ? <EmptyContent className="max-w-xl">{children}</EmptyContent> : null}
        </Empty>
      </SettingsGroup>
    </SettingsSection>
  );
}

function EnvironmentUnavailableAccountsPlaceholder({
  environment,
  access,
  deviceTabs,
}: {
  readonly environment: EnvironmentPresentation;
  readonly access: Exclude<ProviderEnvironmentAccess, { kind: "editable" | "read-only" }>;
  readonly deviceTabs?: ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const isLoading = access.kind === "loading";
  const title = isLoading
    ? gt`Loading AI provider accounts`
    : access.kind === "error"
      ? gt`Could not connect to this device`
      : gt`AI provider accounts are unavailable`;
  const description = isLoading
    ? access.reason === "permissions"
      ? gt`Checking what this session is allowed to change.`
      : gt`Waiting for ${{ environment: environment.label }}'s configuration.`
    : connectionStatusTitle(environment.connection, m);
  const error = isLoading ? null : connectionErrorText(environment.connection, m);
  return (
    <AccountsPlaceholder
      deviceTabs={deviceTabs}
      icon={
        <EnvironmentMachineIcon kind={resolveEnvironmentMachineKind(environment.serverConfig)} />
      }
      title={title}
      description={description}
    >
      {error ? (
        <ExpandableText
          key={environment.environmentId}
          text={error}
          className="w-full text-left font-mono text-xs leading-relaxed text-muted-foreground"
        />
      ) : null}
    </AccountsPlaceholder>
  );
}

interface ProviderAccountsTarget {
  readonly environmentId?: EnvironmentId;
  readonly instanceId?: ProviderInstanceId;
  readonly scoped?: boolean;
  readonly environmentIds?: readonly EnvironmentId[];
}

export function ProviderAccountsPanel(target: ProviderAccountsTarget) {
  return (
    <SettingsPageContainer className="@container/accounts gap-7">
      <ProviderAccountsPanelContent
        key={`${target.environmentId ?? ""}:${target.instanceId ?? ""}`}
        {...target}
      />
    </SettingsPageContainer>
  );
}

function ProviderAccountsPanelContent(target: ProviderAccountsTarget) {
  const gt = useGT();
  const m = useMessages();
  const { environments, isReady } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const options = buildProviderEnvironmentOptions(
    environments,
    primaryEnvironmentId,
    target.environmentIds,
  );
  const [selectedEnvironmentId, setSelectedEnvironmentId] = useState<EnvironmentId | null>(
    target.environmentId ?? primaryEnvironmentId,
  );
  const targetEnvironmentMissing =
    target.environmentId !== undefined &&
    selectedEnvironmentId === target.environmentId &&
    !options.some((environment) => environment.environmentId === target.environmentId);
  const effectiveEnvironmentId =
    target.scoped || targetEnvironmentMissing
      ? target.environmentId
      : resolveSelectedProviderEnvironmentId(options, selectedEnvironmentId, primaryEnvironmentId);
  const selectedEnvironment =
    options.find((environment) => environment.environmentId === effectiveEnvironmentId) ?? null;
  const onlyPrimaryDevice =
    options.length === 1 && options[0]?.entry.target._tag === "PrimaryConnectionTarget";

  const deviceTabs =
    !target.scoped && !onlyPrimaryDevice && options.length > 0 ? (
      <ScrollArea radius="none" hideScrollbars scrollFade className="h-11 min-w-0 flex-1">
        <ToggleGroup
          aria-label={gt`Devices`}
          variant="segmented"
          className="my-2"
          value={effectiveEnvironmentId ? [effectiveEnvironmentId] : []}
          onValueChange={(next) => {
            const environment = options.find((option) => option.environmentId === next[0]);
            if (environment) setSelectedEnvironmentId(environment.environmentId);
          }}
        >
          {options.map((environment) => {
            const machine = resolveEnvironmentMachineKind(environment.serverConfig);
            const detail = providerEnvironmentDetail(environment, m);
            const statusText = connectionStatusTitle(environment.connection, m);
            return (
              <SharedTooltipTrigger
                key={environment.environmentId}
                render={
                  <Toggle value={environment.environmentId}>
                    <EnvironmentMachineIcon
                      kind={machine}
                      className="size-3.5 shrink-0"
                      aria-hidden
                    />
                    <span className="max-w-40 truncate">{environment.label}</span>
                    {environment.connection.phase !== "connected" ? (
                      <ConnectionStatusDot
                        dotClassName={connectionPhaseDotClassName(environment.connection.phase)}
                        underWay={isConnectionUnderWay(environment.connection.phase)}
                      />
                    ) : null}
                    <span className="sr-only">
                      {detail}, {statusText}
                    </span>
                  </Toggle>
                }
                label={
                  <>
                    {detail} · {statusText}
                  </>
                }
              />
            );
          })}
        </ToggleGroup>
      </ScrollArea>
    ) : null;

  return (
    <>
      {targetEnvironmentMissing ? (
        <AccountsPlaceholder
          deviceTabs={deviceTabs}
          icon={<EnvironmentMachineIcon kind={resolveEnvironmentMachineKind(null)} />}
          title={gt`Device unavailable`}
          description={gt`Reconnect this device to manage its AI provider accounts, or select another device.`}
        />
      ) : null}
      {options.length === 0 && !targetEnvironmentMissing ? (
        <AccountsPlaceholder
          icon={<EnvironmentMachineIcon kind={resolveEnvironmentMachineKind(null)} />}
          title={isReady ? gt`No connected devices` : gt`Loading devices`}
          description={
            isReady
              ? gt`Connect an execution environment before managing AI provider accounts.`
              : gt`Reading connected execution environments.`
          }
        />
      ) : null}
      {selectedEnvironment ? (
        <RemoteSessionGatedAccounts
          key={selectedEnvironment.environmentId}
          environment={selectedEnvironment}
          deviceTabs={deviceTabs}
          initialExpandedInstanceId={
            target.environmentId === undefined ||
            selectedEnvironment.environmentId === target.environmentId
              ? target.instanceId
              : undefined
          }
        />
      ) : null}
    </>
  );
}

function RemoteSessionGatedAccounts({
  environment,
  deviceTabs,
  initialExpandedInstanceId,
}: {
  readonly environment: EnvironmentPresentation;
  readonly deviceTabs?: ReactNode;
  readonly initialExpandedInstanceId?: ProviderInstanceId | undefined;
}) {
  const sessionState = useEnvironmentSessionState(environment.environmentId);
  const operateAccess = resolveRemoteOperateAccess({
    session: sessionState.data,
    isPending: sessionState.isPending,
    hasError: sessionState.hasError,
  });
  return (
    <AccessGatedAccounts
      environment={environment}
      operateAccess={operateAccess}
      deviceTabs={deviceTabs}
      initialExpandedInstanceId={initialExpandedInstanceId}
    />
  );
}

function AccessGatedAccounts({
  environment,
  operateAccess,
  deviceTabs,
  initialExpandedInstanceId,
}: {
  readonly environment: EnvironmentPresentation;
  readonly operateAccess: ProviderOperateAccess;
  readonly deviceTabs?: ReactNode;
  readonly initialExpandedInstanceId?: ProviderInstanceId | undefined;
}) {
  const access = classifyProviderEnvironmentAccess({
    connectionPhase: environment.connection.phase,
    hasServerConfig: environment.serverConfig !== null,
    operateAccess,
  });
  if (access.kind !== "editable" && access.kind !== "read-only") {
    return (
      <EnvironmentUnavailableAccountsPlaceholder
        environment={environment}
        access={access}
        deviceTabs={deviceTabs}
      />
    );
  }
  return (
    <EnvironmentProviderAccounts
      environmentId={environment.environmentId}
      environmentLabel={environment.label}
      platformOs={environment.serverConfig?.environment.platform?.os}
      readOnly={access.kind === "read-only"}
      deviceTabs={deviceTabs}
      initialExpandedInstanceId={initialExpandedInstanceId}
    />
  );
}

export function EnvironmentProviderAccounts({
  environmentId,
  environmentLabel,
  platformOs,
  readOnly = false,
  deviceTabs,
  initialExpandedInstanceId,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly platformOs?: string | null | undefined;
  readonly readOnly?: boolean;
  readonly deviceTabs?: ReactNode;
  readonly initialExpandedInstanceId?: ProviderInstanceId | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const registry = useContext(RegistryContext);
  const searchableSetting = useSearchableSetting();
  const accountName = useAccountName();
  const now = Date.parse(`${useNowMinute()}:00.000Z`);
  const settings = useEnvironmentSettings(environmentId);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const persistProviderInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const persistProviderPool = usePersistEnvironmentProviderPoolMutation(environmentId);
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canManagePools = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const canRefreshProviders = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const serverProviders = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const environmentThreads = useAtomValue(
    environmentThreadShells.environmentThreadsAtom(environmentId),
  );
  const refreshServerProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const startProviderAuth = useAtomCommand(serverEnvironment.startProviderAuth, {
    reportFailure: false,
    reportDefect: false,
  });
  const setThreadModelSelection = useOrchestrationCommand(threadEnvironment.setModelSelection, {
    label: "switch account",
  });

  const [isRefreshing, setIsRefreshing] = useState(false);
  const refreshingRef = useRef(false);
  const [busyDriver, setBusyDriver] = useState<AccountProviderDriver | null>(null);
  /** Stays on the last account while the window closes, so it does not empty on the way out. */
  const [signIn, setSignIn] = useState<{
    readonly instanceId: ProviderInstanceId;
    readonly open: boolean;
  } | null>(() =>
    initialExpandedInstanceId ? { instanceId: initialExpandedInstanceId, open: true } : null,
  );
  const [isChatGptDialogOpen, setIsChatGptDialogOpen] = useState(false);
  const [pendingAccountSwitch, setPendingAccountSwitch] = useState<PendingAccountSwitch | null>(
    null,
  );
  const [isSwitchingAccount, setIsSwitchingAccount] = useState(false);

  const environmentPlatformLabel = resolveEnvironmentPlatformLabel(platformOs, environmentLabel);
  const periodicUsageChecksEnabled = isPeriodicUsageChecksEnabled(settings);
  const switchPolicyLabel = {
    "restart-idle": gt`Restart idle sessions`,
    "keep-running": gt`Keep running sessions`,
    prompt: gt`Ask every time`,
  }[settings.accountSwitchRunningSessions];
  const sections = ACCOUNT_PROVIDER_DRIVERS.map((driver) =>
    buildDriverAccountSectionView({
      driver,
      settings,
      serverProviders,
      environmentPlatformLabel,
    }),
  );
  const otherProviders = buildOtherProvidersSummary({ settings, serverProviders });

  const accounts = sections.flatMap((section) => [
    section.systemDefault,
    ...section.managedAccounts,
  ]);
  const signInAccount = accounts.find((account) => account.instanceId === signIn?.instanceId);

  const openSignIn = (instanceId: ProviderInstanceId) => setSignIn({ instanceId, open: true });

  const refreshProviders = () => {
    if (refreshingRef.current || !readEnvironmentScope(environmentId, AuthOrchestrationReadScope)) {
      return;
    }
    refreshingRef.current = true;
    setIsRefreshing(true);
    void (async () => {
      const result = await refreshServerProviders({
        environmentId,
        input: { refreshModels: true, reloadSecrets: true },
      });
      refreshingRef.current = false;
      setIsRefreshing(false);
      if (result._tag === "Success") {
        const serverCheckedAt = latestProviderCheckedAt(
          registry.get(serverEnvironment.providersValueAtom(environmentId)) ??
            EMPTY_SERVER_PROVIDERS,
        );
        registry.set(providerManualRefreshStampAtom(environmentId), {
          refreshedAt: new Date().toISOString(),
          serverCheckedAt,
        });
      } else if (!isAtomCommandInterrupted(result)) {
        console.warn("Failed to refresh providers", {
          operation: "refresh-providers",
          environmentId,
          ...safeErrorLogAttributes(squashAtomCommandFailure(result)),
        });
      }
    })();
  };

  const enableInstance = async (
    instanceId: ProviderInstanceId,
    next: ProviderInstanceConfig,
  ): Promise<boolean> => {
    const result = await persistProviderInstance({
      operation: "upsert",
      instanceId,
      instance: next,
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not update account`,
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, resolveNow) ?? error.message)
            : gt`The settings update failed.`,
      });
      return false;
    }
    return result._tag !== "Failure";
  };

  const handleAddIsolatedAccount = async (driver: AccountProviderDriver) => {
    if (readOnly || busyDriver !== null) return;
    setBusyDriver(driver);
    await settlePromise(async () => {
      const payload = buildIsolatedAccountCreatePayload({
        driver,
        existingInstances: settings.providerInstances ?? {},
      });
      const result = await persistProviderInstance({
        operation: "create",
        instanceId: payload.instanceId,
        instance: payload.instance,
      });
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Could not add account`,
          description:
            error instanceof Error
              ? (thrownErrorMessage(error, resolveNow) ?? error.message)
              : gt`The settings update failed.`,
        });
        return;
      }
      if (result._tag !== "Failure") {
        openSignIn(payload.instanceId);
      }
    });
    setBusyDriver(null);
  };

  const handleImportCurrentAgyLogin = async () => {
    if (readOnly || busyDriver !== null) return;
    setBusyDriver(ANTIGRAVITY_DRIVER_KIND);
    await settlePromise(async () => {
      const target = resolveAntigravityImportTarget({
        settings,
        serverProviders,
      });
      if (target.kind === "default") {
        if (target.needsUpsert) {
          const saved = await persistProviderInstance({
            operation: "upsert",
            instanceId: target.instanceId,
            instance: target.instance,
          });
          if (saved._tag === "Failure") {
            if (!isAtomCommandInterrupted(saved)) {
              const error = squashAtomCommandFailure(saved);
              toastManager.add({
                type: "error",
                title: gt`Could not enable Antigravity`,
                description:
                  error instanceof Error
                    ? (thrownErrorMessage(error, resolveNow) ?? error.message)
                    : gt`The settings update failed.`,
              });
            }
            return;
          }
        }
      } else {
        const created = await persistProviderInstance({
          operation: "create",
          instanceId: target.instanceId,
          instance: target.instance,
        });
        if (created._tag === "Failure") {
          if (!isAtomCommandInterrupted(created)) {
            const error = squashAtomCommandFailure(created);
            toastManager.add({
              type: "error",
              title: gt`Could not add Antigravity account`,
              description:
                error instanceof Error
                  ? (thrownErrorMessage(error, resolveNow) ?? error.message)
                  : gt`The settings update failed.`,
            });
          }
          return;
        }
      }

      openSignIn(target.instanceId);
      const authResult = await startProviderAuth({
        environmentId,
        input: {
          instanceId: target.instanceId,
          callbackMode: readProviderAuthCallbackMode(environmentId),
          methodId: "import-local-agy",
        },
      });
      if (authResult._tag === "Failure" && !isAtomCommandInterrupted(authResult)) {
        const error = squashAtomCommandFailure(authResult);
        toastManager.add({
          type: "error",
          title: gt`Could not import local agy login`,
          description:
            error instanceof Error
              ? (thrownErrorMessage(error, resolveNow) ?? error.message)
              : gt`Local agy login import failed.`,
        });
      }
    });
    setBusyDriver(null);
  };

  const applyAccountSwitch = async (
    card: ProviderAccountCardModel,
    nextModelSelection: ModelSelection,
    impact: AccountSwitchThreadImpact,
    mode: "restart-idle" | "keep-running",
  ) => {
    setIsSwitchingAccount(true);
    await settlePromise(async () => {
      updateSettings({ defaultModelSelection: nextModelSelection });
      const name = accountName(card);
      const runningCount = impact.runningThreads.length;

      if (mode === "keep-running" || impact.idleThreads.length === 0) {
        if (impact.idleThreads.length > 0 || runningCount > 0) {
          toastManager.add({
            type: "success",
            title: gt`Switched active account`,
            description: gt`New conversations will use ${{ account: name }}. Existing sessions will stay on their current account.`,
          });
        }
        return;
      }

      const results = await Promise.all(
        impact.idleThreads.map((thread) =>
          setThreadModelSelection({
            environmentId,
            input: {
              threadId: thread.id,
              modelSelection: thread.nextModelSelection,
            },
          }),
        ),
      );
      const restartedCount = results.filter((result) => result._tag === "Success").length;
      const failedCount = results.length - restartedCount;
      const summaryParts: Array<string> = [];
      if (restartedCount > 0) {
        summaryParts.push(
          m(
            msg`${plural(
              { count: restartedCount },
              {
                one: part`Switched ${{ count: restartedCount }} idle session.`,
                other: part`Switched ${{ count: restartedCount }} idle sessions.`,
              },
            )}`,
          ),
        );
      }
      if (runningCount > 0) {
        summaryParts.push(
          m(
            msg`${plural(
              { count: runningCount },
              {
                one: part`${{ count: runningCount }} active session kept running.`,
                other: part`${{ count: runningCount }} active sessions kept running.`,
              },
            )}`,
          ),
        );
      }
      if (failedCount > 0) {
        summaryParts.push(
          m(
            msg`${plural(
              { count: failedCount },
              {
                one: part`${{ count: failedCount }} session could not be switched.`,
                other: part`${{ count: failedCount }} sessions could not be switched.`,
              },
            )}`,
          ),
        );
      }
      toastManager.add({
        type: failedCount > 0 ? "warning" : "success",
        title: gt`Switched active account to ${{ account: name }}`,
        ...(summaryParts.length > 0 ? { description: summaryParts.join(" ") } : {}),
      });
    });
    setIsSwitchingAccount(false);
  };

  const handleSelectCard = (card: ProviderAccountCardModel) => {
    // Switching to the account in use would only put the default model back to the provider's own.
    if (!card.enabled || !card.isAuthenticated || card.isActive || !canWriteSettings) {
      openSignIn(card.instanceId);
      return;
    }
    if (isSwitchingAccount) return;
    const nextModelSelection = buildAccountSwitchModelSelection(card.instanceId, card.liveProvider);
    if (!nextModelSelection) {
      openSignIn(card.instanceId);
      return;
    }
    const impact = classifyDriverThreadsForAccountSwitch({
      driver: card.driver,
      targetInstanceId: card.instanceId,
      targetLiveProvider: card.liveProvider,
      fallbackModelSelection: nextModelSelection,
      settings,
      serverProviders,
      threads: environmentThreads,
    });
    const hasAffectedThreads = impact.idleThreads.length > 0 || impact.runningThreads.length > 0;
    if (settings.accountSwitchRunningSessions === "prompt" && hasAffectedThreads) {
      setPendingAccountSwitch({
        from:
          accounts.find((account) => account.driver === card.driver && account.isActive) ?? null,
        to: card,
        nextModelSelection,
        impact,
      });
      return;
    }
    const mode =
      settings.accountSwitchRunningSessions === "keep-running" ? "keep-running" : "restart-idle";
    void applyAccountSwitch(card, nextModelSelection, impact, mode);
  };

  const handleCreateFailoverPool = async (section: DriverAccountSectionView) => {
    if (readOnly || !canManagePools || busyDriver !== null) return;
    const payload = buildQuickFailoverPoolCreatePayload({
      driver: section.driver,
      section,
      existingPools: settings.providerPools ?? {},
    });
    if (!payload) {
      openFailoverPools();
      return;
    }
    setBusyDriver(section.driver);
    await settlePromise(async () => {
      const result = await persistProviderPool({
        operation: "create",
        poolId: payload.poolId,
        pool: payload.pool,
      });
      if (result._tag === "Failure") {
        if (isAtomCommandInterrupted(result)) return;
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Could not create account pool`,
          description:
            error instanceof Error
              ? (thrownErrorMessage(error, resolveNow) ?? error.message)
              : gt`The settings update failed.`,
        });
        return;
      }
      toastManager.add({
        type: "success",
        title: gt`Account pool created`,
        description: gt`Your ${{ provider: driverHeadingLabel(section.driver) }} accounts will rotate automatically when one hits a quota limit.`,
      });
    });
    setBusyDriver(null);
  };

  const handleRename = async (card: ProviderAccountCardModel, name: string) => {
    const current = card.explicitInstance;
    if (!current || readOnly) return;
    const next = buildAccountRenameInstance(current, name);
    if (next.displayName === current.displayName) return;
    await enableInstance(card.instanceId, next);
  };

  const handleDeleteCard = async (card: ProviderAccountCardModel) => {
    if (card.isDefault || readOnly) return;
    const name =
      card.displayName ?? card.email ?? PROVIDER_DISPLAY_NAMES[card.driver] ?? String(card.driver);
    const question = gt`Remove the ${{ account: name }} account?`;
    const consequence = gt`Its isolated credentials and saved settings will be removed.`;
    const confirmed = await settlePromise(() =>
      ensureLocalApi().dialogs.confirm(`${question}\n${consequence}`, {
        variant: "destructive",
        confirmLabel: gt`Remove`,
      }),
    );
    if (confirmed._tag !== "Success" || !confirmed.value) return;

    const result = await persistProviderInstance({
      operation: "remove",
      instanceId: card.instanceId,
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not delete account`,
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, resolveNow) ?? error.message)
            : gt`The settings update failed.`,
      });
    }
  };

  const openFailoverPools = () => {
    void navigate({
      to: "/settings/providers",
      hash: "provider-pools",
    });
  };

  return (
    <>
      <SettingsSection
        {...searchableSetting("ai-provider-accounts")}
        variant="plain"
        description={
          <T>
            Stego uses the logins you already have. Add more to switch in one click, or pool them so
            chats move on by themselves when one reaches its limit.
          </T>
        }
        headerAction={
          <div className="flex flex-wrap items-center gap-1.5">
            <SharedTooltipTrigger
              render={
                <Button
                  size="xs"
                  variant="ghost-muted"
                  disabled={isRefreshing || !canRefreshProviders}
                  aria-busy={isRefreshing}
                  onClick={refreshProviders}
                >
                  <RefreshIcon refreshing={isRefreshing} />
                  <span>{isRefreshing ? gt`Refreshing…` : gt`Refresh status`}</span>
                  {!isRefreshing ? (
                    <span className="hidden text-muted-foreground/80 sm:inline">
                      <AccountsLastChecked environmentId={environmentId} />
                    </span>
                  ) : null}
                </Button>
              }
              label={<T>Refresh provider account status</T>}
            />
            <Button size="xs" variant="outline" onClick={openFailoverPools}>
              <T>Manage account pools</T>
            </Button>
          </div>
        }
      >
        {deviceTabs ? (
          <div className="flex min-h-11 min-w-0 items-center gap-2 px-3 sm:px-4">{deviceTabs}</div>
        ) : null}
        {readOnly ? (
          <SettingsGroup divided={false} className="overflow-hidden">
            <SettingsRow
              title={gt`Limited permissions`}
              description={gt`This session can view ${{ environment: environmentLabel }}'s accounts but can't add or modify them.`}
            />
          </SettingsGroup>
        ) : null}
      </SettingsSection>

      {sections.map((section) => (
        <ProviderAccountShelf
          key={section.driver}
          section={section}
          now={now}
          readOnly={readOnly}
          canSelect={canWriteSettings}
          canManagePools={canManagePools}
          canQuickCreatePool={
            buildQuickFailoverPoolCreatePayload({
              driver: section.driver,
              section,
              existingPools: settings.providerPools ?? {},
            }) !== null
          }
          busy={busyDriver !== null || isSwitchingAccount}
          checking={isRefreshing}
          onSelect={handleSelectCard}
          onSignIn={(account) => openSignIn(account.instanceId)}
          onRename={(account, name) => void handleRename(account, name)}
          onRemove={(account) => void handleDeleteCard(account)}
          onAdd={() => void handleAddIsolatedAccount(section.driver)}
          onAddChatGpt={() => setIsChatGptDialogOpen(true)}
          onImport={() => void handleImportCurrentAgyLogin()}
          onCreatePool={() => void handleCreateFailoverPool(section)}
          onOpenPools={openFailoverPools}
        />
      ))}

      <SettingsSection title={gt`For all accounts`}>
        <SettingsRow
          {...searchableSetting("account-switch-running-sessions")}
          description={gt`Controls what happens to running sessions when you switch active accounts.`}
          control={
            <Select
              value={settings.accountSwitchRunningSessions}
              disabled={readOnly || !canWriteSettings}
              onValueChange={(value) => {
                if (value === "restart-idle" || value === "keep-running" || value === "prompt") {
                  updateSettings({ accountSwitchRunningSessions: value });
                }
              }}
            >
              <SelectTrigger
                size="sm"
                className="w-48"
                aria-label={gt`When switching accounts while sessions are running`}
              >
                <SelectValue>{switchPolicyLabel}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="restart-idle">
                  <T>Restart idle sessions</T>
                </SelectItem>
                <SelectItem value="keep-running">
                  <T>Keep running sessions</T>
                </SelectItem>
                <SelectItem value="prompt">
                  <T>Ask every time</T>
                </SelectItem>
              </SelectPopup>
            </Select>
          }
        />
        <SettingsRow
          title={gt`Periodic usage checks`}
          description={gt`Check provider status and quota limits in the background. Turn off to disable background refresh probes.`}
          mobileInlineControl
          control={
            <Switch
              checked={periodicUsageChecksEnabled}
              disabled={readOnly || !canWriteSettings}
              aria-label={gt`Periodic usage checks`}
              onCheckedChange={(enabled) =>
                updateSettings(buildPeriodicUsageChecksPatch(settings, enabled))
              }
            />
          }
        />
      </SettingsSection>

      <SettingsSection title={gt`Other providers`}>
        <SettingsRow
          title={gt`Advanced provider settings`}
          description={
            otherProviders.length > 0 ? (
              <T>
                Configure binary paths, environment variables, custom models, ACP Registry agents,
                and <Var>{otherProviders.length}</Var> other configured provider(s):{" "}
                <Var>{otherProviders.map((entry) => entry.label).join(", ")}</Var>.
              </T>
            ) : (
              <T>
                Configure binary paths, environment variables, custom models, and ACP Registry
                agents in Providers settings.
              </T>
            )
          }
          control={
            <Button
              size="sm"
              variant="outline"
              onClick={() => void navigate({ to: "/settings/providers" })}
            >
              <T>Open Providers settings</T>
              <ArrowRightIcon className="size-3.5" />
            </Button>
          }
        />
      </SettingsSection>

      {pendingAccountSwitch === null ? null : (
        <ProviderAccountSwitchDialog
          pending={pendingAccountSwitch}
          driverName={driverHeadingLabel(pendingAccountSwitch.to.driver)}
          busy={isSwitchingAccount}
          onCancel={() => setPendingAccountSwitch(null)}
          onConfirm={(mode) => {
            const { to, nextModelSelection, impact } = pendingAccountSwitch;
            setPendingAccountSwitch(null);
            void applyAccountSwitch(to, nextModelSelection, impact, mode);
          }}
        />
      )}

      {signIn === null || signInAccount === undefined ? null : (
        <ProviderAccountSignInDialog
          open={signIn.open}
          driverName={driverHeadingLabel(signInAccount.driver)}
          environmentId={environmentId}
          environmentLabel={environmentLabel}
          account={signInAccount}
          readOnly={readOnly}
          onEnableInstance={enableInstance}
          onClose={() => setSignIn({ ...signIn, open: false })}
          onUse={
            canWriteSettings
              ? () => {
                  setSignIn({ ...signIn, open: false });
                  handleSelectCard(signInAccount);
                }
              : undefined
          }
        />
      )}

      {isChatGptDialogOpen && !readOnly ? (
        <AddManagedCodexAccountDialog
          environmentId={environmentId}
          onClose={() => setIsChatGptDialogOpen(false)}
          onAccountCreated={(instanceId) => {
            openSignIn(instanceId);
          }}
        />
      ) : null}
    </>
  );
}
