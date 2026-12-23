import { thrownErrorMessage } from "@stego-dev/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@stego-dev/client-runtime/state/runtime";
import {
  AuthProvidersManageScope,
  ProviderFailoverChainId,
  ProviderPoolId,
  type EnvironmentId,
  type ProviderFailoverChainConfig,
  type ProviderPoolConfig,
} from "@stego-dev/contracts";
import {
  deriveAvailableInstanceId,
  deriveInstanceId,
} from "@stego-dev/client-runtime/provider-instance-ids";
import { useAtomCommand } from "../../state/use-atom-command";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { Trash2Icon } from "lucide-react";
import { useState } from "react";

import { m as resolveNow } from "../../i18n/messages";
import { ensureLocalApi } from "../../localApi";
import {
  driverDisplayLabel,
  poolDisplayName,
  POOL_ID_MAX_CHARS,
  POOL_ID_PATTERN,
} from "../../providerPools";
import { readEnvironmentScope } from "../../state/session";
import { serverEnvironment } from "../../state/server";
import { Button } from "../ui/button";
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
import { toastManager } from "../ui/toast";
import { EditorAdvanced, EditorField, PickList, type PickItem } from "./PoolEditorParts";

export interface ChainEditorTarget {
  readonly mode: "create" | "edit";
  readonly chainId?: ProviderFailoverChainId;
}

function validateChainId(
  id: string,
  existing: ReadonlySet<string>,
  resolve: ReturnType<typeof useMessages>,
): string | null {
  if (id.length === 0) return resolve(msg("Chain ID is required."));
  if (id.length > POOL_ID_MAX_CHARS) {
    return resolve(msg("Chain ID must be 64 characters or fewer."));
  }
  if (!POOL_ID_PATTERN.test(id)) {
    return resolve(
      msg("Chain ID must start with a letter and use only letters, digits, '-', or '_'."),
    );
  }
  if (existing.has(id)) return resolve(msg("A fallback chain with this ID already exists."));
  return null;
}

function deriveChainId(label: string, existing: ReadonlySet<string>): string {
  return deriveAvailableInstanceId(
    (candidate) => deriveInstanceId("chain", candidate) || "failover_chain",
    label,
    existing,
  );
}

export function ProviderFailoverChainEditorDialog({
  open,
  environmentId,
  environmentLabel,
  target,
  chains,
  pools,
  onOpenChange,
}: {
  readonly open: boolean;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly target: ChainEditorTarget;
  readonly chains: Readonly<Record<string, ProviderFailoverChainConfig>>;
  readonly pools: Readonly<Record<string, ProviderPoolConfig>>;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const editing =
    target.mode === "edit" && target.chainId !== undefined
      ? chains[target.chainId as string]
      : undefined;
  const [displayName, setDisplayName] = useState(() => editing?.displayName ?? "");
  const [chainIdOverride, setChainIdOverride] = useState<string | null>(null);
  const [selectedPoolIds, setSelectedPoolIds] = useState<ReadonlyArray<string>>(() =>
    (editing?.hops ?? [])
      .map((hop) => hop.poolId)
      .filter((poolId): poolId is ProviderPoolId => poolId !== undefined)
      .map(String),
  );
  const [hasAttemptedSubmit, setHasAttemptedSubmit] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  const existingIds = new Set(
    Object.keys(chains).filter((id) => target.mode !== "edit" || id !== String(target.chainId)),
  );
  const defaultName = gt`Fallback chain`;
  const rawChainId =
    target.mode === "edit" && target.chainId !== undefined
      ? (target.chainId as string)
      : (chainIdOverride ?? deriveChainId(displayName.trim() || defaultName, existingIds));
  const chainIdError = target.mode === "edit" ? null : validateChainId(rawChainId, existingIds, m);
  const showChainIdError = hasAttemptedSubmit && chainIdError !== null;

  const toItem = (poolId: string, pool: ProviderPoolConfig): PickItem => ({
    id: poolId,
    driver: pool.driver,
    name: poolDisplayName(ProviderPoolId.make(poolId), pool),
    detail: driverDisplayLabel(pool.driver),
  });
  const picked = selectedPoolIds.flatMap((poolId) => {
    const pool = pools[poolId];
    return pool === undefined ? [] : [toItem(poolId, pool)];
  });
  const rest = Object.entries(pools).flatMap(([poolId, pool]) =>
    pool.enabled && !selectedPoolIds.includes(poolId) ? [toItem(poolId, pool)] : [],
  );
  const hopsError =
    selectedPoolIds.length < 2 ? gt`Pick at least two pools in fallback order.` : null;
  const duplicatePrimary = Object.entries(chains).some(
    ([otherId, chain]) =>
      otherId !== String(target.chainId) &&
      chain.hops[0]?.poolId !== undefined &&
      selectedPoolIds[0] !== undefined &&
      String(chain.hops[0].poolId) === selectedPoolIds[0],
  );
  const primaryError = duplicatePrimary
    ? gt`Another chain already starts on this pool. Pick a different primary pool.`
    : null;
  const showHopsError = hasAttemptedSubmit && (hopsError !== null || primaryError !== null);

  const togglePool = (poolId: string) => {
    setSelectedPoolIds((current) =>
      current.includes(poolId)
        ? current.filter((candidate) => candidate !== poolId)
        : [...current, poolId],
    );
  };
  const movePool = (poolId: string, direction: -1 | 1) => {
    setSelectedPoolIds((current) => {
      const index = current.indexOf(poolId);
      const nextIndex = index + direction;
      if (index < 0 || nextIndex < 0 || nextIndex >= current.length) return current;
      const next = [...current];
      const [entry] = next.splice(index, 1);
      next.splice(nextIndex, 0, entry!);
      return next;
    });
  };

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

  const handleSave = async () => {
    if (!readEnvironmentScope(environmentId, AuthProvidersManageScope)) return;
    if (isSaving) return;
    setHasAttemptedSubmit(true);
    if (chainIdError !== null) {
      setAdvancedOpen(true);
    }
    if (chainIdError !== null || hopsError !== null || primaryError !== null) return;
    const resolvedChainId =
      target.mode === "edit" && target.chainId !== undefined
        ? target.chainId
        : ProviderFailoverChainId.make(rawChainId);
    const trimmedName = displayName.trim();
    const config: ProviderFailoverChainConfig = {
      ...(trimmedName.length > 0 ? { displayName: trimmedName } : {}),
      hops: selectedPoolIds.map((poolId) => ({ poolId: ProviderPoolId.make(poolId) })),
      enabled: editing?.enabled ?? true,
      returnToPreferred: editing?.returnToPreferred ?? false,
    };
    setIsSaving(true);
    const result = await updateSettings({
      environmentId,
      input: { patch: { providerFailoverChains: { [resolvedChainId]: config } } },
    });
    if (result._tag === "Failure") {
      setIsSaving(false);
      reportFailure(result, gt`Could not save fallback chain`);
      return;
    }
    toastManager.add({
      type: "success",
      title: target.mode === "create" ? gt`Fallback chain created` : gt`Fallback chain updated`,
    });
    onOpenChange(false);
  };

  const handleDelete = async () => {
    if (target.mode !== "edit" || target.chainId === undefined) return;
    if (!readEnvironmentScope(environmentId, AuthProvidersManageScope)) return;
    const confirmed = await settlePromise(() =>
      ensureLocalApi().dialogs.confirm(
        `${gt`Remove this fallback chain?`}\n${resolveNow(msg("The account pools stay configured; only cross-provider auto-switching stops."))}`,
        { variant: "destructive", confirmLabel: gt`Remove` },
      ),
    );
    if (confirmed._tag !== "Success" || !confirmed.value) return;
    const result = await updateSettings({
      environmentId,
      input: { patch: { providerFailoverChains: { [target.chainId]: null } } },
    });
    if (result._tag === "Failure") {
      reportFailure(result, gt`Could not remove fallback chain`);
      return;
    }
    toastManager.add({ type: "success", title: gt`Fallback chain removed` });
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            {target.mode === "create" ? <T>Create fallback chain</T> : <T>Edit fallback chain</T>}
          </DialogTitle>
          <DialogDescription>
            <T>
              When every account in a pool is out on <Var>{environmentLabel}</Var>, chats carry on
              with the next pool. Moving to another provider sends the conversation along, which
              costs extra tokens.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-6">
            <EditorField label={gt`Name`} description={gt`Shown in provider settings.`}>
              <Input
                value={displayName}
                placeholder={defaultName}
                aria-label={gt`Name`}
                onChange={(event) => setDisplayName(event.target.value)}
              />
            </EditorField>

            <EditorField
              label={gt`Fallback order`}
              description={gt`The first pool is used first. Later pools can belong to other providers.`}
              error={showHopsError ? (hopsError ?? primaryError) : null}
            >
              {picked.length + rest.length === 0 ? (
                <p className="glass-panel rounded-lg px-3 py-3 text-sm text-muted-foreground">
                  <T>Create enabled pools first, then order them here.</T>
                </p>
              ) : (
                <PickList
                  ranked
                  picked={picked}
                  rest={rest}
                  onToggle={togglePool}
                  onMove={movePool}
                />
              )}
            </EditorField>

            {target.mode === "create" ? (
              <EditorAdvanced open={advancedOpen} onOpenChange={setAdvancedOpen}>
                <EditorField
                  label={gt`Chain ID`}
                  description={gt`Internal identifier used in settings. Generated automatically from the name.`}
                  error={showChainIdError ? chainIdError : null}
                >
                  <Input
                    value={chainIdOverride ?? rawChainId}
                    aria-label={gt`Chain ID`}
                    aria-invalid={showChainIdError || undefined}
                    onChange={(event) => setChainIdOverride(event.target.value)}
                  />
                </EditorField>
              </EditorAdvanced>
            ) : null}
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
              <T>Remove chain</T>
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
                <T>Create chain</T>
              ) : (
                <T>Save chain</T>
              )}
            </Button>
          </div>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
