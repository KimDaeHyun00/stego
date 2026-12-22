import { thrownErrorMessage } from "@stego-dev/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@stego-dev/client-runtime/state/runtime";
import {
  AuthProvidersManageScope,
  defaultInstanceIdForDriver,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderPoolId,
  type EnvironmentId,
  type ProviderInstanceConfig,
  type ProviderPoolConfig,
  isManagedDriverAllowed,
} from "@stego-dev/contracts";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CheckIcon,
  ChevronRightIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react";
import { useState } from "react";

import {
  derivePoolId,
  driverDisplayLabel,
  POOL_STRATEGIES,
  poolStrategyDescription,
  poolStrategyLabel,
  validatePoolId,
} from "../../providerPools";
import { usePersistEnvironmentProviderPoolMutation } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { m as resolveNow } from "../../i18n/messages";
import { ensureLocalApi } from "../../localApi";
import { normalizeProviderAccentColor } from "../../providerInstances";
import { useManagedPolicy } from "../../state/managedPolicy";
import { readEnvironmentScope } from "../../state/session";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { AddProviderInstanceDialog } from "./AddProviderInstanceDialog";
import { providerClients } from "./providerDriverMeta";

export interface PoolEditorTarget {
  readonly mode: "create" | "edit";
  readonly poolId?: ProviderPoolId;
  /** Preselected driver for the create flow, e.g. from a quick-create row. */
  readonly driverPreset?: ProviderDriverKind;
}

interface MemberRowModel {
  readonly instanceId: ProviderInstanceId;
  readonly displayName: string;
  readonly accentColor?: string | undefined;
}

function memberDisplayName(
  instanceId: ProviderInstanceId,
  instance: ProviderInstanceConfig | undefined,
  driver: ProviderDriverKind,
): string {
  const explicit = instance?.displayName?.trim();
  if (explicit) return explicit;
  if ((instanceId as string) === (defaultInstanceIdForDriver(driver) as string)) {
    return driverDisplayLabel(driver);
  }
  return humanizeInstanceId(instanceId);
}

function humanizeInstanceId(instanceId: ProviderInstanceId): string {
  const humanized = String(instanceId)
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
    .replace(/\b\w/g, (char) => char.toUpperCase());
  return humanized.length > 0 ? humanized : String(instanceId);
}

const DEFAULT_EXHAUSTION_THRESHOLD_PERCENT = 95;
const MIN_EXHAUSTION_THRESHOLD_PERCENT = 50;
const MAX_EXHAUSTION_THRESHOLD_PERCENT = 100;

function parseExhaustionThresholdPercent(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  if (parsed < MIN_EXHAUSTION_THRESHOLD_PERCENT || parsed > MAX_EXHAUSTION_THRESHOLD_PERCENT) {
    return null;
  }
  return parsed;
}

function Field({
  label,
  description,
  children,
}: {
  readonly label: string;
  readonly description?: string;
  readonly children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-sm font-medium text-foreground">{label}</span>
      {description ? <p className="text-xs text-muted-foreground">{description}</p> : null}
      {children}
    </div>
  );
}

export function ProviderPoolEditorDialog({
  open,
  environmentId,
  environmentLabel,
  target,
  pools,
  instances,
  onOpenChange,
}: {
  readonly open: boolean;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly target: PoolEditorTarget;
  readonly pools: Readonly<Record<string, ProviderPoolConfig>>;
  readonly instances: Readonly<Record<string, ProviderInstanceConfig>>;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const persistPool = usePersistEnvironmentProviderPoolMutation(environmentId);
  const managedPolicy = useManagedPolicy(environmentId);
  const editing =
    target.mode === "edit" && target.poolId !== undefined
      ? pools[target.poolId as string]
      : undefined;

  const driverOptions = providerClients.definitions
    .map((definition) => definition.driverKind)
    .filter((driver) => isManagedDriverAllowed(managedPolicy, driver));
  const [driver, setDriver] = useState<ProviderDriverKind>(
    () =>
      editing?.driver ??
      target.driverPreset ??
      driverOptions[0] ??
      ProviderDriverKind.make("codex"),
  );
  const [displayName, setDisplayName] = useState(() => editing?.displayName ?? "");
  const [poolIdOverride, setPoolIdOverride] = useState<string | null>(null);
  const [memberIds, setMemberIds] = useState<ReadonlyArray<ProviderInstanceId>>(
    () => editing?.memberInstanceIds ?? [],
  );
  const [strategy, setStrategy] = useState<ProviderPoolConfig["strategy"]>(
    () => editing?.strategy ?? "leastUsed",
  );
  const [autoFailover, setAutoFailover] = useState(() => editing?.autoFailover ?? true);
  const [stickyThread, setStickyThread] = useState(() => editing?.stickyThread ?? true);
  const initialThresholdPercent = Math.round(
    (editing?.exhaustionThreshold ?? DEFAULT_EXHAUSTION_THRESHOLD_PERCENT / 100) * 100,
  );
  const [exhaustionThresholdText, setExhaustionThresholdText] = useState(() =>
    String(initialThresholdPercent),
  );
  const [advancedOpen, setAdvancedOpen] = useState(
    () =>
      (editing?.exhaustionThreshold !== undefined &&
        initialThresholdPercent !== DEFAULT_EXHAUSTION_THRESHOLD_PERCENT) ||
      editing?.stickyThread === false,
  );
  const [hasAttemptedSubmit, setHasAttemptedSubmit] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [addAccountOpen, setAddAccountOpen] = useState(false);

  const existingIds = new Set(Object.keys(pools));
  const defaultName = `${driverDisplayLabel(driver)} pool`;
  const rawPoolId =
    target.mode === "edit" && target.poolId !== undefined
      ? (target.poolId as string)
      : (poolIdOverride ?? derivePoolId(driver, displayName.trim() || defaultName, existingIds));
  const poolIdError = target.mode === "edit" ? null : validatePoolId(rawPoolId, existingIds, m);
  const showPoolIdError = hasAttemptedSubmit && poolIdError !== null;

  // The driver's default slot is a valid member even without a settings entry.
  const defaultSlotId = defaultInstanceIdForDriver(driver);
  const driverInstances: MemberRowModel[] = [];
  const seen = new Set<string>();
  const configuredEntries = Object.entries(instances).filter(
    ([, instance]) => instance.driver === driver,
  );
  const hasExplicitDefault = configuredEntries.some(([id]) => id === String(defaultSlotId));
  const pushMember = (instanceId: ProviderInstanceId, instance?: ProviderInstanceConfig) => {
    if (seen.has(instanceId as string)) return;
    seen.add(instanceId as string);
    driverInstances.push({
      instanceId,
      displayName: memberDisplayName(instanceId, instance, driver),
      ...(normalizeProviderAccentColor(instance?.accentColor)
        ? { accentColor: normalizeProviderAccentColor(instance?.accentColor) }
        : {}),
    });
  };
  if (!hasExplicitDefault) pushMember(defaultSlotId, undefined);
  for (const [rawId, instance] of configuredEntries) {
    pushMember(ProviderInstanceId.make(rawId), instance);
  }
  // Editing can reference instances that no longer exist; keep them visible so they can be dropped.
  for (const instanceId of memberIds) {
    if (!seen.has(instanceId as string)) {
      pushMember(instanceId, instances[instanceId as string]);
    }
  }

  const orderedSelected = memberIds
    .map((instanceId) => driverInstances.find((row) => row.instanceId === instanceId))
    .filter((row) => row !== undefined);
  const unselected = driverInstances.filter((row) => !memberIds.includes(row.instanceId));

  const toggleMember = (instanceId: ProviderInstanceId) => {
    setMemberIds((current) =>
      current.includes(instanceId)
        ? current.filter((candidate) => candidate !== instanceId)
        : [...current, instanceId],
    );
  };
  const moveMember = (instanceId: ProviderInstanceId, direction: -1 | 1) => {
    setMemberIds((current) => {
      const index = current.indexOf(instanceId);
      const nextIndex = index + direction;
      if (index < 0 || nextIndex < 0 || nextIndex >= current.length) return current;
      const next = [...current];
      const [entry] = next.splice(index, 1);
      next.splice(nextIndex, 0, entry!);
      return next;
    });
  };

  const membersError = memberIds.length === 0 ? gt`Select at least one account.` : null;
  const showMembersError = hasAttemptedSubmit && membersError !== null;
  const parsedThresholdPercent = parseExhaustionThresholdPercent(exhaustionThresholdText);
  const thresholdError =
    parsedThresholdPercent === null ? gt`Enter a whole number between 50 and 100.` : null;
  const showThresholdError = hasAttemptedSubmit && thresholdError !== null;

  const handleSave = async () => {
    if (!readEnvironmentScope(environmentId, AuthProvidersManageScope)) return;
    if (isSaving) return;
    setHasAttemptedSubmit(true);
    if (poolIdError !== null || parsedThresholdPercent === null) {
      setAdvancedOpen(true);
    }
    if (poolIdError !== null || membersError !== null || parsedThresholdPercent === null) return;
    const resolvedPoolId =
      target.mode === "edit" && target.poolId !== undefined
        ? target.poolId
        : ProviderPoolId.make(rawPoolId);
    const trimmedName = displayName.trim();
    const shouldPersistThreshold =
      parsedThresholdPercent !== DEFAULT_EXHAUSTION_THRESHOLD_PERCENT ||
      editing?.exhaustionThreshold !== undefined;
    const exhaustionThreshold = Number((parsedThresholdPercent / 100).toFixed(2));
    const pool: ProviderPoolConfig = {
      driver,
      ...(trimmedName.length > 0 && trimmedName !== resolvedPoolId
        ? { displayName: trimmedName }
        : {}),
      ...(editing?.accentColor !== undefined ? { accentColor: editing.accentColor } : {}),
      memberInstanceIds: memberIds,
      strategy,
      autoFailover,
      stickyThread,
      enabled: editing?.enabled ?? true,
      ...(shouldPersistThreshold ? { exhaustionThreshold } : {}),
    };
    setIsSaving(true);
    const result = await persistPool({
      operation: target.mode === "create" ? "create" : "upsert",
      poolId: resolvedPoolId,
      pool,
    });
    if (result._tag === "Failure") {
      setIsSaving(false);
      if (isAtomCommandInterrupted(result)) return;
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not save pool`,
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, resolveNow) ?? error.message)
            : gt`The settings update failed.`,
      });
      return;
    }
    toastManager.add({
      type: "success",
      title: target.mode === "create" ? gt`Pool created` : gt`Pool updated`,
    });
    onOpenChange(false);
  };

  const handleDelete = async () => {
    if (target.mode !== "edit" || target.poolId === undefined) return;
    if (!readEnvironmentScope(environmentId, AuthProvidersManageScope)) return;
    const confirmed = await settlePromise(() =>
      ensureLocalApi().dialogs.confirm(
        `${gt`Remove this pool?`}\n${resolveNow(msg("The accounts stay configured; only routing across them stops."))}`,
        { variant: "destructive" },
      ),
    );
    if (confirmed._tag !== "Success" || !confirmed.value) return;
    const result = await persistPool({ operation: "remove", poolId: target.poolId });
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not remove pool`,
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, resolveNow) ?? error.message)
            : gt`The settings update failed.`,
      });
      return;
    }
    toastManager.add({ type: "success", title: gt`Pool removed` });
    onOpenChange(false);
  };

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>
              {target.mode === "create" ? <T>Create pool</T> : <T>Edit pool</T>}
            </DialogTitle>
            <DialogDescription>
              <T>
                Route threads across several <Var>{environmentLabel}</Var> accounts of one provider.
                When one account hits its usage limit, the thread switches automatically to another.
              </T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-5">
              {target.mode === "create" ? (
                <Field label={gt`Provider`}>
                  <Select
                    value={driver}
                    onValueChange={(value) => {
                      // Switching drivers invalidates the member list; the picks restart.
                      setDriver(ProviderDriverKind.make(value as string));
                      setMemberIds([]);
                    }}
                  >
                    <SelectTrigger aria-label={gt`Provider`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectPopup>
                      {driverOptions.map((option) => (
                        <SelectItem key={option} value={option}>
                          {driverDisplayLabel(option)}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </Field>
              ) : null}

              <Field label={gt`Name`} description={gt`Shown in the model picker.`}>
                <Input
                  value={displayName}
                  placeholder={defaultName}
                  onChange={(event) => setDisplayName(event.target.value)}
                />
              </Field>

              <Field
                label={gt`Accounts`}
                description={gt`All accounts in a pool share the same provider. Order is used when Priority order is selected.`}
              >
                <div className="flex flex-col gap-1">
                  {orderedSelected.map((row, index) => (
                    <MemberRow
                      key={row.instanceId}
                      row={row}
                      driver={driver}
                      selected
                      canMoveUp={index > 0}
                      canMoveDown={index < orderedSelected.length - 1}
                      onToggle={() => toggleMember(row.instanceId)}
                      onMove={(direction) => moveMember(row.instanceId, direction)}
                    />
                  ))}
                  {unselected.map((row) => (
                    <MemberRow
                      key={row.instanceId}
                      row={row}
                      driver={driver}
                      selected={false}
                      canMoveUp={false}
                      canMoveDown={false}
                      onToggle={() => toggleMember(row.instanceId)}
                      onMove={() => undefined}
                    />
                  ))}
                  {driverInstances.length === 0 ? (
                    <p className="px-1 py-2 text-xs text-muted-foreground">
                      <T>No accounts of this provider yet.</T>
                    </p>
                  ) : null}
                </div>
                {showMembersError ? (
                  <p className="text-xs text-destructive">{membersError}</p>
                ) : null}
                <div>
                  <Button size="xs" variant="outline" onClick={() => setAddAccountOpen(true)}>
                    <PlusIcon className="size-3" aria-hidden />
                    <T>Add account</T>
                  </Button>
                </div>
              </Field>

              <Field label={gt`Strategy`} description={poolStrategyDescription(strategy, m)}>
                <Select
                  value={strategy}
                  onValueChange={(value) => setStrategy(value as ProviderPoolConfig["strategy"])}
                >
                  <SelectTrigger aria-label={gt`Strategy`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectPopup>
                    {POOL_STRATEGIES.map((option) => (
                      <SelectItem key={option} value={option}>
                        {poolStrategyLabel(option, m)}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </Field>

              <div className="flex items-center justify-between gap-4">
                <div className="flex flex-col gap-0.5">
                  <span className="text-sm font-medium text-foreground">
                    <T>Auto-switch on limit</T>
                  </span>
                  <p className="text-xs text-muted-foreground">
                    <T>Continue the thread on another account when one reaches its usage limit.</T>
                  </p>
                </div>
                <Switch
                  checked={autoFailover}
                  onCheckedChange={(checked) => setAutoFailover(checked === true)}
                  aria-label={gt`Auto-switch on limit`}
                />
              </div>

              <div className="border-t border-border/60 pt-3">
                <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
                  <CollapsibleTrigger className="group flex w-full items-center gap-1.5 rounded-md py-1 text-left text-xs font-medium text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
                    <ChevronRightIcon
                      aria-hidden
                      className="size-3.5 shrink-0 transition-transform duration-150 group-data-panel-open:rotate-90 motion-reduce:transition-none"
                    />
                    <T>Advanced settings</T>
                  </CollapsibleTrigger>
                  <CollapsiblePanel>
                    <div className="flex flex-col gap-5 pt-4">
                      {target.mode === "create" ? (
                        <Field
                          label={gt`Pool ID`}
                          description={gt`Internal identifier used in settings. Generated automatically from the name.`}
                        >
                          <Input
                            value={poolIdOverride ?? rawPoolId}
                            aria-label={gt`Pool ID`}
                            aria-invalid={showPoolIdError || undefined}
                            onChange={(event) => setPoolIdOverride(event.target.value)}
                          />
                          {showPoolIdError ? (
                            <p role="alert" className="text-xs text-destructive">
                              {poolIdError}
                            </p>
                          ) : null}
                        </Field>
                      ) : null}

                      <Field
                        label={gt`Rotation threshold`}
                        description={gt`Switch away from an account once its usage reaches this percentage (50–100%). Default is 95%.`}
                      >
                        <div className="flex items-center gap-2">
                          <Input
                            type="number"
                            inputMode="numeric"
                            min={MIN_EXHAUSTION_THRESHOLD_PERCENT}
                            max={MAX_EXHAUSTION_THRESHOLD_PERCENT}
                            step={1}
                            value={exhaustionThresholdText}
                            aria-label={gt`Rotation threshold`}
                            aria-invalid={showThresholdError || undefined}
                            className="w-24"
                            onChange={(event) => setExhaustionThresholdText(event.target.value)}
                          />
                          <span aria-hidden className="text-xs text-muted-foreground">
                            %
                          </span>
                        </div>
                        {showThresholdError ? (
                          <p role="alert" className="text-xs text-destructive">
                            {thresholdError}
                          </p>
                        ) : null}
                      </Field>

                      <div className="flex items-center justify-between gap-4">
                        <div className="flex flex-col gap-0.5">
                          <span className="text-sm font-medium text-foreground">
                            <T>Keep threads on one account</T>
                          </span>
                          <p className="text-xs text-muted-foreground">
                            <T>
                              Stay on the same account throughout a conversation for faster replies
                              and lower token use. Turn off to pick a fresh account on each message
                              or background worker.
                            </T>
                          </p>
                        </div>
                        <Switch
                          checked={stickyThread}
                          onCheckedChange={(checked) => setStickyThread(checked === true)}
                          aria-label={gt`Keep threads on one account`}
                        />
                      </div>
                    </div>
                  </CollapsiblePanel>
                </Collapsible>
              </div>
            </div>
          </DialogPanel>
          <DialogFooter>
            {target.mode === "edit" ? (
              <Button
                variant="ghost-destructive"
                disabled={isSaving}
                onClick={() => void handleDelete()}
              >
                <Trash2Icon className="size-3.5" aria-hidden />
                <T>Remove pool</T>
              </Button>
            ) : null}
            <div className="ms-auto flex gap-2">
              <Button variant="outline" disabled={isSaving} onClick={() => onOpenChange(false)}>
                <T>Cancel</T>
              </Button>
              <Button disabled={isSaving} onClick={() => void handleSave()}>
                {isSaving ? (
                  <T>Saving…</T>
                ) : target.mode === "create" ? (
                  <T>Create pool</T>
                ) : (
                  <T>Save pool</T>
                )}
              </Button>
            </div>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
      {addAccountOpen ? (
        <AddProviderInstanceDialog
          open
          environmentId={environmentId}
          environmentLabel={environmentLabel}
          onOpenChange={setAddAccountOpen}
          onCreated={(instanceId, createdDriver) => {
            if (createdDriver === driver) {
              setMemberIds((current) =>
                current.includes(instanceId) ? current : [...current, instanceId],
              );
            }
          }}
        />
      ) : null}
    </>
  );
}

function MemberRow({
  row,
  driver,
  selected,
  canMoveUp,
  canMoveDown,
  onToggle,
  onMove,
}: {
  readonly row: MemberRowModel;
  readonly driver: ProviderDriverKind;
  readonly selected: boolean;
  readonly canMoveUp: boolean;
  readonly canMoveDown: boolean;
  readonly onToggle: () => void;
  readonly onMove: (direction: -1 | 1) => void;
}) {
  const gt = useGT();
  return (
    <div
      className={cn(
        "flex items-center gap-2 rounded-lg px-2 py-1.5 ring-1 ring-transparent",
        selected && "bg-primary/6 ring-primary/30",
      )}
    >
      <button
        type="button"
        role="checkbox"
        aria-checked={selected}
        aria-label={gt`Toggle ${{ account: row.displayName }}`}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        onClick={onToggle}
      >
        <span
          aria-hidden
          className={cn(
            "grid size-4 shrink-0 place-items-center rounded-sm border border-input",
            selected && "border-primary bg-primary text-primary-foreground",
          )}
        >
          {selected ? <CheckIcon className="size-3" /> : null}
        </span>
        <ProviderInstanceIcon
          driverKind={driver}
          displayName={row.displayName}
          accentColor={row.accentColor}
          showBadge={row.accentColor !== undefined}
          className="size-5"
          iconClassName="size-4"
        />
        <span className="min-w-0 flex-1 truncate text-sm text-foreground">{row.displayName}</span>
        <span className="hidden shrink-0 font-mono text-2xs text-muted-foreground sm:inline">
          {row.instanceId}
        </span>
      </button>
      {selected ? (
        <span className="flex shrink-0 items-center">
          <Button
            size="icon-micro"
            variant="ghost-muted"
            disabled={!canMoveUp}
            aria-label={gt`Move ${{ account: row.displayName }} up`}
            onClick={() => onMove(-1)}
          >
            <ArrowUpIcon className="size-3.5" />
          </Button>
          <Button
            size="icon-micro"
            variant="ghost-muted"
            disabled={!canMoveDown}
            aria-label={gt`Move ${{ account: row.displayName }} down`}
            onClick={() => onMove(1)}
          >
            <ArrowDownIcon className="size-3.5" />
          </Button>
        </span>
      ) : null}
    </div>
  );
}
