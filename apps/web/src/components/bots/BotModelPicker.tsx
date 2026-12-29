import type { EnvironmentId, ModelSelection, ProjectId } from "@stego-dev/contracts";
import { pickModelSelection } from "@stego-dev/shared/model";
import { T, useGT, useMessages } from "gt-react";
import {
  BrainIcon,
  CheckIcon,
  ChevronsUpDownIcon,
  ChevronUpIcon,
  LayersIcon,
  Link2Icon,
  RotateCcwIcon,
} from "lucide-react";
import { useRef, useState } from "react";

import { cn } from "~/lib/utils";
import { Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import {
  ComposerEffortColumn,
  ComposerSpeedControls,
  describeComposerEffort,
  hasComposerSpeedControls,
} from "../chat/ComposerModelEffort";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import type { TraitsSelectionInput } from "../chat/TraitsPicker";
import { type BotChainPick, useBotModelOptions } from "./botModelOptions";

const MODEL_TRIGGER_STATES = "data-popup-open:bg-accent data-popup-open:text-foreground";
const FOOTER_BUTTON =
  "flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2 text-muted-foreground text-xs outline-none hover:bg-foreground/[0.09] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-popup-open:bg-foreground/[0.09] data-popup-open:text-foreground";

function BotFallbackChainsMenu({
  chains,
  value,
  chainLabel,
  activeChainUnavailable,
  onChange,
}: {
  readonly chains: ReadonlyArray<BotChainPick>;
  readonly value: ModelSelection | null;
  readonly chainLabel: string | null;
  readonly activeChainUnavailable: boolean;
  readonly onChange: (selection: ModelSelection) => void;
}) {
  const gt = useGT();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);

  return (
    <Menu open={menuOpen} modal={false} onOpenChange={setMenuOpen}>
      <MenuTrigger
        render={
          <button
            ref={triggerRef}
            type="button"
            aria-label={
              chainLabel !== null
                ? gt`Fallback chains: ${{ name: chainLabel }}`
                : gt`Fallback chains`
            }
            className={`${FOOTER_BUTTON} max-w-44`}
          />
        }
      >
        <Link2Icon aria-hidden className="size-3.5 shrink-0" />
        <span className="min-w-0 truncate">{chainLabel ?? <T>Fallback chains</T>}</span>
        {activeChainUnavailable ? (
          <span className="shrink-0 text-warning-foreground">
            <T>Unavailable</T>
          </span>
        ) : null}
        <ChevronUpIcon aria-hidden className="size-3 shrink-0" />
      </MenuTrigger>
      <MenuPopup
        side="top"
        align="end"
        onBlur={(event) => {
          const container = event.currentTarget.parentElement ?? event.currentTarget;
          if (
            event.relatedTarget instanceof Node &&
            !container.contains(event.relatedTarget) &&
            !triggerRef.current?.contains(event.relatedTarget)
          ) {
            setMenuOpen(false);
          }
        }}
      >
        <MenuGroup>
          <MenuGroupLabel>
            <T>Fallback chains</T>
          </MenuGroupLabel>
          {chains.length > 0 ? (
            chains.map((chain) => {
              const isActive = value?.chainId === chain.chainId;
              return (
                <MenuItem
                  key={chain.chainId}
                  disabled={chain.selection === null}
                  onClick={() => {
                    if (chain.selection === null) return;
                    // Re-picking the chain already running on the same account and model keeps
                    // its tuned options; a genuinely different target starts clean.
                    const sameTarget =
                      value !== null &&
                      value.instanceId === chain.selection.instanceId &&
                      value.model === chain.selection.model;
                    onChange(
                      sameTarget && value?.options !== undefined
                        ? { ...chain.selection, options: value.options }
                        : chain.selection,
                    );
                    setMenuOpen(false);
                  }}
                >
                  <Link2Icon aria-hidden className="text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">{chain.displayName}</span>
                  {isActive ? (
                    <>
                      <span className="text-xs text-muted-foreground">
                        <T>Active</T>
                      </span>
                      <CheckIcon aria-hidden className="size-3.5 shrink-0" />
                    </>
                  ) : chain.selection === null ? (
                    <span className="text-xs text-muted-foreground">
                      <T>Unavailable</T>
                    </span>
                  ) : null}
                </MenuItem>
              );
            })
          ) : chainLabel !== null ? (
            <MenuItem disabled>
              <Link2Icon aria-hidden className="text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">{chainLabel}</span>
              <span className="text-xs text-muted-foreground">
                <T>Unavailable</T>
              </span>
            </MenuItem>
          ) : null}
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}

function BotPickerFooter({
  traits,
  chains,
  value,
  chainLabel,
  activeChainUnavailable,
  onSelectChain,
  onUseAutomatic,
}: {
  readonly traits: TraitsSelectionInput | null;
  readonly chains: ReadonlyArray<BotChainPick>;
  readonly value: ModelSelection | null;
  readonly chainLabel: string | null;
  readonly activeChainUnavailable: boolean;
  readonly onSelectChain: (selection: ModelSelection) => void;
  readonly onUseAutomatic: () => void;
}) {
  const showChains = chains.length > 0 || chainLabel !== null;
  const showAutomatic = value !== null;

  return (
    <div
      data-bot-model-picker-footer="true"
      className="flex flex-wrap items-center gap-2 border-t border-border/70 bg-muted/40 px-3 py-2"
    >
      <ComposerSpeedControls traits={traits} />
      {showChains || showAutomatic ? (
        <div className="ms-auto flex min-w-0 items-center gap-1">
          {showChains ? (
            <BotFallbackChainsMenu
              chains={chains}
              value={value}
              chainLabel={chainLabel}
              activeChainUnavailable={activeChainUnavailable}
              onChange={onSelectChain}
            />
          ) : null}
          {showAutomatic ? (
            <button type="button" className={FOOTER_BUTTON} onClick={onUseAutomatic}>
              <RotateCcwIcon aria-hidden className="size-3.5 shrink-0" />
              <T>Use automatic</T>
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/**
 * The bot model picker: accounts, pools, reasoning effort, speed options, failover chains, and
 * the automatic reset unified into the same docked ProviderModelPicker used by the code composer.
 * The running account at runtime is the dispatcher's shell decision — this control only edits the
 * bot's stored selection.
 */
export function BotModelPicker({
  environmentId,
  projectId,
  value,
  disabled,
  open,
  framed = false,
  popupSide = framed ? "bottom" : "top",
  onOpenChange,
  onChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly value: ModelSelection | null;
  readonly disabled?: boolean;
  /** Draws the outline of a select, for forms where bare text would not look like a control. */
  readonly framed?: boolean;
  /** A field in a form opens below itself; the composer and what stands on it open above. */
  readonly popupSide?: "top" | "bottom";
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly onChange: (selection: ModelSelection | null) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const {
    settings,
    instanceEntries,
    activeInstanceId,
    modelOptionsByInstance,
    poolEntries,
    activePool,
    chains,
    activeChain,
    missingChainName,
  } = useBotModelOptions(environmentId, projectId, value);
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const isOpen = open ?? uncontrolledOpen;
  const handleOpenChange = (next: boolean) => {
    onOpenChange?.(next);
    if (open === undefined) {
      setUncontrolledOpen(next);
    }
  };

  if (activeInstanceId === null) return null;

  const valueEntry =
    value !== null
      ? (instanceEntries.find((entry) => entry.instanceId === value.instanceId) ?? null)
      : null;
  const traitsInput: TraitsSelectionInput | null =
    value !== null && valueEntry !== null
      ? {
          provider: valueEntry.driverKind,
          instanceId: value.instanceId,
          ...(value.poolId !== undefined ? { poolId: value.poolId } : {}),
          models: valueEntry.models,
          model: value.model,
          modelOptions: value.options ?? [],
          allowPromptInjectedEffort: false,
          onModelOptionsChange: (nextOptions) => {
            const { options: _previousOptions, ...rest } = value;
            onChange(
              nextOptions !== undefined && nextOptions.length > 0
                ? { ...rest, options: nextOptions }
                : rest,
            );
          },
        }
      : null;
  const effort = describeComposerEffort(traitsInput, settings.effortDisplay, "sm", messages);

  const chainLabel =
    activeChain !== null
      ? activeChain.displayName
      : missingChainName !== null
        ? missingChainName
        : null;
  // A chain whose first hop no longer resolves — or one deleted or disabled after the bot picked
  // it — is named but marked unavailable, so the mismatch is resettable instead of looking live.
  const activeChainUnavailable =
    missingChainName !== null || (activeChain !== null && activeChain.selection === null);
  const poolLabel = chainLabel === null && activePool !== null ? activePool.displayName : null;

  const triggerDetailParts = [effort.detail, chainLabel ?? poolLabel].filter(Boolean);
  const triggerDetail = triggerDetailParts.length > 0 ? triggerDetailParts.join(" · ") : null;
  // In the message box a pool is the badge on the icon: its name would take the room to write.
  const triggerSuffix =
    effort.suffix || chainLabel !== null || (framed && poolLabel !== null) ? (
      <span className="flex min-w-0 shrink items-center gap-1.5">
        {effort.suffix}
        {chainLabel !== null ? (
          <span className="inline-flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
            <Link2Icon className="size-3 shrink-0" aria-hidden />
            {framed ? <span className="max-w-24 truncate">{chainLabel}</span> : null}
            {activeChainUnavailable ? (
              <span className="shrink-0 text-xs">
                <T>Unavailable</T>
              </span>
            ) : null}
          </span>
        ) : framed && poolLabel !== null ? (
          <span className="inline-flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
            <LayersIcon className="size-3 shrink-0" aria-hidden />
            <span className="max-w-24 truncate">{poolLabel}</span>
          </span>
        ) : null}
      </span>
    ) : undefined;

  const hasFooter =
    hasComposerSpeedControls(traitsInput, messages) ||
    chains.length > 0 ||
    chainLabel !== null ||
    value !== null;

  const picker = (
    <ProviderModelPicker
      environmentId={environmentId}
      activeInstanceId={activeInstanceId}
      {...(value?.poolId !== undefined ? { activePoolId: value.poolId } : {})}
      model={value?.model ?? ""}
      lockedProvider={null}
      instanceEntries={instanceEntries}
      poolEntries={poolEntries}
      modelOptionsByInstance={modelOptionsByInstance}
      isComposerOwned={false}
      compact={false}
      popupAlign="end"
      popupSide={popupSide}
      open={isOpen}
      onOpenChange={handleOpenChange}
      {...(disabled === true ? { disabled } : {})}
      {...(value === null
        ? {
            triggerLabel: gt`Automatic`,
            triggerIcon: framed ? null : (
              <BrainIcon aria-hidden className="size-4 shrink-0 text-icon-muted" />
            ),
          }
        : {})}
      {...(triggerDetail !== null ? { triggerDetail } : {})}
      {...(triggerSuffix !== undefined ? { triggerSuffix } : {})}
      effortColumn={<ComposerEffortColumn traits={traitsInput} />}
      {...(hasFooter
        ? {
            footer: (
              <BotPickerFooter
                traits={traitsInput}
                chains={chains}
                value={value}
                chainLabel={chainLabel}
                activeChainUnavailable={activeChainUnavailable}
                onSelectChain={(selection) => onChange(selection)}
                onUseAutomatic={() => {
                  onChange(null);
                  handleOpenChange(false);
                }}
              />
            ),
          }
        : {})}
      triggerClassName={cn(
        "group/model-trigger min-w-0 max-w-64 sm:max-w-72",
        MODEL_TRIGGER_STATES,
        framed && "text-base sm:text-sm",
      )}
      onInstanceModelChange={(instanceId, model, target) => {
        // Re-picking the same model keeps its options; anything else starts clean. The pool
        // target replaces any previous pool, and an explicit account pick clears the chain.
        const picked = pickModelSelection(value, instanceId, model);
        onChange({
          instanceId,
          model,
          ...(picked.options !== undefined ? { options: picked.options } : {}),
          ...(target?.poolId !== undefined ? { poolId: target.poolId } : {}),
        });
      }}
    />
  );
  return framed ? (
    <span className="glass-control flex max-w-full min-w-0 items-center rounded-lg pe-2">
      {picker}
      <ChevronsUpDownIcon
        aria-hidden
        className="pointer-events-none -ms-1 size-3 shrink-0 text-muted-foreground"
      />
    </span>
  ) : (
    picker
  );
}
