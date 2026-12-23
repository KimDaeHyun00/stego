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
import { PlusIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import {
  derivePoolId,
  driverDisplayLabel,
  POOL_STRATEGIES,
  poolStrategyDescription,
  poolStrategyLabel,
  providerAccountName,
  validatePoolId,
} from "../../providerPools";
import { usePersistEnvironmentProviderPoolMutation } from "../../hooks/useSettings";
import { m as resolveNow } from "../../i18n/messages";
import { ensureLocalApi } from "../../localApi";
import { useManagedPolicy } from "../../state/managedPolicy";
import { readEnvironmentScope } from "../../state/session";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Button } from "../ui/button";
import { ChoiceCardText } from "../ui/choice-card";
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
import { SwitchRow, SwitchRows } from "../ui/switch-row";
import { toastManager } from "../ui/toast";
import { AccountMeter } from "./AccountMeter";
import { AddProviderInstanceDialog } from "./AddProviderInstanceDialog";
import {
  EditorAdvanced,
  EditorChoices,
  EditorField,
  PickList,
  type PickItem,
} from "./PoolEditorParts";
import { providerClients } from "./providerDriverMeta";

export interface PoolEditorTarget {
  readonly mode: "create" | "edit";
  readonly poolId?: ProviderPoolId;
  /** Preselected driver for the create flow, e.g. from a quick-create row. */
  readonly driverPreset?: ProviderDriverKind;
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
  const accounts: PickItem[] = [];
  const seen = new Set<string>();
  const configuredEntries = Object.entries(instances).filter(
    ([, instance]) => instance.driver === driver,
  );
  const hasExplicitDefault = configuredEntries.some(([id]) => id === String(defaultSlotId));
  const pushMember = (instanceId: ProviderInstanceId, instance?: ProviderInstanceConfig) => {
    if (seen.has(instanceId as string)) return;
    seen.add(instanceId as string);
    accounts.push({
      id: instanceId,
      driver,
      name: providerAccountName(instanceId, instance, driver, m),
      detail: instanceId,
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

  const picked = memberIds.flatMap(
    (instanceId) => accounts.find((account) => account.id === instanceId) ?? [],
  );
  const rest = accounts.filter((account) => !picked.includes(account));

  const toggleMember = (id: string) => {
    const instanceId = ProviderInstanceId.make(id);
    setMemberIds((current) =>
      current.includes(instanceId)
        ? current.filter((candidate) => candidate !== instanceId)
        : [...current, instanceId],
    );
  };
  const moveMember = (id: string, direction: -1 | 1) => {
    setMemberIds((current) => {
      const index = current.indexOf(ProviderInstanceId.make(id));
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
        { variant: "destructive", confirmLabel: gt`Remove` },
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
        <DialogPopup className="max-w-xl">
          <DialogHeader>
            <DialogTitle>
              {target.mode === "create" ? <T>Create pool</T> : <T>Edit pool</T>}
            </DialogTitle>
            <DialogDescription>
              <T>
                Several accounts of one provider on <Var>{environmentLabel}</Var>, used as one. When
                an account reaches its limit, its chats carry on with another.
              </T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-6">
              {target.mode === "create" ? (
                <EditorField label={gt`Provider`}>
                  <EditorChoices
                    label={gt`Provider`}
                    className="grid-cols-2 sm:grid-cols-3"
                    value={driver as string}
                    onChange={(next) => {
                      // Switching drivers invalidates the member list; the picks restart.
                      setDriver(ProviderDriverKind.make(next));
                      setMemberIds([]);
                    }}
                    options={driverOptions.map((option) => ({
                      value: option as string,
                      content: (
                        <>
                          <ProviderInstanceIcon
                            driverKind={option}
                            displayName={driverDisplayLabel(option)}
                            className="size-4"
                            iconClassName="size-4"
                          />
                          <ChoiceCardText title={driverDisplayLabel(option)} />
                        </>
                      ),
                    }))}
                  />
                </EditorField>
              ) : null}

              <EditorField label={gt`Name`} description={gt`Shown in the model picker.`}>
                <Input
                  value={displayName}
                  placeholder={defaultName}
                  aria-label={gt`Name`}
                  onChange={(event) => setDisplayName(event.target.value)}
                />
              </EditorField>

              <EditorField
                label={gt`Accounts`}
                description={
                  strategy === "priority"
                    ? gt`The first one that is not at its limit takes every new chat.`
                    : gt`Pick the ones that share the work.`
                }
                error={showMembersError ? membersError : null}
              >
                <PickList
                  picked={picked}
                  rest={rest}
                  ranked={strategy === "priority"}
                  onToggle={toggleMember}
                  onMove={moveMember}
                />
                <Button
                  size="xs"
                  variant="outline"
                  className="self-start"
                  onClick={() => setAddAccountOpen(true)}
                >
                  <PlusIcon aria-hidden />
                  <T>Add account</T>
                </Button>
              </EditorField>

              <EditorField label={gt`Strategy`} description={gt`Who takes the next new chat.`}>
                <EditorChoices
                  label={gt`Strategy`}
                  className="grid-cols-1 sm:grid-cols-2"
                  value={strategy}
                  onChange={setStrategy}
                  options={POOL_STRATEGIES.map((option) => ({
                    value: option,
                    content: (
                      <ChoiceCardText
                        title={poolStrategyLabel(option, m)}
                        detail={poolStrategyDescription(option, m)}
                      />
                    ),
                  }))}
                />
              </EditorField>

              <SwitchRows>
                <SwitchRow
                  title={gt`Auto-switch on limit`}
                  detail={gt`Continue the thread on another account when one reaches its usage limit.`}
                  checked={autoFailover}
                  onCheckedChange={setAutoFailover}
                />
              </SwitchRows>

              <EditorAdvanced open={advancedOpen} onOpenChange={setAdvancedOpen}>
                {target.mode === "create" ? (
                  <EditorField
                    label={gt`Pool ID`}
                    description={gt`Internal identifier used in settings. Generated automatically from the name.`}
                    error={showPoolIdError ? poolIdError : null}
                  >
                    <Input
                      value={poolIdOverride ?? rawPoolId}
                      aria-label={gt`Pool ID`}
                      aria-invalid={showPoolIdError || undefined}
                      onChange={(event) => setPoolIdOverride(event.target.value)}
                    />
                  </EditorField>
                ) : null}

                <EditorField
                  label={gt`Rotation threshold`}
                  description={gt`Switch away from an account once its usage reaches this percentage (50–100%). Default is 95%.`}
                  error={showThresholdError ? thresholdError : null}
                >
                  <div className="flex items-center gap-3">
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
                    {parsedThresholdPercent === null ? null : (
                      <AccountMeter
                        className="flex-1"
                        tone="low"
                        percent={parsedThresholdPercent}
                        mark={parsedThresholdPercent}
                      />
                    )}
                  </div>
                </EditorField>

                <SwitchRows>
                  <SwitchRow
                    title={gt`Keep threads on one account`}
                    detail={gt`Stay on the same account throughout a conversation for faster replies and lower token use. Turn off to pick a fresh account on each message or background worker.`}
                    checked={stickyThread}
                    onCheckedChange={setStickyThread}
                  />
                </SwitchRows>
              </EditorAdvanced>
            </div>
          </DialogPanel>
          <DialogFooter>
            {target.mode === "edit" ? (
              <Button
                variant="ghost-destructive"
                disabled={isSaving}
                onClick={() => void handleDelete()}
              >
                <Trash2Icon aria-hidden />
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
