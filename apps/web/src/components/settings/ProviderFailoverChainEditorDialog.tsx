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
import { ArrowDownIcon, ArrowUpIcon, CheckIcon, ChevronRightIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { m as resolveNow } from "../../i18n/messages";
import { ensureLocalApi } from "../../localApi";
import { cn } from "../../lib/utils";
import {
  driverDisplayLabel,
  poolDisplayName,
  POOL_ID_MAX_CHARS,
  POOL_ID_PATTERN,
} from "../../providerPools";
import { readEnvironmentScope } from "../../state/session";
import { serverEnvironment } from "../../state/server";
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
import { toastManager } from "../ui/toast";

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

  const poolEntries = Object.entries(pools);
  const orderedSelected = selectedPoolIds
    .map((poolId) => poolEntries.find(([candidate]) => candidate === poolId))
    .filter((entry) => entry !== undefined);
  const unselected = poolEntries.filter(
    ([poolId, pool]) => pool.enabled && !selectedPoolIds.includes(poolId),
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
        { variant: "destructive" },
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
              Continue a conversation on the next account pool when the previous one runs out on{" "}
              <Var>{environmentLabel}</Var>. Start on the first pool to use this chain; switching to
              a different provider sends the conversation history and uses extra tokens.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-5">
            <Field label={gt`Name`} description={gt`Shown in provider settings.`}>
              <Input
                value={displayName}
                placeholder={defaultName}
                onChange={(event) => setDisplayName(event.target.value)}
              />
            </Field>

            <Field
              label={gt`Fallback order`}
              description={gt`The first pool is used first. Later pools can belong to other providers.`}
            >
              <div className="flex flex-col gap-1">
                {orderedSelected.map(([poolId, pool], index) => (
                  <PoolPickRow
                    key={poolId}
                    poolId={poolId}
                    pool={pool}
                    selected
                    canMoveUp={index > 0}
                    canMoveDown={index < orderedSelected.length - 1}
                    onToggle={() => togglePool(poolId)}
                    onMove={(direction) => movePool(poolId, direction)}
                  />
                ))}
                {unselected.map(([poolId, pool]) => (
                  <PoolPickRow
                    key={poolId}
                    poolId={poolId}
                    pool={pool}
                    selected={false}
                    canMoveUp={false}
                    canMoveDown={false}
                    onToggle={() => togglePool(poolId)}
                    onMove={() => undefined}
                  />
                ))}
                {poolEntries.filter(([, pool]) => pool.enabled).length === 0 ? (
                  <p className="px-1 py-2 text-xs text-muted-foreground">
                    <T>Create enabled pools first, then order them here.</T>
                  </p>
                ) : null}
              </div>
              {showHopsError ? (
                <p className="text-xs text-destructive">{hopsError ?? primaryError}</p>
              ) : null}
            </Field>

            {target.mode === "create" ? (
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
                      <Field
                        label={gt`Chain ID`}
                        description={gt`Internal identifier used in settings. Generated automatically from the name.`}
                      >
                        <Input
                          value={chainIdOverride ?? rawChainId}
                          aria-label={gt`Chain ID`}
                          aria-invalid={showChainIdError || undefined}
                          onChange={(event) => setChainIdOverride(event.target.value)}
                        />
                        {showChainIdError ? (
                          <p role="alert" className="text-xs text-destructive">
                            {chainIdError}
                          </p>
                        ) : null}
                      </Field>
                    </div>
                  </CollapsiblePanel>
                </Collapsible>
              </div>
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
              <Trash2Icon className="size-3.5" aria-hidden />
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

function PoolPickRow({
  poolId,
  pool,
  selected,
  canMoveUp,
  canMoveDown,
  onToggle,
  onMove,
}: {
  readonly poolId: string;
  readonly pool: ProviderPoolConfig;
  readonly selected: boolean;
  readonly canMoveUp: boolean;
  readonly canMoveDown: boolean;
  readonly onToggle: () => void;
  readonly onMove: (direction: -1 | 1) => void;
}) {
  const gt = useGT();
  const name = poolDisplayName(ProviderPoolId.make(poolId), pool);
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
        aria-label={gt`Toggle ${{ pool: name }}`}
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
          driverKind={pool.driver}
          displayName={name}
          accentColor={pool.accentColor}
          className="size-5"
          iconClassName="size-4"
        />
        <span className="min-w-0 flex-1 truncate text-sm text-foreground">{name}</span>
        <span className="hidden shrink-0 text-2xs text-muted-foreground sm:inline">
          {driverDisplayLabel(pool.driver)}
        </span>
      </button>
      {selected ? (
        <span className="flex shrink-0 items-center">
          <Button
            size="icon-micro"
            variant="ghost-muted"
            disabled={!canMoveUp}
            aria-label={gt`Move ${{ pool: name }} up`}
            onClick={() => onMove(-1)}
          >
            <ArrowUpIcon className="size-3.5" />
          </Button>
          <Button
            size="icon-micro"
            variant="ghost-muted"
            disabled={!canMoveDown}
            aria-label={gt`Move ${{ pool: name }} down`}
            onClick={() => onMove(1)}
          >
            <ArrowDownIcon className="size-3.5" />
          </Button>
        </span>
      ) : null}
    </div>
  );
}
