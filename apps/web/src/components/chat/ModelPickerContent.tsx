import { T, useGT, useLocale, useMessages, plural, part } from "gt-react";
import { useLegendListRef } from "~/hooks/useLegendListRef";
import {
  ANTIGRAVITY_DEFAULT_MODEL,
  type ProviderInstanceId,
  type EnvironmentId,
  type ProviderDriverKind,
  type ProviderPoolId,
  type ResolvedKeybindingsConfig,
  MODEL_PICKER_JUMP_KEYBINDING_COMMANDS,
} from "@stego-dev/contracts";
import { resolveSelectableModel } from "@stego-dev/shared/model";
import { useAtomValue } from "@effect/atom-react";
import {
  formatProviderUpdateRequiredNotice,
  providerUpdateChannelLags,
} from "@stego-dev/client-runtime/providerUpdateRequiredModels";
import { groupModelsBySubProvider } from "@stego-dev/client-runtime/providerSubProviders";
import { useNavigate } from "@tanstack/react-router";
import { LegendList, type LegendListRef } from "@legendapp/list/react";
import {
  memo,
  useState,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  type ReactNode,
  type RefObject,
} from "react";
import { ChevronRightIcon, LayersIcon } from "lucide-react";
import { ModelListRow } from "./ModelListRow";
import {
  deriveModelPickerSidebarGroups,
  describeUnavailableInstance,
  isModelPickerSidebarTargetDisabled,
  ModelPickerSidebar,
  type ModelPickerSidebarGroup,
  type ModelPickerSidebarTargetId,
} from "./ModelPickerSidebar";
import { useProviderWorkspaceSnapshotRefresh } from "./useProviderWorkspaceSnapshotRefresh";
import { getProviderStatusMessage, hasProviderSetup } from "./ProviderStatusBanner";
import {
  modelPickerLegacySectionKey,
  modelPickerModelKey,
  modelPickerSubProviderSectionKey,
  parseModelPickerLegacySectionKey,
  parseModelPickerModelKey,
} from "./modelPickerKeys";
import { rankModelPickerSearch } from "@stego-dev/client-runtime/model-search";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxSearchInput,
  ComboboxItem,
  ComboboxListVirtualized,
} from "../ui/combobox";
import { ModelEsque } from "./providerIconUtils";
import { isCommandPaletteOpen } from "../../commandPaletteBus";
import { registerModelPickerContent } from "../../modelPickerVisibility";
import { primaryServerKeybindingsAtom } from "../../state/server";
import {
  modelPickerJumpCommandForIndex,
  modelPickerJumpIndexFromCommand,
  resolveShortcutCommand,
  shortcutLabelForCommand,
} from "../../keybindings";
import {
  useEnvironmentModelPreferences,
  useToggleEnvironmentModelFavorite,
} from "~/hooks/useSettings";
import { announce } from "~/lib/announce";
import { cn } from "~/lib/utils";
import { getVirtualizedScrollFadeClassName } from "../ui/scroll-area";
import { Tooltip, TooltipPopup, TooltipProvider, TooltipTrigger } from "../ui/tooltip";
import { InlineButton } from "../ui/button";
import { Badge } from "../ui/badge";
import {
  isProviderInstancePickerReady,
  isProviderInstancePickerVisible,
  normalizeProviderAccentColor,
  shouldShowInstanceBadge,
  type ProviderInstanceEntry,
} from "../../providerInstances";
import type { MessageResolver } from "../../i18n/messages";
import {
  parsePoolPickerKey,
  poolPickerKey,
  type PoolPickerEntry,
  type PoolPickerKey,
} from "../../providerPools";
import { providerModelKey, sortProviderModelItems } from "../../modelOrdering";
import { hasRuntimeModelCatalog } from "../../providerModels";

type ModelPickerItem = {
  slug: string;
  targetId: ModelPickerSidebarTargetId & (ProviderInstanceId | PoolPickerKey);
  poolId?: ProviderPoolId | undefined;
  name: string;
  shortName?: string;
  subProvider?: string;
  badge?: "new";
  instanceId: ProviderInstanceId;
  driverKind: ProviderDriverKind;
  instanceDisplayName: string;
  instanceAccentColor?: string | undefined;
  acpRegistryAgentId?: string | undefined;
  acpRegistryIconUrl?: string | undefined;
  continuationGroupKey?: string | undefined;
  isLegacy?: boolean | undefined;
  isUnavailable?: boolean | undefined;
};

export function resolveModelPickerSelectedModel(input: {
  driverKind: ProviderDriverKind | undefined;
  model: string;
  options: ReadonlyArray<ModelEsque>;
}) {
  if (input.driverKind === "antigravity" && input.model === ANTIGRAVITY_DEFAULT_MODEL) {
    const availableModels = input.options.filter(
      (option) => option.slug !== ANTIGRAVITY_DEFAULT_MODEL && !option.isUnavailable,
    );
    return (
      availableModels.find((option) => option.aliases?.includes(ANTIGRAVITY_DEFAULT_MODEL)) ??
      availableModels.find((option) => option.isDefault)
    );
  }
  return input.options.find((option) => option.slug === input.model);
}

function shouldIncludeModelPickerOption(input: {
  readonly entry: ProviderInstanceEntry;
  readonly option: ModelEsque;
  readonly activeInstanceId: ProviderInstanceId;
  readonly activeModel: string;
}): boolean {
  if (input.entry.driverKind === "antigravity" && input.option.slug === ANTIGRAVITY_DEFAULT_MODEL) {
    return false;
  }
  if (isProviderInstancePickerReady(input.entry)) return true;
  return (
    input.entry.enabled &&
    hasRuntimeModelCatalog(input.entry.driverKind) &&
    input.entry.instanceId === input.activeInstanceId &&
    input.option.slug === input.activeModel &&
    input.option.isUnavailable === true
  );
}

function shouldOfferModelPickerSetup(
  entry: ProviderInstanceEntry,
  options: ReadonlyArray<ModelEsque>,
): boolean {
  return (
    entry.enabled &&
    entry.status !== "disabled" &&
    hasProviderSetup(entry.snapshot) &&
    (!isProviderInstancePickerReady(entry) ||
      !entry.installed ||
      entry.snapshot.auth.status === "unauthenticated" ||
      !options.some((option) => !option.isUnavailable))
  );
}

function adjacentModelPickerProvider(input: {
  entries: ReadonlyArray<
    | {
        readonly kind: "instance";
        readonly key: ProviderInstanceId;
        readonly entry: ProviderInstanceEntry;
      }
    | { readonly kind: "pool"; readonly key: PoolPickerKey; readonly pool: PoolPickerEntry }
  >;
  selectedInstanceId: ModelPickerSidebarTargetId;
  direction: 1 | -1;
  disabledTargetKeys: ReadonlySet<ProviderInstanceId | PoolPickerKey> | undefined;
  selectableUnavailableInstanceIds: ReadonlySet<ProviderInstanceId> | undefined;
}) {
  const providers: ModelPickerSidebarTargetId[] = [
    "favorites",
    ...input.entries
      .filter((target) => {
        if (input.disabledTargetKeys?.has(target.key)) return false;
        if (target.kind === "pool") return true;
        return (
          isProviderInstancePickerReady(target.entry) ||
          input.selectableUnavailableInstanceIds?.has(target.entry.instanceId)
        );
      })
      .map((target) => target.key),
  ];
  const index = providers.indexOf(input.selectedInstanceId);
  return providers[
    index < 0
      ? input.direction === 1
        ? 0
        : providers.length - 1
      : (index + input.direction + providers.length) % providers.length
  ]!;
}

const EMPTY_MODEL_JUMP_LABELS = new Map<string, string>();
const MODEL_LIST_ESTIMATED_ITEM_SIZE = 32;
// Rendered heights in `--spacing` units. Chrome is the search box and list padding, plus a 1px border.
const ROW_UNITS = 8;
const ROW_SEPARATOR_UNITS = 0.5;
const LIST_CHROME_UNITS = 15.5;
const ACCOUNT_STRIP_UNITS = 11;

function ModelPickerAccountStrip(props: {
  group: ModelPickerSidebarGroup;
  selectedTargetId: ProviderInstanceId | PoolPickerKey;
  disabledInstanceIds: ReadonlySet<ProviderInstanceId> | undefined;
  disabledPoolKeys: ReadonlySet<PoolPickerKey> | undefined;
  selectableUnavailableInstanceIds: ReadonlySet<ProviderInstanceId> | undefined;
  getDisabledInstanceTooltip: ((entry: ProviderInstanceEntry) => string) | undefined;
  messageResolver: MessageResolver;
  onSelectTarget: (targetId: ProviderInstanceId | PoolPickerKey) => void;
}) {
  return (
    <div
      data-model-picker-account-strip="true"
      role="group"
      aria-label={props.group.label}
      className="flex shrink-0 flex-nowrap items-center gap-1.5 overflow-x-auto overscroll-x-contain border-b border-border/60 px-2.5 py-2 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      onWheel={(event) => {
        if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
          event.currentTarget.scrollLeft += event.deltaY;
        }
      }}
      onMouseDown={(event) => event.stopPropagation()}
      onTouchStart={(event) => event.stopPropagation()}
    >
      {props.group.pools.map((pool) => {
        const targetKey = poolPickerKey(pool.poolId);
        const selected = props.selectedTargetId === targetKey;
        const disabled = props.disabledPoolKeys?.has(targetKey) ?? false;
        const accentColor = normalizeProviderAccentColor(pool.accentColor);
        return (
          <button
            key={targetKey}
            type="button"
            disabled={disabled}
            aria-pressed={selected}
            aria-label={pool.displayName}
            data-model-picker-target={targetKey}
            data-model-picker-target-kind="pool"
            data-provider-accent-color={accentColor}
            onClick={() => !disabled && props.onSelectTarget(targetKey)}
            className={cn(
              "inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md border px-2 text-xs leading-snug transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
              selected
                ? "border-primary/40 bg-primary/12 font-medium text-foreground"
                : "border-border/70 bg-background/60 text-muted-foreground hover:bg-foreground/[0.07] hover:text-foreground",
              disabled &&
                "cursor-not-allowed opacity-50 hover:bg-background/60 hover:text-muted-foreground",
            )}
          >
            <LayersIcon
              aria-hidden="true"
              className={cn("size-3 shrink-0", selected ? "text-primary" : "text-muted-foreground")}
              style={accentColor ? { color: accentColor } : undefined}
            />
            <span className="max-w-36 truncate py-0.5">{pool.displayName}</span>
            <span
              aria-hidden="true"
              className={cn(
                "rounded-full px-1.5 py-0.5 text-4xs leading-none tabular-nums",
                selected
                  ? "bg-primary/15 text-foreground"
                  : "bg-foreground/[0.07] text-muted-foreground",
              )}
            >
              {pool.memberInstanceIds.length}
            </span>
          </button>
        );
      })}
      {props.group.instances.map((entry) => {
        const selected = props.selectedTargetId === entry.instanceId;
        const isUnavailable = !isProviderInstancePickerReady(entry);
        const isContextDisabled = props.disabledInstanceIds?.has(entry.instanceId) ?? false;
        const unavailableReachable =
          props.selectableUnavailableInstanceIds?.has(entry.instanceId) ?? false;
        const disabled = (isUnavailable && !unavailableReachable) || isContextDisabled;
        const accentColor = normalizeProviderAccentColor(entry.accentColor);
        const tooltip = isUnavailable
          ? describeUnavailableInstance(entry, props.messageResolver)
          : isContextDisabled
            ? (props.getDisabledInstanceTooltip?.(entry) ?? entry.displayName)
            : entry.displayName;
        const button = (
          <button
            key={entry.instanceId}
            type="button"
            disabled={disabled}
            aria-pressed={selected}
            aria-label={isUnavailable || isContextDisabled ? tooltip : entry.displayName}
            data-model-picker-target={entry.instanceId}
            data-model-picker-target-kind="instance"
            data-provider-accent-color={accentColor}
            onClick={() => !disabled && props.onSelectTarget(entry.instanceId)}
            className={cn(
              "inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md border px-2 text-xs leading-snug transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
              selected
                ? "border-primary/40 bg-primary/12 font-medium text-foreground"
                : "border-border/70 bg-background/60 text-muted-foreground hover:bg-foreground/[0.07] hover:text-foreground",
              disabled &&
                "cursor-not-allowed opacity-50 hover:bg-background/60 hover:text-muted-foreground",
            )}
          >
            <span
              aria-hidden="true"
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                !accentColor &&
                  (isUnavailable
                    ? "bg-warning"
                    : selected
                      ? "bg-primary"
                      : "bg-muted-foreground/45"),
              )}
              style={accentColor ? { backgroundColor: accentColor } : undefined}
            />
            <span className="max-w-36 truncate py-0.5">{entry.displayName}</span>
          </button>
        );
        if (!isUnavailable && !isContextDisabled) {
          return button;
        }
        return (
          <Tooltip key={entry.instanceId}>
            <TooltipTrigger
              render={disabled ? <span className="inline-flex">{button}</span> : button}
            />
            <TooltipPopup side="bottom" align="center">
              {tooltip}
            </TooltipPopup>
          </Tooltip>
        );
      })}
    </div>
  );
}

function ModelListSeparator() {
  return <div className="h-0.5" />;
}

function modelJumpLabelsByKey(
  modelKeys: ReadonlyArray<string>,
  keybindings: ResolvedKeybindingsConfig,
  terminalOpen: boolean,
): ReadonlyMap<string, string> {
  const shortcutLabelOptions = {
    platform: navigator.platform,
    context: { terminalFocus: false, terminalOpen, modelPickerOpen: true },
  };
  const mapping = new Map<string, string>();
  for (const [index, modelKey] of modelKeys.entries()) {
    const command = modelPickerJumpCommandForIndex(index);
    const label = command && shortcutLabelForCommand(keybindings, command, shortcutLabelOptions);
    if (label) {
      mapping.set(modelKey, label);
    }
  }
  return mapping.size > 0 ? mapping : EMPTY_MODEL_JUMP_LABELS;
}

function ModelPickerProviderNotices({
  setupEntries,
  updateRequiredNotices,
  emptyLabel,
  onRequestClose,
  onOpenProviderSetup,
}: {
  setupEntries: ReadonlyArray<ProviderInstanceEntry>;
  emptyLabel: string;
  updateRequiredNotices: ReadonlyArray<{
    instanceId: ProviderInstanceId;
    notice: string;
    canUpdateInSettings: boolean;
  }>;
  onRequestClose: (() => void) | undefined;
  onOpenProviderSetup: ((instanceId: ProviderInstanceId) => void) | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  return (
    <>
      {setupEntries.length > 0 ? (
        <div className="max-h-44 shrink-0 overflow-y-auto border-t border-border/70 p-2">
          {setupEntries.map((entry) => (
            <div key={entry.instanceId} className="px-1 py-1.5 text-xs leading-snug">
              <p className="line-clamp-3 text-muted-foreground">
                {getProviderStatusMessage(entry.snapshot, messages)}
              </p>
              <InlineButton
                className="mt-1"
                onClick={() => {
                  onRequestClose?.();
                  onOpenProviderSetup?.(entry.instanceId);
                }}
              >
                {setupEntries.length > 1
                  ? gt`Set up ${{ provider: entry.displayName }}`
                  : gt`Open provider setup`}
              </InlineButton>
            </div>
          ))}
        </div>
      ) : (
        <ComboboxEmpty className="empty:h-0">{emptyLabel}</ComboboxEmpty>
      )}
      {updateRequiredNotices.map(({ instanceId, notice, canUpdateInSettings }) => (
        <p
          key={instanceId}
          className="shrink-0 border-t border-border/70 px-3 py-2 text-xs leading-snug text-muted-foreground"
        >
          {notice}
          {canUpdateInSettings ? (
            <>
              {" "}
              <InlineButton
                onClick={() => {
                  onRequestClose?.();
                  void navigate({ to: "/settings/providers" });
                }}
              >
                <T>Provider settings</T>
              </InlineButton>
            </>
          ) : null}
        </p>
      ))}
    </>
  );
}

function ModelPickerList({
  listRef,
  itemKeys,
  extraData,
  renderItem,
}: {
  listRef: RefObject<LegendListRef | null>;
  itemKeys: ReadonlyArray<string>;
  extraData: unknown;
  renderItem: (props: { item: string; index: number }) => ReactNode;
}) {
  const [showTopScrollFade, setShowTopScrollFade] = useState(false);
  const [showBottomScrollFade, setShowBottomScrollFade] = useState(false);
  const updateScrollFades = () => {
    const metrics = listRef.current?.getState();
    if (!metrics) return;
    setShowTopScrollFade(!metrics.isAtStart);
    setShowBottomScrollFade(!metrics.isAtEnd);
  };
  const scrollRef = useLegendListRef(listRef, updateScrollFades);

  return (
    <div
      className={cn(
        "relative min-h-0 overflow-hidden pr-px",
        itemKeys.length > 0 ? "flex-1" : "h-0",
      )}
    >
      <ComboboxListVirtualized>
        <LegendList<string>
          ref={scrollRef}
          data={itemKeys}
          extraData={extraData}
          keyExtractor={(modelKey) => modelKey}
          renderItem={renderItem}
          estimatedItemSize={MODEL_LIST_ESTIMATED_ITEM_SIZE}
          drawDistance={480}
          recycleItems
          contentContainerClassName="pl-2 pr-px"
          ItemSeparatorComponent={ModelListSeparator}
          onLayout={updateScrollFades}
          onScroll={updateScrollFades}
          onReady={updateScrollFades}
          className={cn(
            "scrollbar-gutter-stable h-full overflow-x-hidden overscroll-y-contain py-1.5 [&::-webkit-scrollbar-track]:my-2",
            getVirtualizedScrollFadeClassName({
              top: showTopScrollFade,
              bottom: showBottomScrollFade,
            }),
          )}
        />
      </ComboboxListVirtualized>
    </div>
  );
}

// Capture gives picker shortcuts priority over the composer.
function WindowKeyDownListener({ onKeyDown }: { onKeyDown: (event: KeyboardEvent) => void }) {
  const handleKeyDown = useEffectEvent(onKeyDown);
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- subscribes a capture-phase window keydown listener for the picker's lifetime
  useEffect(() => {
    const listener = (event: KeyboardEvent) => handleKeyDown(event);
    window.addEventListener("keydown", listener, true);
    return () => {
      window.removeEventListener("keydown", listener, true);
    };
  }, []);
  return null;
}

export const ModelPickerContent = memo(function ModelPickerContent(props: {
  environmentId: EnvironmentId | null;
  /** Keeps the open provider tab's catalog fresh for this directory. */
  workspaceCwd?: string | null;
  activeInstanceId: ProviderInstanceId;
  activePoolId?: ProviderPoolId | undefined;
  model: string;
  selectedModels?: ReadonlyArray<{
    instanceId: ProviderInstanceId;
    model: string;
    poolId?: ProviderPoolId | undefined;
  }>;
  onToggleModel?: (
    instanceId: ProviderInstanceId,
    model: string,
    selection?: { readonly poolId?: ProviderPoolId | undefined },
  ) => void;
  lockedProvider: ProviderDriverKind | null;
  lockedContinuationGroupKey?: string | null;
  instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  poolEntries?: ReadonlyArray<PoolPickerEntry>;
  keybindings?: ResolvedKeybindingsConfig;
  modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<ModelEsque>>;
  terminalOpen: boolean;
  onRequestClose?: () => void;
  onOpenProviderSetup?: (instanceId: ProviderInstanceId) => void;
  getModelDisabledReason?: (instanceId: ProviderInstanceId, model: string) => string | null;
  onInstanceModelChange: (
    instanceId: ProviderInstanceId,
    model: string,
    selection?: { readonly poolId?: ProviderPoolId | undefined },
  ) => void;
  /** The owning popup moves focus here when it opens (its `initialFocus`). */
  searchInputRef: RefObject<HTMLInputElement | null>;
  /** Sits beside an effort column: fills the shared row, and stacks above it on narrow screens. */
  docked?: boolean;
  /** Right at the end of the search text moves into the popup's effort column. */
  onFocusEffort?: () => void;
  /** Closes the list column, inside the popup's fixed height. */
  listFooter?: ReactNode;
}) {
  const gt = useGT();
  const messages = useMessages();
  const locale = useLocale();
  const {
    searchInputRef,
    keybindings: providedKeybindings,
    modelOptionsByInstance,
    instanceEntries,
    getModelDisabledReason,
    onInstanceModelChange,
    onToggleModel,
    onRequestClose,
    onOpenProviderSetup,
  } = props;
  const [searchQuery, setSearchQuery] = useState("");
  const modelListRef = useRef<LegendListRef | null>(null);
  const pickerContentRef = useRef<HTMLDivElement>(null);
  const lastTargetByGroupRef = useRef(new Map<string, ProviderInstanceId | PoolPickerKey>());
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- publishes this picker's mount to global keydown handlers
  useLayoutEffect(() => registerModelPickerContent(), []);
  const highlightedModelKeyRef = useRef<string | null>(null);
  const { favorites } = useEnvironmentModelPreferences(props.environmentId);
  const poolEntries = props.poolEntries ?? [];
  const poolEntryById = new Map(poolEntries.map((pool) => [pool.poolId as string, pool] as const));
  const activePoolEntry =
    props.activePoolId !== undefined ? poolEntryById.get(props.activePoolId) : undefined;
  const activeTargetId: ProviderInstanceId | PoolPickerKey = activePoolEntry
    ? poolPickerKey(activePoolEntry.poolId)
    : props.activeInstanceId;
  const activeEntry = props.instanceEntries.find(
    (entry) => entry.instanceId === props.activeInstanceId,
  );
  const activeModel = resolveModelPickerSelectedModel({
    driverKind: activeEntry?.driverKind,
    model: props.model,
    options: modelOptionsByInstance.get(props.activeInstanceId) ?? [],
  });
  const activeModelSlug =
    activeModel?.slug ?? (props.model === ANTIGRAVITY_DEFAULT_MODEL ? "" : props.model);
  const activeModelKey = activeModelSlug
    ? modelPickerModelKey(activeTargetId, activeModelSlug)
    : null;
  const selectedModelKeys = props.selectedModels?.map((selection) => {
    const entry = instanceEntries.find((entry) => entry.instanceId === selection.instanceId);
    const model = resolveModelPickerSelectedModel({
      driverKind: entry?.driverKind,
      model: selection.model,
      options: modelOptionsByInstance.get(selection.instanceId) ?? [],
    });
    const pool = selection.poolId !== undefined ? poolEntryById.get(selection.poolId) : undefined;
    return modelPickerModelKey(
      pool ? poolPickerKey(pool.poolId) : selection.instanceId,
      model?.slug ?? selection.model,
    );
  });
  const selectedModelKeySet = new Set(
    selectedModelKeys ?? (activeModelKey ? [activeModelKey] : []),
  );
  const activeInstanceHasSelectableUnavailableModel =
    activeEntry !== undefined &&
    (modelOptionsByInstance.get(props.activeInstanceId) ?? []).some((option) =>
      shouldIncludeModelPickerOption({
        entry: activeEntry,
        option,
        activeInstanceId: props.activeInstanceId,
        activeModel: activeModelSlug,
      }),
    ) &&
    !isProviderInstancePickerReady(activeEntry);
  const activeInstanceNeedsSetup =
    onOpenProviderSetup !== undefined &&
    activeEntry !== undefined &&
    shouldOfferModelPickerSetup(
      activeEntry,
      modelOptionsByInstance.get(props.activeInstanceId) ?? [],
    );
  const [selectedInstanceId, setSelectedInstanceId] = useState<ModelPickerSidebarTargetId>(() => {
    if (
      props.lockedProvider !== null ||
      activeInstanceHasSelectableUnavailableModel ||
      activeInstanceNeedsSetup
    ) {
      return activeTargetId;
    }
    const hasPickableFavorite = favorites.some((favorite) => {
      const entry = instanceEntries.find((entry) => entry.instanceId === favorite.provider);
      return (
        entry !== undefined &&
        (modelOptionsByInstance.get(favorite.provider) ?? []).some(
          (option) =>
            option.slug === favorite.model &&
            shouldIncludeModelPickerOption({
              entry,
              option,
              activeInstanceId: props.activeInstanceId,
              activeModel: activeModelSlug,
            }),
        )
      );
    });
    return hasPickableFavorite ? "favorites" : activeTargetId;
  });
  const { scanning: workspaceModelsScanning } = useProviderWorkspaceSnapshotRefresh({
    environmentId: props.environmentId,
    gitCwd: props.workspaceCwd ?? null,
    instanceId:
      selectedInstanceId === "favorites"
        ? undefined
        : parsePoolPickerKey(selectedInstanceId)
          ? poolEntryById.get(parsePoolPickerKey(selectedInstanceId)!)?.representativeInstanceId
          : (selectedInstanceId as ProviderInstanceId),
  });
  const favoritesSet = new Set(favorites.map((fav) => providerModelKey(fav.provider, fav.model)));
  const [expandedLegacyInstances, setExpandedLegacyInstances] = useState(
    () =>
      new Set<ProviderInstanceId | PoolPickerKey>(
        activeModel?.isLegacy &&
          !favoritesSet.has(providerModelKey(props.activeInstanceId, activeModelSlug))
          ? [activeTargetId]
          : [],
      ),
  );
  // The thread's backend opens expanded, so its models show without a click.
  const [expandedSubProviderKeys, setExpandedSubProviderKeys] = useState(
    () =>
      new Set<string>(
        activeModel?.subProvider
          ? [modelPickerSubProviderSectionKey(activeTargetId, activeModel.subProvider)]
          : [],
      ),
  );
  const serverKeybindings = useAtomValue(primaryServerKeybindingsAtom);
  const keybindings = providedKeybindings ?? serverKeybindings;
  const [searchHeight, setSearchHeight] = useState(0);
  const toggleFavorite = useToggleEnvironmentModelFavorite(props.environmentId);

  const focusSearchInput = () => {
    searchInputRef.current?.focus({ preventScroll: true });
  };

  const handleSelectInstance = (instanceId: ModelPickerSidebarTargetId) => {
    setSelectedInstanceId(instanceId);
    // Focusing the search on touch raises the on-screen keyboard on every provider tap.
    if (window.matchMedia("(pointer: coarse)").matches) return;
    window.requestAnimationFrame(() => {
      focusSearchInput();
    });
  };

  const toggleLegacySection = (instanceId: ProviderInstanceId | PoolPickerKey) => {
    setExpandedLegacyInstances((expanded) => {
      const next = new Set(expanded);
      if (next.has(instanceId)) {
        next.delete(instanceId);
      } else {
        next.add(instanceId);
      }
      return next;
    });
  };

  const toggleSubProviderSection = (key: string) => {
    setExpandedSubProviderKeys((expanded) => {
      const next = new Set(expanded);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  };

  const handleModelSelect = (
    modelSlug: string,
    targetId: ProviderInstanceId | PoolPickerKey,
    additive = false,
  ): string | null => {
    const poolId = parsePoolPickerKey(targetId);
    const pool = poolId !== null ? poolEntryById.get(poolId) : undefined;
    if (poolId !== null && pool === undefined) return null;
    const instanceId = pool?.representativeInstanceId ?? (targetId as ProviderInstanceId);
    if (getModelDisabledReason?.(instanceId, modelSlug)) {
      return null;
    }
    const options = modelOptionsByInstance.get(instanceId);
    if (!options) {
      return null;
    }
    const entry = instanceEntries.find((candidate) => candidate.instanceId === instanceId);
    if (!entry) {
      return null;
    }
    const resolvedModel = resolveSelectableModel(entry.driverKind, modelSlug, options);
    if (!resolvedModel) return null;
    const selection = pool ? { poolId: pool.poolId } : undefined;
    if (additive && onToggleModel) {
      onToggleModel(instanceId, resolvedModel, selection);
    } else {
      onInstanceModelChange(instanceId, resolvedModel, selection);
    }
    return resolvedModel;
  };

  const modelJumpShortcutContext = {
    terminalFocus: false,
    terminalOpen: props.terminalOpen,
    modelPickerOpen: true,
  } as const;
  const lockedProvider = props.lockedProvider;
  const lockedContinuationGroupKey = props.lockedContinuationGroupKey;
  const canOpenProviderSetup = onOpenProviderSetup !== undefined;

  const entryByInstanceId = new Map(instanceEntries.map((entry) => [entry.instanceId, entry]));
  const matchesLockedProvider = (
    entry: Pick<ProviderInstanceEntry, "driverKind" | "continuationGroupKey">,
  ): boolean => {
    if (lockedProvider === null) return true;
    if (entry.driverKind !== lockedProvider) return false;
    if (!lockedContinuationGroupKey) return true;
    return entry.continuationGroupKey === lockedContinuationGroupKey;
  };

  const selectableUnavailableInstanceIds = (() => {
    const instanceIds = new Set<ProviderInstanceId>();
    if (activeInstanceHasSelectableUnavailableModel) {
      instanceIds.add(props.activeInstanceId);
    }
    if (canOpenProviderSetup) {
      for (const entry of instanceEntries) {
        if (
          shouldOfferModelPickerSetup(entry, modelOptionsByInstance.get(entry.instanceId) ?? [])
        ) {
          instanceIds.add(entry.instanceId);
        }
      }
    }
    return instanceIds.size > 0 ? instanceIds : undefined;
  })();

  const flatModels = (() => {
    const out: ModelPickerItem[] = [];
    const seenKeys = new Set<string>();
    const pushModels = (input: {
      readonly targetId: ProviderInstanceId | PoolPickerKey;
      readonly instanceId: ProviderInstanceId;
      readonly entry: ProviderInstanceEntry;
      readonly models: ReadonlyArray<ModelEsque>;
      readonly pool?: PoolPickerEntry;
    }) => {
      for (const model of input.models) {
        const key = modelPickerModelKey(input.targetId, model.slug);
        if (
          seenKeys.has(key) ||
          !shouldIncludeModelPickerOption({
            entry: input.entry,
            option: model,
            activeInstanceId: props.activeInstanceId,
            activeModel: activeModelSlug,
          })
        ) {
          continue;
        }
        seenKeys.add(key);
        out.push({
          slug: model.slug,
          targetId: input.targetId,
          ...(input.pool ? { poolId: input.pool.poolId } : {}),
          name: model.name,
          ...(model.shortName ? { shortName: model.shortName } : {}),
          ...(model.subProvider ? { subProvider: model.subProvider } : {}),
          ...(model.badge ? { badge: model.badge } : {}),
          ...(model.isLegacy ? { isLegacy: true } : {}),
          ...(model.isUnavailable ? { isUnavailable: true } : {}),
          instanceId: input.instanceId,
          driverKind: input.entry.driverKind,
          instanceDisplayName: input.pool?.displayName ?? input.entry.displayName,
          ...((input.pool?.accentColor ?? input.entry.accentColor)
            ? { instanceAccentColor: input.pool?.accentColor ?? input.entry.accentColor }
            : {}),
          ...(input.entry.acpRegistryAgentId
            ? { acpRegistryAgentId: input.entry.acpRegistryAgentId }
            : {}),
          ...(input.entry.acpRegistryIconUrl
            ? { acpRegistryIconUrl: input.entry.acpRegistryIconUrl }
            : {}),
          ...(input.entry.continuationGroupKey
            ? { continuationGroupKey: input.entry.continuationGroupKey }
            : {}),
        });
      }
    };
    for (const [instanceId, models] of modelOptionsByInstance) {
      const entry = entryByInstanceId.get(instanceId);
      if (entry) pushModels({ targetId: instanceId, instanceId, entry, models });
    }
    for (const pool of poolEntries) {
      const entry = entryByInstanceId.get(pool.representativeInstanceId);
      const models = modelOptionsByInstance.get(pool.representativeInstanceId);
      if (!entry || !models) continue;
      pushModels({
        targetId: poolPickerKey(pool.poolId),
        instanceId: pool.representativeInstanceId,
        entry,
        models,
        pool,
      });
    }
    return out;
  })();

  const subProvidersByTarget = new Map<
    ProviderInstanceId | PoolPickerKey,
    NonNullable<ProviderInstanceEntry["snapshot"]["subProviders"]>
  >([
    ...instanceEntries.flatMap((entry) =>
      entry.snapshot.subProviders?.length
        ? [[entry.instanceId, entry.snapshot.subProviders] as const]
        : [],
    ),
    ...poolEntries.flatMap((pool) => {
      const entry = entryByInstanceId.get(pool.representativeInstanceId);
      return entry?.snapshot.subProviders?.length
        ? [[poolPickerKey(pool.poolId), entry.snapshot.subProviders] as const]
        : [];
    }),
  ]);
  const isLocked = lockedProvider !== null;
  const isSearching = searchQuery.trim().length > 0;
  const lockedDisabledInstanceIds = (() => {
    if (!isLocked) {
      return undefined;
    }
    const disabled = new Set<ProviderInstanceId>();
    for (const entry of instanceEntries) {
      if (!matchesLockedProvider(entry)) {
        disabled.add(entry.instanceId);
      }
    }
    return disabled;
  })();
  const lockedDisabledPoolKeys = (() => {
    if (!isLocked) return undefined;
    const disabled = new Set<PoolPickerKey>();
    for (const pool of poolEntries) {
      if (pool.driverKind !== lockedProvider) disabled.add(poolPickerKey(pool.poolId));
    }
    return disabled;
  })();
  const sidebarInstanceEntries = (() => {
    const enabledEntries = instanceEntries.filter(isProviderInstancePickerVisible);
    if (!isLocked) {
      return enabledEntries;
    }
    const available: ProviderInstanceEntry[] = [];
    const disabled: ProviderInstanceEntry[] = [];
    for (const entry of enabledEntries) {
      if (matchesLockedProvider(entry)) {
        available.push(entry);
      } else {
        disabled.push(entry);
      }
    }
    return [...available, ...disabled];
  })();
  const sidebarPoolEntries = poolEntries.filter((pool) => {
    const representative = entryByInstanceId.get(pool.representativeInstanceId);
    return representative !== undefined && sidebarInstanceEntries.includes(representative);
  });
  const sidebarGroups = deriveModelPickerSidebarGroups({
    instanceEntries: sidebarInstanceEntries,
    poolEntries: sidebarPoolEntries,
  });
  const sidebarTargets = sidebarGroups.flatMap((group) => group.targets);
  const groupKeyByTargetKey = new Map<ProviderInstanceId | PoolPickerKey, string>();
  const multiTargetKeys = new Set<ProviderInstanceId | PoolPickerKey>();
  for (const group of sidebarGroups) {
    for (const target of group.targets) {
      groupKeyByTargetKey.set(target.key, group.key);
      if (group.targets.length >= 2) {
        multiTargetKeys.add(target.key);
      }
    }
  }
  const selectedGroup =
    selectedInstanceId === "favorites"
      ? null
      : (sidebarGroups.find((group) =>
          group.targets.some((target) => target.key === selectedInstanceId),
        ) ?? null);
  const showAccountStrip =
    !isSearching &&
    selectedInstanceId !== "favorites" &&
    selectedGroup !== null &&
    selectedGroup.targets.length >= 2;

  // Fit the tallest tab so switching tabs never resizes the popup and moves the rail under the cursor.
  const tallestTabUnits = (() => {
    const unitsByTab = new Map<ProviderInstanceId | PoolPickerKey | "favorites", number>();
    const addRow = (tab: ProviderInstanceId | PoolPickerKey | "favorites") => {
      const previous = unitsByTab.get(tab);
      unitsByTab.set(
        tab,
        previous === undefined ? ROW_UNITS : previous + ROW_SEPARATOR_UNITS + ROW_UNITS,
      );
    };
    const tabsWithLegacyRow = new Set<ProviderInstanceId | PoolPickerKey>();
    for (const model of flatModels) {
      if (!matchesLockedProvider(model)) continue;
      const isFavorite = favoritesSet.has(providerModelKey(model.instanceId, model.slug));
      if (isFavorite) addRow("favorites");
      if (model.isLegacy && !isFavorite) {
        tabsWithLegacyRow.add(model.targetId);
      } else {
        addRow(model.targetId);
      }
    }
    for (const instanceId of tabsWithLegacyRow) addRow(instanceId);
    for (const [targetId, subProviders] of subProvidersByTarget) {
      for (const _subProvider of subProviders) addRow(targetId);
    }
    for (const targetId of multiTargetKeys) {
      const current = unitsByTab.get(targetId);
      if (current !== undefined) {
        unitsByTab.set(targetId, current + ACCOUNT_STRIP_UNITS);
      }
    }
    return Math.max(0, ...unitsByTab.values());
  })();
  const showSidebar = !isSearching && sidebarGroups.length > 0;
  const instanceOrder = instanceEntries.map((entry) => entry.instanceId);

  const handleSelectTarget = (targetId: ModelPickerSidebarTargetId) => {
    if (targetId !== "favorites") {
      const groupKey = groupKeyByTargetKey.get(targetId);
      if (groupKey !== undefined) {
        lastTargetByGroupRef.current.set(groupKey, targetId);
      }
    }
    handleSelectInstance(targetId);
  };

  const handleSelectGroup = (group: ModelPickerSidebarGroup) => {
    if (
      selectedInstanceId !== "favorites" &&
      group.targets.some((target) => target.key === selectedInstanceId)
    ) {
      handleSelectTarget(selectedInstanceId);
      return;
    }
    const disabledCheckOptions = {
      disabledInstanceIds: lockedDisabledInstanceIds,
      disabledPoolKeys: lockedDisabledPoolKeys,
      selectableUnavailableInstanceIds,
    };
    const findEnabledTarget = (targetKey: ProviderInstanceId | PoolPickerKey | undefined) => {
      if (targetKey === undefined) return undefined;
      const candidate = group.targets.find((target) => target.key === targetKey);
      if (!candidate) return undefined;
      return isModelPickerSidebarTargetDisabled(candidate, disabledCheckOptions)
        ? undefined
        : candidate;
    };
    const preferred =
      findEnabledTarget(lastTargetByGroupRef.current.get(group.key)) ??
      findEnabledTarget(activeTargetId) ??
      group.targets.find(
        (target) => !isModelPickerSidebarTargetDisabled(target, disabledCheckOptions),
      ) ??
      group.targets[0];
    if (preferred) {
      handleSelectTarget(preferred.key);
    }
  };

  const getDisabledInstanceTooltip = lockedDisabledInstanceIds
    ? (entry: ProviderInstanceEntry) =>
        gt`${{ provider: entry.displayName }} is unavailable in this thread. Start a new thread to switch providers.`
    : undefined;

  const filteredModels = (() => {
    let result = flatModels;

    if (searchQuery.trim()) {
      const candidates =
        lockedProvider !== null ? result.filter((m) => matchesLockedProvider(m)) : result;
      return rankModelPickerSearch(candidates, searchQuery, (model) => ({
        name: model.name,
        slug: model.slug,
        ...(model.shortName ? { shortName: model.shortName } : {}),
        ...(model.subProvider ? { subProvider: model.subProvider } : {}),
        driverKind: model.driverKind,
        providerDisplayName: model.instanceDisplayName,
        isFavorite: favoritesSet.has(providerModelKey(model.instanceId, model.slug)),
      }));
    }

    if (lockedProvider !== null) {
      result = result.filter((m) => matchesLockedProvider(m));
      if (selectedInstanceId === "favorites") {
        result = result.filter((m) => favoritesSet.has(providerModelKey(m.instanceId, m.slug)));
      } else {
        result = result.filter((m) => m.targetId === selectedInstanceId);
      }
    } else if (selectedInstanceId === "favorites") {
      result = result.filter((m) => favoritesSet.has(providerModelKey(m.instanceId, m.slug)));
    } else {
      result = result.filter((m) => m.targetId === selectedInstanceId);
    }

    return sortProviderModelItems(result, {
      favoriteModelKeys: favoritesSet,
      groupFavorites: selectedInstanceId !== "favorites",
      instanceOrder: selectedInstanceId === "favorites" ? instanceOrder : [],
    });
  })();

  const legacySection = (() => {
    if (isSearching || selectedInstanceId === "favorites") {
      return null;
    }
    const currentModels: ModelPickerItem[] = [];
    const legacyModels: ModelPickerItem[] = [];
    for (const model of filteredModels) {
      const isLegacy =
        model.isLegacy && !favoritesSet.has(providerModelKey(model.instanceId, model.slug));
      (isLegacy ? legacyModels : currentModels).push(model);
    }
    if (legacyModels.length === 0) {
      return null;
    }
    return {
      key: modelPickerLegacySectionKey(selectedInstanceId),
      currentModels,
      legacyModels,
      isExpanded: expandedLegacyInstances.has(selectedInstanceId),
    };
  })();

  // A provider whose models run on several backends, such as fx, lists each
  // backend as a collapsible heading. Search and Favorites stay flat.
  const subProviderSections = (() => {
    const subProviders =
      isSearching || selectedInstanceId === "favorites"
        ? undefined
        : subProvidersByTarget.get(selectedInstanceId as ProviderInstanceId | PoolPickerKey);
    if (!subProviders || selectedInstanceId === "favorites") return null;
    const { ungrouped, groups } = groupModelsBySubProvider(
      filteredModels,
      subProviders,
      (model) => model.subProvider,
    );
    return {
      ungrouped,
      sections: groups.map(({ subProvider, models }) => {
        const key = modelPickerSubProviderSectionKey(selectedInstanceId, subProvider.name);
        return {
          key,
          name: subProvider.name,
          unavailableReason: subProvider.unavailableReason,
          models,
          isExpanded: expandedSubProviderKeys.has(key),
        };
      }),
    };
  })();
  const subProviderSectionByKey = new Map(
    subProviderSections?.sections.map((section) => [section.key, section] as const),
  );

  const visibleModels = (() => {
    if (subProviderSections) {
      return [
        ...subProviderSections.ungrouped,
        ...subProviderSections.sections.flatMap((section) =>
          section.isExpanded ? section.models : [],
        ),
      ];
    }
    if (!legacySection) {
      return filteredModels;
    }
    return [
      ...legacySection.currentModels,
      ...(legacySection.isExpanded ? legacySection.legacyModels : []),
    ];
  })();

  const selectedPoolId =
    selectedInstanceId === "favorites" ? null : parsePoolPickerKey(selectedInstanceId);
  const selectedPoolRepresentative =
    selectedPoolId !== null
      ? poolEntryById.get(selectedPoolId)?.representativeInstanceId
      : undefined;
  const selectedEntry =
    selectedInstanceId === "favorites"
      ? undefined
      : selectedPoolId !== null
        ? selectedPoolRepresentative
          ? entryByInstanceId.get(selectedPoolRepresentative)
          : undefined
        : entryByInstanceId.get(selectedInstanceId as ProviderInstanceId);
  const providerSetupEntries =
    !isSearching && canOpenProviderSetup
      ? instanceEntries.filter(
          (entry) =>
            matchesLockedProvider(entry) &&
            shouldOfferModelPickerSetup(
              entry,
              modelOptionsByInstance.get(entry.instanceId) ?? [],
            ) &&
            (selectedEntry
              ? entry.instanceId === selectedEntry.instanceId
              : filteredModels.length === 0),
        )
      : [];

  const updateRequiredNotices = instanceEntries.flatMap((entry) => {
    const shown = isSearching
      ? matchesLockedProvider(entry)
      : entry.instanceId === selectedEntry?.instanceId;
    const notice = shown
      ? formatProviderUpdateRequiredNotice(entry.snapshot, searchQuery, messages, locale)
      : null;
    return notice
      ? [
          {
            instanceId: entry.instanceId,
            notice,
            canUpdateInSettings: !providerUpdateChannelLags(entry.snapshot, searchQuery),
          },
        ]
      : [];
  });

  const modelJumpModelKeys = visibleModels
    .filter((model) => !getModelDisabledReason?.(model.instanceId, model.slug))
    .slice(0, MODEL_PICKER_JUMP_KEYBINDING_COMMANDS.length)
    .map((model) => modelPickerModelKey(model.targetId, model.slug));
  const allItemKeys = ((): string[] => [
    ...flatModels.map((model) => modelPickerModelKey(model.targetId, model.slug)),
    ...new Set(
      flatModels
        .filter((model) => model.isLegacy)
        .map((model) => modelPickerLegacySectionKey(model.targetId)),
    ),
    ...[...subProvidersByTarget].flatMap(([targetId, subProviders]) =>
      subProviders.map((subProvider) =>
        modelPickerSubProviderSectionKey(targetId, subProvider.name),
      ),
    ),
  ])();
  const filteredItemKeys = ((): string[] => {
    const keyOf = (model: ModelPickerItem) => modelPickerModelKey(model.targetId, model.slug);
    if (subProviderSections) {
      return [
        ...subProviderSections.ungrouped.map(keyOf),
        ...subProviderSections.sections.flatMap((section) => [
          section.key,
          ...(section.isExpanded ? section.models.map(keyOf) : []),
        ]),
      ];
    }
    const modelKeys = visibleModels.map(keyOf);
    // The toggle trails the list, so expanding it reveals older models above it.
    return legacySection ? [...modelKeys, legacySection.key] : modelKeys;
  })();
  const filteredModelByKey = ((): ReadonlyMap<string, ModelPickerItem> =>
    new Map(
      visibleModels.map(
        (model) => [modelPickerModelKey(model.targetId, model.slug), model] as const,
      ),
    ))();

  const modelJumpLabelByKey = modelJumpLabelsByKey(
    modelJumpModelKeys,
    keybindings,
    props.terminalOpen,
  );
  const badgedInstanceIds = new Set(
    instanceEntries
      .filter((entry) => shouldShowInstanceBadge(entry, instanceEntries))
      .map((entry) => entry.instanceId),
  );
  const modelListExtraData = {
    badgedInstanceIds,
    favoritesSet,
    modelJumpLabelByKey,
    activeModelKey,
    selectedModelKeySet,
  };

  const onWindowKeyDown = (event: globalThis.KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      event.repeat ||
      event.isComposing ||
      event.keyCode === 229 ||
      isCommandPaletteOpen()
    ) {
      return;
    }

    const command = resolveShortcutCommand(event, keybindings, {
      platform: navigator.platform,
      context: modelJumpShortcutContext,
    });
    if (command === "modelPicker.previousProvider" || command === "modelPicker.nextProvider") {
      event.preventDefault();
      event.stopPropagation();
      const next = adjacentModelPickerProvider({
        entries: sidebarTargets,
        selectedInstanceId,
        direction: command === "modelPicker.nextProvider" ? 1 : -1,
        disabledTargetKeys: new Set([
          ...(lockedDisabledInstanceIds ?? []),
          ...(lockedDisabledPoolKeys ?? []),
        ]),
        selectableUnavailableInstanceIds,
      });
      setSearchQuery("");
      handleSelectTarget(next);
      const nextPoolId = next === "favorites" ? null : parsePoolPickerKey(next);
      const nextTargetName =
        next === "favorites"
          ? gt`Favorites`
          : nextPoolId !== null
            ? (poolEntryById.get(nextPoolId)?.displayName ?? next)
            : (entryByInstanceId.get(next as ProviderInstanceId)?.displayName ?? next);
      announce(nextTargetName, "model-picker");
      return;
    }
    const jumpIndex = modelPickerJumpIndexFromCommand(command ?? "");
    if (jumpIndex === null) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();

    const targetModelKey = modelJumpModelKeys[jumpIndex];
    if (!targetModelKey) {
      return;
    }
    const model = parseModelPickerModelKey(targetModelKey);
    if (!model) {
      return;
    }
    const selectedSlug = handleModelSelect(model.slug, model.targetId);
    if (selectedSlug === null) return;
    const name = flatModels.find(
      (item) => item.slug === selectedSlug && item.targetId === model.targetId,
    )?.name;
    announce(gt`Model: ${{ name: name ?? selectedSlug }}`, "model-picker");
  };

  return (
    // One provider, so moving between provider icons does not repeat the hover delay.
    <TooltipProvider>
      <WindowKeyDownListener onKeyDown={onWindowKeyDown} />
      <div
        ref={pickerContentRef}
        className={cn(
          "relative flex w-screen max-w-90 flex-row overflow-hidden",
          props.docked ? "max-sm:h-56 max-sm:w-full max-sm:max-w-none" : "max-h-86.5",
        )}
        // Docked, the popup sets the height; a minimum here would overflow short windows.
        style={
          props.docked
            ? undefined
            : isSearching
              ? { height: searchHeight }
              : {
                  minHeight: `min(calc(var(--spacing) * ${tallestTabUnits + LIST_CHROME_UNITS} + 1px), calc(var(--spacing) * 86.5))`,
                }
        }
        data-model-picker-content="true"
      >
        {showSidebar && (
          <ModelPickerSidebar
            selectedInstanceId={selectedInstanceId}
            onSelectInstance={handleSelectTarget}
            onSelectGroup={handleSelectGroup}
            onFocusSearch={focusSearchInput}
            instanceEntries={sidebarInstanceEntries}
            poolEntries={sidebarPoolEntries}
            showFavorites
            {...(selectableUnavailableInstanceIds ? { selectableUnavailableInstanceIds } : {})}
            {...(lockedDisabledPoolKeys ? { disabledPoolKeys: lockedDisabledPoolKeys } : {})}
            {...(lockedDisabledInstanceIds
              ? { disabledInstanceIds: lockedDisabledInstanceIds }
              : {})}
            {...(getDisabledInstanceTooltip ? { getDisabledInstanceTooltip } : {})}
          />
        )}

        <Combobox<string, boolean>
          inline
          items={allItemKeys}
          filteredItems={filteredItemKeys}
          filter={null}
          autoHighlight
          open
          virtualized
          multiple={onToggleModel !== undefined}
          value={onToggleModel ? [...selectedModelKeySet] : activeModelKey}
          onItemHighlighted={(modelKey, eventDetails) => {
            highlightedModelKeyRef.current = typeof modelKey === "string" ? modelKey : null;
            if (eventDetails.reason === "keyboard" && eventDetails.index >= 0) {
              void modelListRef.current?.scrollIndexIntoView?.({
                index: eventDetails.index,
                animated: false,
              });
            }
          }}
          onValueChange={(value, details) => {
            const modelKey = Array.isArray(value)
              ? (value.find((key) => !selectedModelKeySet.has(key)) ??
                [...selectedModelKeySet].find((key) => !value.includes(key)))
              : value;
            if (typeof modelKey !== "string") {
              return;
            }
            const legacyInstanceId = parseModelPickerLegacySectionKey(modelKey);
            if (legacyInstanceId) {
              toggleLegacySection(legacyInstanceId);
              return;
            }
            if (subProviderSectionByKey.has(modelKey)) {
              toggleSubProviderSection(modelKey);
              return;
            }
            const model = parseModelPickerModelKey(modelKey);
            if (model) {
              handleModelSelect(
                model.slug,
                model.targetId,
                "shiftKey" in details.event && details.event.shiftKey === true,
              );
            }
          }}
        >
          <div
            className={cn(
              "flex min-h-0 flex-1 flex-col overflow-hidden bg-muted/40",
              showSidebar && "border-l border-border/70",
            )}
          >
            <ComboboxSearchInput
              ref={searchInputRef}
              placeholder={gt`Search models...`}
              value={searchQuery}
              onChange={(e) => {
                if (!isSearching) setSearchHeight(pickerContentRef.current?.offsetHeight ?? 0);
                setSearchQuery(e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) {
                  (e as typeof e & { preventBaseUIHandler?: () => void }).preventBaseUIHandler?.();
                  e.stopPropagation();
                  return;
                }
                if (
                  showSidebar &&
                  !e.altKey &&
                  !e.ctrlKey &&
                  !e.metaKey &&
                  ((e.key === "ArrowLeft" && !e.shiftKey && searchQuery.length === 0) ||
                    (e.key === "Tab" && e.shiftKey))
                ) {
                  const sidebar = e.currentTarget
                    .closest("[data-model-picker-content]")
                    ?.querySelector("[data-model-picker-sidebar]");
                  const button =
                    sidebar?.querySelector<HTMLButtonElement>(
                      'button[aria-pressed="true"]:not(:disabled)',
                    ) ?? sidebar?.querySelector<HTMLButtonElement>("button:not(:disabled)");
                  if (button) {
                    e.preventDefault();
                    e.stopPropagation();
                    button.focus();
                    return;
                  }
                }
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  onRequestClose?.();
                  return;
                }
                if (
                  props.onFocusEffort &&
                  e.key === "ArrowRight" &&
                  !e.altKey &&
                  !e.ctrlKey &&
                  !e.metaKey &&
                  !e.shiftKey &&
                  e.currentTarget.selectionStart === searchQuery.length
                ) {
                  e.preventDefault();
                  e.stopPropagation();
                  // The column shows the selected model's effort, so a highlighted model is picked
                  // first; the owning popup then moves focus to that model's levels.
                  const highlighted = highlightedModelKeyRef.current
                    ? parseModelPickerModelKey(highlightedModelKeyRef.current)
                    : null;
                  const pickedNew =
                    highlighted !== null &&
                    highlightedModelKeyRef.current !== activeModelKey &&
                    handleModelSelect(highlighted.slug, highlighted.targetId) !== null;
                  if (!pickedNew) props.onFocusEffort();
                  return;
                }
                if (e.key === "Enter" && highlightedModelKeyRef.current) {
                  (e as typeof e & { preventBaseUIHandler?: () => void }).preventBaseUIHandler?.();
                  e.preventDefault();
                  e.stopPropagation();
                  const legacyInstanceId = parseModelPickerLegacySectionKey(
                    highlightedModelKeyRef.current,
                  );
                  if (legacyInstanceId) {
                    toggleLegacySection(legacyInstanceId);
                    return;
                  }
                  if (subProviderSectionByKey.has(highlightedModelKeyRef.current)) {
                    toggleSubProviderSection(highlightedModelKeyRef.current);
                    return;
                  }
                  const model = parseModelPickerModelKey(highlightedModelKeyRef.current);
                  if (model) {
                    handleModelSelect(model.slug, model.targetId, e.shiftKey);
                  }
                  return;
                }
                e.stopPropagation();
              }}
              onMouseDown={(e) => e.stopPropagation()}
              onTouchStart={(e) => e.stopPropagation()}
            />

            {showAccountStrip && selectedGroup !== null && selectedInstanceId !== "favorites" ? (
              <ModelPickerAccountStrip
                group={selectedGroup}
                selectedTargetId={selectedInstanceId}
                disabledInstanceIds={lockedDisabledInstanceIds}
                disabledPoolKeys={lockedDisabledPoolKeys}
                selectableUnavailableInstanceIds={selectableUnavailableInstanceIds}
                getDisabledInstanceTooltip={getDisabledInstanceTooltip}
                messageResolver={messages}
                onSelectTarget={handleSelectTarget}
              />
            ) : null}

            <ModelPickerList
              listRef={modelListRef}
              itemKeys={filteredItemKeys}
              extraData={modelListExtraData}
              renderItem={({ item: modelKey, index }) => {
                if (legacySection?.key === modelKey) {
                  return (
                    <ComboboxItem
                      hideIndicator
                      index={index}
                      value={modelKey}
                      aria-expanded={legacySection.isExpanded}
                      className="group w-full cursor-pointer"
                    >
                      <span className="text-sm leading-snug text-muted-foreground group-hover:text-foreground group-data-highlighted:text-foreground">
                        {legacySection.isExpanded
                          ? gt({ context: "collapses the list of older models" })`Show less`
                          : gt({ context: "expands the list of older models" })`Show more`}
                      </span>
                    </ComboboxItem>
                  );
                }
                const subProviderSection = subProviderSectionByKey.get(modelKey);
                if (subProviderSection) {
                  const unavailable = subProviderSection.unavailableReason !== undefined;
                  return (
                    <ComboboxItem
                      hideIndicator
                      index={index}
                      value={modelKey}
                      disabled={unavailable}
                      aria-expanded={unavailable ? undefined : subProviderSection.isExpanded}
                      className="group w-full cursor-pointer"
                    >
                      <div className="min-w-0 flex-1 text-left">
                        <div className="flex min-w-0 items-center gap-2">
                          <div className="min-w-0 truncate text-sm font-normal leading-snug">
                            {subProviderSection.name}
                          </div>
                          {unavailable ? (
                            <Badge variant="outline" size="sm">
                              {gt({ context: "backend cannot be used right now" })`Unavailable`}
                            </Badge>
                          ) : null}
                        </div>
                        <div className="mt-1 text-xs font-normal leading-snug text-muted-foreground">
                          {subProviderSection.unavailableReason ??
                            gt`${plural(
                              { count: subProviderSection.models.length },
                              {
                                one: part`${{ count: subProviderSection.models.length }} model`,
                                other: part`${{ count: subProviderSection.models.length }} models`,
                              },
                            )}`}
                        </div>
                      </div>
                      {unavailable ? null : (
                        <ChevronRightIcon
                          className={cn(
                            "size-4 shrink-0 transition-transform",
                            subProviderSection.isExpanded && "rotate-90",
                          )}
                        />
                      )}
                    </ComboboxItem>
                  );
                }
                const model = filteredModelByKey.get(modelKey);
                if (!model) {
                  return null;
                }
                const disabledReason =
                  getModelDisabledReason?.(model.instanceId, model.slug) ?? null;
                return (
                  <ModelListRow
                    key={modelKey}
                    index={index}
                    slug={model.slug}
                    name={model.name}
                    subProvider={model.subProvider}
                    instanceId={model.instanceId}
                    keyTargetId={model.targetId}
                    driverKind={model.driverKind}
                    providerDisplayName={model.instanceDisplayName}
                    providerAccentColor={model.instanceAccentColor}
                    acpRegistryAgentId={model.acpRegistryAgentId}
                    acpRegistryIconUrl={model.acpRegistryIconUrl}
                    isFavorite={
                      model.poolId === undefined &&
                      favoritesSet.has(providerModelKey(model.instanceId, model.slug))
                    }
                    showFavorite={model.poolId === undefined}
                    isSelected={
                      selectedModelKeys !== undefined
                        ? selectedModelKeySet.has(modelKey)
                        : modelKey === activeModelKey
                    }
                    favoriteStarOnHover={selectedInstanceId === "favorites" && !isSearching}
                    showInstanceBadge={
                      model.poolId !== undefined || badgedInstanceIds.has(model.instanceId)
                    }
                    providerBadgeContent={model.poolId !== undefined ? "pool" : undefined}
                    showNewBadge={model.badge === "new"}
                    unavailable={model.isUnavailable === true}
                    jumpLabel={modelJumpLabelByKey.get(modelKey) ?? null}
                    disabledReason={disabledReason}
                    onToggleFavorite={toggleFavorite}
                  />
                );
              }}
            />
            <ModelPickerProviderNotices
              setupEntries={providerSetupEntries}
              updateRequiredNotices={updateRequiredNotices}
              emptyLabel={
                selectedInstanceId === "favorites" && !isSearching
                  ? gt`No favorites yet`
                  : workspaceModelsScanning
                    ? gt`Searching project models...`
                    : gt`No models found`
              }
              onRequestClose={onRequestClose}
              onOpenProviderSetup={onOpenProviderSetup}
            />
            {props.listFooter}
          </div>
        </Combobox>
      </div>
    </TooltipProvider>
  );
});
