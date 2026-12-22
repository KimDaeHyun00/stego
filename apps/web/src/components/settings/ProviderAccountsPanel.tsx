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
  type AccountSwitchRunningSessionsPolicy,
  type EnvironmentId,
  type ModelSelection,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
  resolveEnvironmentMachineKind,
} from "@stego-dev/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, Var, msg, part, plural, useGT, useMessages } from "gt-react";
import {
  ArrowRightIcon,
  CheckIcon,
  DownloadIcon,
  LayersIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useContext, useRef, useState, type ReactNode } from "react";

import { isDesktopLocalConnectionTarget } from "../../connection/desktopLocal";
import { useRelativeTimeState } from "../../hooks/useRelativeTimeState";
import {
  useEnvironmentSettings,
  usePersistEnvironmentProviderInstanceMutation,
  usePersistEnvironmentProviderPoolMutation,
  useUpdateEnvironmentSettings,
} from "../../hooks/useSettings";
import { m as resolveNow, type MessageResolver } from "../../i18n/messages";
import { cn } from "../../lib/utils";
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
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import {
  ConnectionStatusDot,
  connectionPhaseDotClassName,
  connectionPhasePingClassName,
} from "../ConnectionStatusDot";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogAction,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../ui/empty";
import { Input } from "../ui/input";
import { RefreshIcon } from "../ui/refresh-icon";
import { ScrollArea } from "../ui/scroll-area";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { AddManagedCodexAccountDialog, CodexSetupSection } from "./CodexSetupSection";
import { readCodexSetupMode } from "./CodexSetupSection.logic";
import { ExpandableText } from "./ExpandableText";
import {
  ACCOUNT_PROVIDER_DRIVERS,
  ANTIGRAVITY_DRIVER_KIND,
  CLAUDE_DRIVER_KIND,
  CODEX_DRIVER_KIND,
  buildAccountRenameInstance,
  buildAccountSwitchModelSelection,
  buildDriverAccountSectionView,
  buildIsolatedAccountCreatePayload,
  buildOtherProvidersSummary,
  buildPeriodicUsageChecksPatch,
  buildQuickFailoverPoolCreatePayload,
  classifyDriverThreadsForAccountSwitch,
  filterAccountCards,
  isPeriodicUsageChecksEnabled,
  resolveAntigravityImportTarget,
  resolveEnvironmentPlatformLabel,
  type AccountProviderDriver,
  type AccountSwitchThreadImpact,
  type AccountUsageWindowSummary,
  type DriverAccountSectionView,
  type ProviderAccountCardModel,
} from "./ProviderAccountsPanel.logic";
import { ProviderAuthenticationSection } from "./ProviderAuthenticationSection";
import {
  buildProviderEnvironmentOptions,
  classifyProviderEnvironmentAccess,
  resolveRemoteOperateAccess,
  resolveSelectedProviderEnvironmentId,
  type ProviderEnvironmentAccess,
  type ProviderOperateAccess,
} from "./ProviderSettingsPanel.logic";
import { ProviderSetupSection, readAntigravityAuthMethod } from "./ProviderSetupSection";
import { readProviderAuthCallbackMode } from "./providerSignInRouting";
import { RedactedSensitiveText } from "./RedactedSensitiveText";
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
                        pingClassName={connectionPhasePingClassName(environment.connection.phase)}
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

function driverSectionAnchorId(driver: AccountProviderDriver) {
  if (driver === CLAUDE_DRIVER_KIND) return "accounts-claude" as const;
  if (driver === CODEX_DRIVER_KIND) return "accounts-codex" as const;
  return "accounts-antigravity" as const;
}

function driverHeadingLabel(driver: AccountProviderDriver): string {
  if (driver === CLAUDE_DRIVER_KIND) return "Claude";
  if (driver === CODEX_DRIVER_KIND) return "Codex";
  return "Antigravity";
}

function UsageMiniBadges({
  windows,
}: {
  readonly windows: ReadonlyArray<AccountUsageWindowSummary>;
}) {
  const gt = useGT();
  if (windows.length === 0) return null;
  return (
    <div className="flex shrink-0 items-center gap-2">
      {windows.map((window) => {
        const tone =
          window.remainingPercent <= 10
            ? "bg-destructive"
            : window.remainingPercent <= 25
              ? "bg-warning"
              : "bg-success";
        return (
          <SharedTooltipTrigger
            key={window.id}
            render={
              <span
                className="inline-flex items-center gap-1.5 rounded-md border border-border/60 bg-muted/30 px-1.5 py-0.5 text-2xs tabular-nums text-muted-foreground"
                aria-label={gt`${{ label: window.label }}: ${{ percent: window.remainingPercent }}% left`}
              >
                <span className="font-medium text-foreground/85">{window.shortLabel}</span>
                <span
                  aria-hidden
                  className="relative h-1 w-8 overflow-hidden rounded-full bg-muted"
                >
                  <span
                    className={cn("absolute inset-y-0 left-0 rounded-full", tone)}
                    style={{ width: `${window.remainingPercent}%` }}
                  />
                </span>
                <span>{window.remainingPercent}%</span>
              </span>
            }
            label={gt`${{ label: window.label }}: ${{ percent: window.remainingPercent }}% remaining`}
          />
        );
      })}
    </div>
  );
}

function configuredBinaryPath(config: unknown): string {
  if (config === null || typeof config !== "object" || !("binaryPath" in config)) return "";
  return typeof config.binaryPath === "string" ? config.binaryPath.trim() : "";
}

function InlineAccountAuthPanel({
  environmentId,
  environmentLabel,
  card,
  readOnly,
  onEnableInstance,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly card: ProviderAccountCardModel;
  readonly readOnly: boolean;
  readonly onEnableInstance: (
    instanceId: ProviderInstanceId,
    instance: ProviderInstanceConfig,
  ) => Promise<boolean>;
}) {
  const gt = useGT();
  const instance = card.explicitInstance ?? { driver: card.driver };
  const codexSetupMode =
    card.driver === CODEX_DRIVER_KIND ? readCodexSetupMode(instance.config) : null;

  if (card.driver === CODEX_DRIVER_KIND && codexSetupMode === "managed") {
    return (
      <CodexSetupSection
        environmentId={environmentId}
        instanceId={card.instanceId}
        provider={card.liveProvider}
        mode="managed"
        enabled={card.enabled}
        readOnly={readOnly}
        onModeChange={(setupMode) => {
          void onEnableInstance(card.instanceId, {
            ...instance,
            enabled: true,
            config: {
              ...(instance.config !== null && typeof instance.config === "object"
                ? instance.config
                : {}),
              enabled: true,
              setupMode,
            },
          });
        }}
      />
    );
  }

  if (card.driver === ANTIGRAVITY_DRIVER_KIND && (!card.enabled || !card.liveProvider?.installed)) {
    return (
      <ProviderSetupSection
        environmentId={environmentId}
        environmentLabel={environmentLabel}
        instanceId={card.instanceId}
        provider={card.liveProvider}
        binaryPath={configuredBinaryPath(instance.config)}
        authMethod={readAntigravityAuthMethod(instance.config)}
        enabled={card.enabled}
        readOnly={readOnly}
        onEnable={() => void onEnableInstance(card.instanceId, { ...instance, enabled: true })}
        displayName={card.displayName ?? "Antigravity"}
        managedRuntime
      />
    );
  }

  if (!card.liveProvider) {
    return (
      <SettingsRow
        title={gt`Account`}
        description={gt`Preparing sign-in for this account on ${{ environment: environmentLabel }}…`}
      />
    );
  }

  return (
    <ProviderAuthenticationSection
      key={`${environmentId}:${card.instanceId}`}
      environmentId={environmentId}
      environmentLabel={environmentLabel}
      instanceId={card.instanceId}
      provider={card.liveProvider}
      readOnly={readOnly}
    />
  );
}

function AccountRowCard({
  environmentId,
  environmentLabel,
  card,
  driverName,
  readOnly,
  busy,
  expanded,
  editing,
  renameDraft,
  onRenameDraftChange,
  onStartRename,
  onCommitRename,
  onCancelRename,
  onToggleAuth,
  onSelect,
  onDelete,
  onEnableInstance,
  onQuickImportAgy,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly card: ProviderAccountCardModel;
  readonly driverName: string;
  readonly readOnly: boolean;
  readonly busy: boolean;
  readonly expanded: boolean;
  readonly editing: boolean;
  readonly renameDraft: string;
  readonly onRenameDraftChange: (value: string) => void;
  readonly onStartRename?: (() => void) | undefined;
  readonly onCommitRename?: (() => void) | undefined;
  readonly onCancelRename?: (() => void) | undefined;
  readonly onToggleAuth: () => void;
  readonly onSelect: () => void;
  readonly onDelete?: (() => void) | undefined;
  readonly onEnableInstance: (
    instanceId: ProviderInstanceId,
    instance: ProviderInstanceConfig,
  ) => Promise<boolean>;
  readonly onQuickImportAgy?: (() => void) | undefined;
}) {
  const gt = useGT();
  const titleText = card.isDefault
    ? card.email
      ? gt`System default: ${{ email: card.email }}`
      : gt`System default`
    : (card.displayName ?? card.email ?? String(card.instanceId));
  const showDetailEmail = !card.isDefault && Boolean(card.email) && Boolean(card.displayName);
  const detailParts: string[] = [];
  if (card.authTypeLabel) detailParts.push(card.authTypeLabel);
  if (card.organizationLabel) detailParts.push(card.organizationLabel);
  if (!card.isDefault && card.displayName && !card.email) {
    detailParts.push(String(card.instanceId));
  }
  const showDefaultSubtitle = card.isDefault && detailParts.length === 0;
  const showQuickImportAgy =
    card.isDefault &&
    card.driver === ANTIGRAVITY_DRIVER_KIND &&
    (!card.enabled || !card.isAuthenticated) &&
    !readOnly &&
    onQuickImportAgy !== undefined;

  return (
    <div
      data-account-card={card.instanceId}
      className={cn(
        "@container rounded-lg border transition-colors",
        card.needsSignIn
          ? "border-warning/45 bg-warning/5"
          : card.isActive
            ? "border-foreground/20 bg-accent/20"
            : "border-border/70 bg-background/50 hover:border-border hover:bg-accent/10",
      )}
    >
      <div className="relative flex min-w-0 items-center justify-between gap-2.5 px-3 py-2.5 @max-[28rem]:flex-col @max-[28rem]:items-start">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {editing ? (
              <div className="relative z-10 flex min-w-0 flex-1 items-center gap-1">
                <Input
                  size="compact"
                  autoFocus
                  aria-label={gt`Account name`}
                  value={renameDraft}
                  disabled={busy}
                  className="max-w-60"
                  onChange={(event) => onRenameDraftChange(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                    if (event.key === "Enter") {
                      event.preventDefault();
                      onCommitRename?.();
                    } else if (event.key === "Escape") {
                      event.preventDefault();
                      onCancelRename?.();
                    }
                  }}
                />
                <Button
                  size="icon-micro"
                  variant="ghost-muted"
                  disabled={busy}
                  aria-label={gt`Save account name`}
                  onClick={() => onCommitRename?.()}
                >
                  <CheckIcon className="size-3" />
                </Button>
                <Button
                  size="icon-micro"
                  variant="ghost-muted"
                  disabled={busy}
                  aria-label={gt`Cancel rename`}
                  onClick={() => onCancelRename?.()}
                >
                  <XIcon className="size-3" />
                </Button>
              </div>
            ) : (
              <button
                type="button"
                data-account-card-primary=""
                disabled={busy}
                onClick={onSelect}
                className="min-w-0 cursor-pointer truncate rounded-sm text-left text-sm font-medium text-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring after:absolute after:inset-0 after:rounded-lg disabled:cursor-default"
              >
                {titleText}
              </button>
            )}

            <Badge variant="secondary" size="sm">
              {card.environmentBadge}
            </Badge>
            {!card.isDefault && card.profileKind === "chatgpt" ? (
              <Badge variant="info" size="sm">
                <T>ChatGPT</T>
              </Badge>
            ) : !card.isDefault && card.profileKind === "isolated" ? (
              <Badge variant="outline" size="sm">
                <T>Isolated</T>
              </Badge>
            ) : null}
            {card.isActive ? (
              <Badge variant="success" size="sm">
                <CheckIcon className="size-2.5" strokeWidth={2.5} aria-hidden />
                <T>Active</T>
              </Badge>
            ) : null}
            {card.needsSignIn ? (
              <Badge variant="warning" size="sm">
                <T>Sign in required</T>
              </Badge>
            ) : !card.enabled ? (
              <Badge variant="outline" size="sm">
                <T>Disabled</T>
              </Badge>
            ) : null}
            {card.poolNames.map((poolName) => (
              <Badge key={poolName} variant="info" size="sm">
                <LayersIcon className="size-2.5" aria-hidden />
                <span className="max-w-32 truncate">{poolName}</span>
              </Badge>
            ))}
          </div>

          {showDetailEmail || detailParts.length > 0 || showDefaultSubtitle ? (
            <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground">
              {showDetailEmail && card.email ? (
                <span className="relative z-10 inline-flex min-w-0 max-w-full">
                  <RedactedSensitiveText
                    value={card.email}
                    ariaLabel={gt`Toggle account email visibility`}
                    revealTooltip={gt`Click to reveal email`}
                    hideTooltip={gt`Click to hide email`}
                    className="max-w-full truncate"
                  />
                </span>
              ) : null}
              {showDetailEmail && detailParts.length > 0 ? <span aria-hidden>·</span> : null}
              {detailParts.length > 0 ? (
                <span className="truncate">{detailParts.join(" · ")}</span>
              ) : showDefaultSubtitle ? (
                <span className="truncate">
                  <T>
                    Use your current <Var>{card.environmentBadge}</Var> <Var>{driverName}</Var>{" "}
                    login.
                  </T>
                </span>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="relative z-10 flex shrink-0 items-center justify-end gap-2 @max-[28rem]:w-full">
          <UsageMiniBadges windows={card.usageWindows} />
          {showQuickImportAgy ? (
            <Button size="xs" variant="outline" disabled={busy} onClick={onQuickImportAgy}>
              <DownloadIcon className="size-3" />
              <T>Import agy login</T>
            </Button>
          ) : null}
          <div className="flex shrink-0 items-center gap-0.5 @max-[28rem]:ms-auto">
            {!card.isDefault && !readOnly && onStartRename ? (
              <SharedTooltipTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    disabled={busy}
                    aria-label={gt`Rename ${{ account: titleText }}`}
                    onClick={onStartRename}
                  >
                    <PencilIcon className="size-3.5" />
                  </Button>
                }
                label={<T>Rename account</T>}
              />
            ) : null}
            <SharedTooltipTrigger
              render={
                <Button
                  size="icon-xs"
                  variant={expanded ? "secondary" : "ghost-muted"}
                  disabled={busy}
                  aria-expanded={expanded}
                  aria-label={gt`Sign in or re-authenticate ${{ account: titleText }}`}
                  onClick={onToggleAuth}
                >
                  <RefreshCwIcon className="size-3.5" />
                </Button>
              }
              label={<T>Sign in / Re-authenticate</T>}
            />
            {!card.isDefault && !readOnly && onDelete ? (
              <SharedTooltipTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost-destructive"
                    disabled={busy}
                    aria-label={gt`Delete ${{ account: titleText }}`}
                    onClick={onDelete}
                  >
                    <Trash2Icon className="size-3.5" />
                  </Button>
                }
                label={<T>Delete account</T>}
              />
            ) : null}
          </div>
        </div>
      </div>

      {expanded ? (
        <div className="border-t border-border/50 bg-card/40 [&_[data-slot=settings-row]]:rounded-none">
          <InlineAccountAuthPanel
            environmentId={environmentId}
            environmentLabel={environmentLabel}
            card={card}
            readOnly={readOnly}
            onEnableInstance={onEnableInstance}
          />
        </div>
      ) : null}
    </div>
  );
}

function DriverAccountsSection({
  environmentId,
  environmentLabel,
  section,
  readOnly,
  canWriteSettings,
  canManagePools,
  canQuickCreatePool,
  busyDriver,
  expandedAuthIds,
  editingInstanceId,
  renameDraft,
  periodicUsageChecksEnabled,
  accountSwitchPolicy,
  isFirstSwitchPolicySection,
  onRenameDraftChange,
  onStartRename,
  onCommitRename,
  onCancelRename,
  onToggleAuth,
  onSelectCard,
  onDeleteCard,
  onEnableInstance,
  onAddIsolatedAccount,
  onOpenChatGptAccountDialog,
  onImportCurrentAgyLogin,
  onCreateFailoverPool,
  onOpenFailoverPools,
  onTogglePeriodicUsageChecks,
  onChangeAccountSwitchPolicy,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly section: DriverAccountSectionView;
  readonly readOnly: boolean;
  readonly canWriteSettings: boolean;
  readonly canManagePools: boolean;
  readonly canQuickCreatePool: boolean;
  readonly busyDriver: AccountProviderDriver | null;
  readonly expandedAuthIds: ReadonlySet<ProviderInstanceId>;
  readonly editingInstanceId: ProviderInstanceId | null;
  readonly renameDraft: string;
  readonly periodicUsageChecksEnabled: boolean;
  readonly accountSwitchPolicy: AccountSwitchRunningSessionsPolicy;
  readonly isFirstSwitchPolicySection: boolean;
  readonly onRenameDraftChange: (value: string) => void;
  readonly onStartRename: (card: ProviderAccountCardModel) => void;
  readonly onCommitRename: (card: ProviderAccountCardModel) => void;
  readonly onCancelRename: () => void;
  readonly onToggleAuth: (instanceId: ProviderInstanceId) => void;
  readonly onSelectCard: (card: ProviderAccountCardModel) => void;
  readonly onDeleteCard: (card: ProviderAccountCardModel) => void;
  readonly onEnableInstance: (
    instanceId: ProviderInstanceId,
    instance: ProviderInstanceConfig,
  ) => Promise<boolean>;
  readonly onAddIsolatedAccount: (driver: AccountProviderDriver) => void;
  readonly onOpenChatGptAccountDialog: () => void;
  readonly onImportCurrentAgyLogin: () => void;
  readonly onCreateFailoverPool: (section: DriverAccountSectionView) => void;
  readonly onOpenFailoverPools: () => void;
  readonly onTogglePeriodicUsageChecks: (enabled: boolean) => void;
  readonly onChangeAccountSwitchPolicy: (policy: AccountSwitchRunningSessionsPolicy) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const searchableSetting = useSearchableSetting();
  const [searchQuery, setSearchQuery] = useState("");
  const searchInputRef = useRef<HTMLInputElement>(null);

  const driverName = driverHeadingLabel(section.driver);
  const busy = busyDriver === section.driver;
  const trimmedQuery = searchQuery.trim();
  const filteredAccounts = filterAccountCards(section.managedAccounts, searchQuery);
  const showPeriodicUsageChecks =
    section.driver === CLAUDE_DRIVER_KIND || section.driver === ANTIGRAVITY_DRIVER_KIND;

  const policyLabel = (policy: AccountSwitchRunningSessionsPolicy) => {
    switch (policy) {
      case "restart-idle":
        return gt`Restart idle sessions`;
      case "keep-running":
        return gt`Keep running sessions`;
      case "prompt":
        return gt`Ask every time`;
    }
  };

  return (
    <SettingsSection
      id={searchableSetting(driverSectionAnchorId(section.driver)).id}
      title={driverName}
      icon={
        <ProviderInstanceIcon
          driverKind={section.driver}
          displayName={driverName}
          iconClassName="size-4"
        />
      }
      description={
        <T>
          Optional. Stego can use your normal login; add accounts to switch quickly or group them
          into auto-switching account pools.
        </T>
      }
      headerAction={
        section.canOpenFailoverPool ? (
          section.poolsForDriver.length > 0 ? (
            <Button size="xs" variant="outline" onClick={onOpenFailoverPools}>
              <LayersIcon className="size-3.5" />
              {m(
                msg`${plural(
                  { count: section.pooledAccountCount },
                  {
                    one: part`${{ count: section.pooledAccountCount }} account in pool`,
                    other: part`${{ count: section.pooledAccountCount }} accounts in pool`,
                  },
                )}`,
              )}
            </Button>
          ) : canQuickCreatePool && !readOnly && canManagePools ? (
            <Button
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={() => onCreateFailoverPool(section)}
            >
              <LayersIcon className="size-3.5" />
              <T>Create account pool</T>
            </Button>
          ) : (
            <Button size="xs" variant="outline" onClick={onOpenFailoverPools}>
              <LayersIcon className="size-3.5" />
              {gt`Open account pools`}
            </Button>
          )
        ) : null
      }
    >
      <div className="space-y-3 px-3 py-3 sm:px-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0 space-y-0.5">
            <h3 className="text-sm font-medium text-foreground">
              <T>Accounts</T>
            </h3>
            <p className="text-xs text-muted-foreground">
              <T>
                Showing accounts for <Var>{environmentLabel}</Var>. New accounts are isolated
                automatically.
              </T>
            </p>
          </div>
          {!readOnly ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {section.driver === CLAUDE_DRIVER_KIND ? (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy}
                  onClick={() => onAddIsolatedAccount(CLAUDE_DRIVER_KIND)}
                >
                  <PlusIcon className="size-3" />
                  <T>Add account</T>
                </Button>
              ) : null}
              {section.driver === CODEX_DRIVER_KIND ? (
                <>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={onOpenChatGptAccountDialog}
                  >
                    <PlusIcon className="size-3" />
                    <T>Add ChatGPT account</T>
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() => onAddIsolatedAccount(CODEX_DRIVER_KIND)}
                  >
                    <PlusIcon className="size-3" />
                    <T>Add CLI account</T>
                  </Button>
                </>
              ) : null}
              {section.driver === ANTIGRAVITY_DRIVER_KIND ? (
                <>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={onImportCurrentAgyLogin}
                  >
                    <DownloadIcon className="size-3" />
                    <T>Import current agy login</T>
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() => onAddIsolatedAccount(ANTIGRAVITY_DRIVER_KIND)}
                  >
                    <PlusIcon className="size-3" />
                    <T>Add account</T>
                  </Button>
                </>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="space-y-2">
          <AccountRowCard
            environmentId={environmentId}
            environmentLabel={environmentLabel}
            card={section.systemDefault}
            driverName={driverName}
            readOnly={readOnly}
            busy={busy}
            expanded={expandedAuthIds.has(section.systemDefault.instanceId)}
            editing={false}
            renameDraft=""
            onRenameDraftChange={() => undefined}
            onToggleAuth={() => onToggleAuth(section.systemDefault.instanceId)}
            onSelect={() => onSelectCard(section.systemDefault)}
            onEnableInstance={onEnableInstance}
            onQuickImportAgy={
              section.driver === ANTIGRAVITY_DRIVER_KIND ? onImportCurrentAgyLogin : undefined
            }
          />

          {section.managedAccounts.length > 0 ? (
            <div className="space-y-2">
              <div className="flex h-8.5 w-full items-center gap-2 rounded-md border border-border/70 bg-muted/20 ps-2.5 pe-2 transition-colors focus-within:border-ring focus-within:ring-2 focus-within:ring-inset focus-within:ring-ring/24">
                <SearchIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={searchQuery}
                  onChange={(event) => setSearchQuery(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape" && searchQuery) {
                      event.preventDefault();
                      event.stopPropagation();
                      setSearchQuery("");
                    }
                  }}
                  placeholder={gt`Search accounts…`}
                  aria-label={gt`Search ${{ provider: driverName }} accounts`}
                  className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
                />
                <span aria-hidden className="shrink-0 text-2xs tabular-nums text-muted-foreground">
                  {trimmedQuery
                    ? gt`${{ matched: filteredAccounts.length }} of ${{ total: section.managedAccounts.length }}`
                    : section.managedAccounts.length}
                </span>
                {searchQuery ? (
                  <Button
                    type="button"
                    size="icon-tiny"
                    variant="ghost-muted"
                    aria-label={gt`Clear search`}
                    onClick={() => {
                      setSearchQuery("");
                      searchInputRef.current?.focus();
                    }}
                  >
                    <XIcon className="size-3" />
                  </Button>
                ) : null}
              </div>

              {filteredAccounts.length === 0 ? (
                <div className="flex flex-wrap items-center justify-center gap-2 rounded-md border border-dashed border-border/70 px-3 py-4 text-center text-xs text-muted-foreground">
                  <span>
                    <T>
                      No accounts match “<Var>{trimmedQuery}</Var>”
                    </T>
                  </span>
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      setSearchQuery("");
                      searchInputRef.current?.focus();
                    }}
                  >
                    <T>Clear</T>
                  </Button>
                </div>
              ) : (
                <div className="space-y-2">
                  {filteredAccounts.map((card) => (
                    <AccountRowCard
                      key={card.instanceId}
                      environmentId={environmentId}
                      environmentLabel={environmentLabel}
                      card={card}
                      driverName={driverName}
                      readOnly={readOnly}
                      busy={busy}
                      expanded={expandedAuthIds.has(card.instanceId)}
                      editing={editingInstanceId === card.instanceId}
                      renameDraft={editingInstanceId === card.instanceId ? renameDraft : ""}
                      onRenameDraftChange={onRenameDraftChange}
                      onStartRename={() => onStartRename(card)}
                      onCommitRename={() => onCommitRename(card)}
                      onCancelRename={onCancelRename}
                      onToggleAuth={() => onToggleAuth(card.instanceId)}
                      onSelect={() => onSelectCard(card)}
                      onDelete={() => onDeleteCard(card)}
                      onEnableInstance={onEnableInstance}
                    />
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="rounded-md border border-dashed border-border/70 px-3 py-3 text-xs text-muted-foreground">
              <T>
                No additional <Var>{driverName}</Var> accounts yet. Stego uses your system default{" "}
                <Var>{driverName}</Var> login until you add one.
              </T>
            </div>
          )}
        </div>
      </div>

      {showPeriodicUsageChecks ? (
        <SettingsRow
          title={gt`Periodic usage checks`}
          description={gt`Check provider status and quota limits in the background. Turn off to disable background refresh probes.`}
          mobileInlineControl
          control={
            <Switch
              checked={periodicUsageChecksEnabled}
              disabled={readOnly || !canWriteSettings}
              aria-label={gt`Periodic usage checks (${{ provider: driverName }})`}
              onCheckedChange={(checked) => onTogglePeriodicUsageChecks(checked)}
            />
          }
        />
      ) : null}

      <SettingsRow
        id={
          isFirstSwitchPolicySection
            ? searchableSetting("account-switch-running-sessions").id
            : undefined
        }
        title={gt`When switching accounts while sessions are running`}
        description={gt`Controls what happens to running sessions when you switch active accounts.`}
        control={
          <Select
            value={accountSwitchPolicy}
            disabled={readOnly || !canWriteSettings}
            onValueChange={(value) => {
              if (value === "restart-idle" || value === "keep-running" || value === "prompt") {
                onChangeAccountSwitchPolicy(value);
              }
            }}
          >
            <SelectTrigger
              size="sm"
              className="w-48"
              aria-label={gt`When switching accounts while sessions are running (${{ provider: driverName }})`}
            >
              <SelectValue>{policyLabel(accountSwitchPolicy)}</SelectValue>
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
    </SettingsSection>
  );
}

interface PendingAccountSwitch {
  readonly card: ProviderAccountCardModel;
  readonly nextModelSelection: ModelSelection;
  readonly impact: AccountSwitchThreadImpact;
}

function accountCardDisplayLabel(card: ProviderAccountCardModel): string {
  if (card.isDefault) {
    return card.email ? `${card.email}` : driverHeadingLabel(card.driver);
  }
  return card.displayName ?? card.email ?? String(card.instanceId);
}

function AccountSwitchConfirmDialog({
  pending,
  busy,
  onCancel,
  onConfirm,
}: {
  readonly pending: PendingAccountSwitch | null;
  readonly busy: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: (mode: "restart-idle" | "keep-running") => void;
}) {
  const gt = useGT();
  const m = useMessages();
  if (!pending) return null;
  const driverName = driverHeadingLabel(pending.card.driver);
  const accountName = accountCardDisplayLabel(pending.card);
  const idleCount = pending.impact.idleThreads.length;
  const runningCount = pending.impact.runningThreads.length;
  const previewIdle = pending.impact.idleThreads.slice(0, 4);
  const extraIdleCount = Math.max(0, idleCount - previewIdle.length);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onCancel();
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{gt`Switch ${{ provider: driverName }} account?`}</DialogTitle>
          <DialogDescription>
            <T>
              Switch the active <Var>{driverName}</Var> account to <Var>{accountName}</Var>. Choose
              how to handle existing sessions on this environment.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {idleCount > 0 ? (
            <div className="space-y-1.5 rounded-lg border border-border/70 bg-muted/20 p-3">
              <div className="flex items-center justify-between gap-2 text-xs font-medium text-foreground">
                <span>
                  {m(
                    msg`${plural(
                      { count: idleCount },
                      {
                        one: part`${{ count: idleCount }} idle session ready to switch`,
                        other: part`${{ count: idleCount }} idle sessions ready to switch`,
                      },
                    )}`,
                  )}
                </span>
              </div>
              <ul className="space-y-1 text-xs text-muted-foreground">
                {previewIdle.map((thread) => (
                  <li key={thread.id} className="truncate">
                    • {thread.title || String(thread.id)}
                  </li>
                ))}
                {extraIdleCount > 0 ? (
                  <li className="text-muted-foreground/80">
                    {gt`and ${{ count: extraIdleCount }} more`}
                  </li>
                ) : null}
              </ul>
            </div>
          ) : null}
          {runningCount > 0 ? (
            <div className="rounded-lg border border-warning/40 bg-warning/5 p-3 text-xs text-muted-foreground">
              {m(
                msg`${plural(
                  { count: runningCount },
                  {
                    one: part`${{ count: runningCount }} active session is currently running and will keep its current account so in-progress work is not interrupted.`,
                    other: part`${{ count: runningCount }} active sessions are currently running and will keep their current accounts so in-progress work is not interrupted.`,
                  },
                )}`,
              )}
            </div>
          ) : null}
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={onCancel}>
            <T>Cancel</T>
          </Button>
          <Button variant="outline" disabled={busy} onClick={() => onConfirm("keep-running")}>
            <T>Keep existing sessions</T>
          </Button>
          {idleCount > 0 ? (
            <DialogAction disabled={busy} onClick={() => onConfirm("restart-idle")}>
              <T>Restart idle sessions</T>
            </DialogAction>
          ) : null}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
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
  const [expandedAuthIds, setExpandedAuthIds] = useState<ReadonlySet<ProviderInstanceId>>(
    () => new Set(initialExpandedInstanceId ? [initialExpandedInstanceId] : []),
  );
  const [editingInstanceId, setEditingInstanceId] = useState<ProviderInstanceId | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [isChatGptDialogOpen, setIsChatGptDialogOpen] = useState(false);
  const [pendingAccountSwitch, setPendingAccountSwitch] = useState<PendingAccountSwitch | null>(
    null,
  );
  const [isSwitchingAccount, setIsSwitchingAccount] = useState(false);

  const environmentPlatformLabel = resolveEnvironmentPlatformLabel(platformOs, environmentLabel);
  const periodicUsageChecksEnabled = isPeriodicUsageChecksEnabled(settings);
  const sections = ACCOUNT_PROVIDER_DRIVERS.map((driver) =>
    buildDriverAccountSectionView({
      driver,
      settings,
      serverProviders,
      environmentPlatformLabel,
    }),
  );
  const otherProviders = buildOtherProvidersSummary({ settings, serverProviders });

  const expandAuthPanel = (instanceId: ProviderInstanceId) => {
    setExpandedAuthIds((previous) => {
      if (previous.has(instanceId)) return previous;
      const next = new Set(previous);
      next.add(instanceId);
      return next;
    });
  };

  const toggleAuthPanel = (instanceId: ProviderInstanceId) => {
    setExpandedAuthIds((previous) => {
      const next = new Set(previous);
      if (next.has(instanceId)) next.delete(instanceId);
      else next.add(instanceId);
      return next;
    });
  };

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
        expandAuthPanel(payload.instanceId);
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

      expandAuthPanel(target.instanceId);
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
      const accountName = accountCardDisplayLabel(card);
      const runningCount = impact.runningThreads.length;

      if (mode === "keep-running" || impact.idleThreads.length === 0) {
        if (impact.idleThreads.length > 0 || runningCount > 0) {
          toastManager.add({
            type: "success",
            title: gt`Switched active account`,
            description: gt`New conversations will use ${{ account: accountName }}. Existing sessions will stay on their current account.`,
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
        title: gt`Switched active account to ${{ account: accountName }}`,
        ...(summaryParts.length > 0 ? { description: summaryParts.join(" ") } : {}),
      });
    });
    setIsSwitchingAccount(false);
  };

  const handleSelectCard = (card: ProviderAccountCardModel) => {
    if (!card.enabled || !card.isAuthenticated) {
      expandAuthPanel(card.instanceId);
      return;
    }
    if (!canWriteSettings || isSwitchingAccount) return;
    const nextModelSelection = buildAccountSwitchModelSelection(card.instanceId, card.liveProvider);
    if (!nextModelSelection) {
      expandAuthPanel(card.instanceId);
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
      setPendingAccountSwitch({ card, nextModelSelection, impact });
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

  const handleStartRename = (card: ProviderAccountCardModel) => {
    setEditingInstanceId(card.instanceId);
    setRenameDraft(card.displayName ?? card.email ?? "");
  };

  const handleCommitRename = async (card: ProviderAccountCardModel) => {
    const current = card.explicitInstance;
    setEditingInstanceId(null);
    if (!current || readOnly) return;
    const next = buildAccountRenameInstance(current, renameDraft);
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
      ensureLocalApi().dialogs.confirm(`${question}\n${consequence}`, { variant: "destructive" }),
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
            Optional. Stego can use your normal login; add isolated accounts for quick switching or
            auto-switching account pools.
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
              <LayersIcon className="size-3.5" />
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

      {sections.map((section, index) => (
        <DriverAccountsSection
          key={section.driver}
          environmentId={environmentId}
          environmentLabel={environmentLabel}
          section={section}
          readOnly={readOnly}
          canWriteSettings={canWriteSettings}
          canManagePools={canManagePools}
          canQuickCreatePool={
            buildQuickFailoverPoolCreatePayload({
              driver: section.driver,
              section,
              existingPools: settings.providerPools ?? {},
            }) !== null
          }
          busyDriver={busyDriver}
          expandedAuthIds={expandedAuthIds}
          editingInstanceId={editingInstanceId}
          renameDraft={renameDraft}
          periodicUsageChecksEnabled={periodicUsageChecksEnabled}
          accountSwitchPolicy={settings.accountSwitchRunningSessions}
          isFirstSwitchPolicySection={index === 0}
          onRenameDraftChange={setRenameDraft}
          onStartRename={handleStartRename}
          onCommitRename={(card) => void handleCommitRename(card)}
          onCancelRename={() => setEditingInstanceId(null)}
          onToggleAuth={toggleAuthPanel}
          onSelectCard={handleSelectCard}
          onDeleteCard={(card) => void handleDeleteCard(card)}
          onEnableInstance={enableInstance}
          onAddIsolatedAccount={(driver) => void handleAddIsolatedAccount(driver)}
          onOpenChatGptAccountDialog={() => setIsChatGptDialogOpen(true)}
          onImportCurrentAgyLogin={() => void handleImportCurrentAgyLogin()}
          onCreateFailoverPool={(targetSection) => void handleCreateFailoverPool(targetSection)}
          onOpenFailoverPools={openFailoverPools}
          onTogglePeriodicUsageChecks={(enabled) =>
            updateSettings(buildPeriodicUsageChecksPatch(settings, enabled))
          }
          onChangeAccountSwitchPolicy={(policy) =>
            updateSettings({ accountSwitchRunningSessions: policy })
          }
        />
      ))}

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

      <AccountSwitchConfirmDialog
        pending={pendingAccountSwitch}
        busy={isSwitchingAccount}
        onCancel={() => setPendingAccountSwitch(null)}
        onConfirm={(mode) => {
          const target = pendingAccountSwitch;
          setPendingAccountSwitch(null);
          if (!target) return;
          void applyAccountSwitch(target.card, target.nextModelSelection, target.impact, mode);
        }}
      />

      {isChatGptDialogOpen && !readOnly ? (
        <AddManagedCodexAccountDialog
          environmentId={environmentId}
          onClose={() => setIsChatGptDialogOpen(false)}
          onAccountCreated={(instanceId) => {
            expandAuthPanel(instanceId);
          }}
        />
      ) : null}
    </>
  );
}
