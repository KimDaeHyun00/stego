import { Toolbar } from "@base-ui/react/toolbar";
import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderDriverKind,
  type ProviderInstanceId,
} from "@stego-dev/contracts";
import type { PoolPickerEntry, PoolPickerKey } from "../../providerPools";
import { poolPickerKey } from "../../providerPools";
import { memo, type Dispatch, type SetStateAction, useLayoutEffect, useRef, useState } from "react";
import { msg, T, useMessages } from "gt-react";
import { StarIcon } from "lucide-react";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { cn } from "~/lib/utils";
import type { MessageResolver } from "../../i18n/messages";
import {
  isProviderInstancePickerReady,
  shouldShowInstanceBadge,
  type ProviderInstanceEntry,
} from "../../providerInstances";

export type ModelPickerSidebarTargetId = ProviderInstanceId | PoolPickerKey | "favorites";

export type ModelPickerSidebarTarget =
  | {
      readonly kind: "instance";
      readonly key: ProviderInstanceId;
      readonly entry: ProviderInstanceEntry;
    }
  | { readonly kind: "pool"; readonly key: PoolPickerKey; readonly pool: PoolPickerEntry };

export interface ModelPickerSidebarGroup {
  readonly key: string;
  readonly driverKind: ProviderDriverKind;
  readonly label: string;
  readonly representativeEntry: ProviderInstanceEntry;
  readonly instances: ReadonlyArray<ProviderInstanceEntry>;
  readonly pools: ReadonlyArray<PoolPickerEntry>;
  /** Pools first (recommended), then individual accounts. */
  readonly targets: ReadonlyArray<ModelPickerSidebarTarget>;
}

/** One sidebar rail slot per provider driver (and per ACP registry agent id). */
export function modelPickerProviderGroupKey(input: {
  readonly driverKind: ProviderDriverKind;
  readonly acpRegistryAgentId?: string | undefined;
  readonly instanceId?: ProviderInstanceId | undefined;
}): string {
  if (input.driverKind === "acpRegistry") {
    const agentId = input.acpRegistryAgentId?.trim();
    if (agentId) return `acpRegistry:${agentId}`;
    if (input.instanceId) return `acpRegistry:local:${input.instanceId}`;
  }
  return input.driverKind;
}

/** Groups accounts and pools by provider so the left rail shows one icon per provider. */
export function deriveModelPickerSidebarGroups(input: {
  readonly instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly poolEntries: ReadonlyArray<PoolPickerEntry>;
}): ReadonlyArray<ModelPickerSidebarGroup> {
  const entryById = new Map(input.instanceEntries.map((entry) => [entry.instanceId, entry]));
  const buckets = new Map<
    string,
    {
      readonly key: string;
      readonly driverKind: ProviderDriverKind;
      readonly instances: ProviderInstanceEntry[];
      readonly pools: PoolPickerEntry[];
    }
  >();

  for (const entry of input.instanceEntries) {
    const key = modelPickerProviderGroupKey({
      driverKind: entry.driverKind,
      acpRegistryAgentId: entry.acpRegistryAgentId,
      instanceId: entry.instanceId,
    });
    const bucket = buckets.get(key);
    if (bucket) {
      bucket.instances.push(entry);
    } else {
      buckets.set(key, {
        key,
        driverKind: entry.driverKind,
        instances: [entry],
        pools: [],
      });
    }
  }

  for (const pool of input.poolEntries) {
    const representative = entryById.get(pool.representativeInstanceId);
    const key = representative
      ? modelPickerProviderGroupKey({
          driverKind: representative.driverKind,
          acpRegistryAgentId: representative.acpRegistryAgentId,
          instanceId: representative.instanceId,
        })
      : pool.driverKind;
    const bucket = buckets.get(key);
    if (bucket) {
      bucket.pools.push(pool);
    }
  }

  const groups: ModelPickerSidebarGroup[] = [];
  for (const bucket of buckets.values()) {
    const representativeEntry =
      bucket.instances.find(isProviderInstancePickerReady) ?? bucket.instances[0];
    if (!representativeEntry) continue;
    const targets: ModelPickerSidebarTarget[] = [
      ...bucket.pools.map((pool) => ({
        kind: "pool" as const,
        key: poolPickerKey(pool.poolId),
        pool,
      })),
      ...bucket.instances.map((entry) => ({
        kind: "instance" as const,
        key: entry.instanceId,
        entry,
      })),
    ];
    const singleAccountOnly = bucket.instances.length === 1 && bucket.pools.length === 0;
    const label = singleAccountOnly
      ? representativeEntry.displayName
      : bucket.driverKind === "acpRegistry"
        ? representativeEntry.displayName
        : (PROVIDER_DISPLAY_NAMES[bucket.driverKind] ?? representativeEntry.displayName);
    groups.push({
      key: bucket.key,
      driverKind: bucket.driverKind,
      label,
      representativeEntry,
      instances: bucket.instances,
      pools: bucket.pools,
      targets,
    });
  }
  return groups;
}

/** Flat target order across provider groups: each provider's pools first, then its accounts. */
export function deriveModelPickerSidebarTargets(input: {
  readonly instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly poolEntries: ReadonlyArray<PoolPickerEntry>;
}): ReadonlyArray<ModelPickerSidebarTarget> {
  return deriveModelPickerSidebarGroups(input).flatMap((group) => group.targets);
}

export function describeUnavailableInstance(
  entry: ProviderInstanceEntry,
  resolve: MessageResolver,
): string {
  const label = entry.displayName;
  // An unavailable instance (a driver this build lacks or the policy leaves out) says why instead.
  if ((!entry.enabled && entry.isAvailable) || entry.status === "disabled") {
    return resolve(msg`${{ label }}: Disabled in settings.`);
  }
  if (entry.status === "ready" && entry.isAvailable) {
    return label;
  }
  const message = entry.snapshot.message?.trim();
  if (message) {
    return resolve(
      entry.status === "error"
        ? msg`${{ label }}: Unavailable. ${{ message }}`
        : entry.status === "warning"
          ? msg`${{ label }}: Limited. ${{ message }}`
          : msg`${{ label }}: Not ready. ${{ message }}`,
    );
  }
  return resolve(
    entry.status === "error"
      ? msg`${{ label }}: Unavailable.`
      : entry.status === "warning"
        ? msg`${{ label }}: Limited.`
        : msg`${{ label }}: Not ready.`,
  );
}

export function isModelPickerSidebarTargetDisabled(
  target: ModelPickerSidebarTarget,
  options: {
    readonly disabledInstanceIds: ReadonlySet<ProviderInstanceId> | undefined;
    readonly disabledPoolKeys: ReadonlySet<PoolPickerKey> | undefined;
    readonly selectableUnavailableInstanceIds: ReadonlySet<ProviderInstanceId> | undefined;
  },
): boolean {
  if (target.kind === "pool") {
    return options.disabledPoolKeys?.has(target.key) ?? false;
  }
  const isUnavailable = !isProviderInstancePickerReady(target.entry);
  const isContextDisabled = options.disabledInstanceIds?.has(target.entry.instanceId) ?? false;
  const unavailableSelectionIsReachable =
    options.selectableUnavailableInstanceIds?.has(target.entry.instanceId) ?? false;
  return (isUnavailable && !unavailableSelectionIsReachable) || isContextDisabled;
}

const PICKER_TOOLTIP_SIDE = "left" as const;
const PICKER_TOOLTIP_SIDE_OFFSET = 8;

const ModelPickerSidebarGroupItem = memo(function ModelPickerSidebarGroupItem(props: {
  group: ModelPickerSidebarGroup;
  instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  selectedInstanceId: ModelPickerSidebarTargetId;
  selected: boolean;
  hovered: boolean;
  disabledInstanceIds: ReadonlySet<ProviderInstanceId> | undefined;
  disabledPoolKeys: ReadonlySet<PoolPickerKey> | undefined;
  selectableUnavailableInstanceIds: ReadonlySet<ProviderInstanceId> | undefined;
  getDisabledInstanceTooltip: ((entry: ProviderInstanceEntry) => string) | undefined;
  messageResolver: MessageResolver;
  onSelectGroup: (group: ModelPickerSidebarGroup) => void;
  setHoveredGroupKey: Dispatch<SetStateAction<string | null>>;
}) {
  const { group } = props;
  const entry = group.representativeEntry;
  const isSingleAccountOnly = group.instances.length === 1 && group.pools.length === 0;
  const isDisabled = group.targets.every((target) =>
    isModelPickerSidebarTargetDisabled(target, {
      disabledInstanceIds: props.disabledInstanceIds,
      disabledPoolKeys: props.disabledPoolKeys,
      selectableUnavailableInstanceIds: props.selectableUnavailableInstanceIds,
    }),
  );
  const isContextDisabled = group.instances.every(
    (instance) => props.disabledInstanceIds?.has(instance.instanceId) ?? false,
  );
  const hasPool = group.pools.length > 0;
  const isMultiAccount = group.instances.length > 1;
  const selectedPool = group.pools.find(
    (pool) => poolPickerKey(pool.poolId) === props.selectedInstanceId,
  );
  const iconAccentColor = hasPool
    ? (selectedPool?.accentColor ?? group.pools[0]?.accentColor)
    : isSingleAccountOnly
      ? entry.accentColor
      : undefined;
  const showSingleInstanceBadge =
    isSingleAccountOnly && shouldShowInstanceBadge(entry, props.instanceEntries);
  const showCountBadge = !hasPool && isMultiAccount;
  const indicatorBackground =
    props.hovered && !isDisabled
      ? "var(--muted)"
      : props.selected
        ? "var(--background)"
        : "color-mix(in oklab, var(--muted) 30%, transparent)";

  const tooltip = isDisabled
    ? isContextDisabled
      ? (props.getDisabledInstanceTooltip?.(entry) ?? group.label)
      : describeUnavailableInstance(entry, props.messageResolver)
    : isSingleAccountOnly
      ? group.label
      : hasPool
        ? `${group.label} · ${group.pools[0]!.displayName}`
        : `${group.label} (${group.instances.length})`;

  const button = (
    <Toolbar.Button
      className={cn(
        "relative isolate flex w-full cursor-pointer aspect-square items-center justify-center rounded-md transition-colors hover:bg-foreground/10 focus-visible:bg-foreground/10 focus-visible:outline-none",
        isDisabled && "opacity-50 cursor-not-allowed hover:bg-transparent",
      )}
      data-provider-accent-color={iconAccentColor}
      onClick={() => !isDisabled && props.onSelectGroup(group)}
      onMouseEnter={() => props.setHoveredGroupKey(group.key)}
      onMouseLeave={() =>
        props.setHoveredGroupKey((current) => (current === group.key ? null : current))
      }
      onFocus={() => props.setHoveredGroupKey(group.key)}
      onBlur={() => props.setHoveredGroupKey((current) => (current === group.key ? null : current))}
      disabled={isDisabled}
      focusableWhenDisabled={!isDisabled}
      aria-pressed={props.selected}
      type="button"
      aria-label={isDisabled ? tooltip : group.label}
    >
      <span className="relative inline-flex size-6 items-center justify-center">
        <ProviderInstanceIcon
          driverKind={entry.driverKind}
          displayName={
            hasPool ? (selectedPool?.displayName ?? group.pools[0]!.displayName) : entry.displayName
          }
          accentColor={iconAccentColor}
          acpRegistryAgentId={entry.acpRegistryAgentId}
          acpRegistryIconUrl={entry.acpRegistryIconUrl}
          showBadge={hasPool || showSingleInstanceBadge}
          {...(hasPool ? { badgeContent: "pool" as const } : {})}
          className="size-6 z-30"
          iconClassName="size-5"
          indicatorBackground={indicatorBackground}
          {...(hasPool || iconAccentColor ? { badgeClassName: "h-3 min-w-3 px-0.5 text-5xs" } : {})}
        />
        {showCountBadge ? (
          <span
            data-model-picker-group-count={group.instances.length}
            className="pointer-events-none absolute right-0 bottom-0 z-40 flex h-3.5 min-w-3.5 items-center justify-center rounded-full border bg-card px-0.5 text-5xs font-semibold leading-none text-muted-foreground shadow-sm tabular-nums"
            style={{ borderColor: indicatorBackground }}
            aria-hidden
          >
            {group.instances.length > 99 ? "99+" : group.instances.length}
          </span>
        ) : null}
      </span>
    </Toolbar.Button>
  );

  const trigger = isDisabled ? <span className="relative block w-full">{button}</span> : button;

  return (
    <div className="relative w-full" data-model-picker-provider={group.key}>
      <Tooltip>
        <TooltipTrigger render={trigger} />
        <TooltipPopup
          side={PICKER_TOOLTIP_SIDE}
          sideOffset={PICKER_TOOLTIP_SIDE_OFFSET}
          align="center"
        >
          {tooltip}
        </TooltipPopup>
      </Tooltip>
    </div>
  );
});

export const ModelPickerSidebar = memo(function ModelPickerSidebar(props: {
  selectedInstanceId: ModelPickerSidebarTargetId;
  onSelectInstance: (instanceId: ModelPickerSidebarTargetId) => void;
  onSelectGroup?: (group: ModelPickerSidebarGroup) => void;
  onFocusSearch: () => void;
  instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  poolEntries?: ReadonlyArray<PoolPickerEntry>;
  showFavorites?: boolean;
  disabledInstanceIds?: ReadonlySet<ProviderInstanceId>;
  disabledPoolKeys?: ReadonlySet<PoolPickerKey>;
  selectableUnavailableInstanceIds?: ReadonlySet<ProviderInstanceId>;
  getDisabledInstanceTooltip?: (entry: ProviderInstanceEntry) => string;
}) {
  const m = useMessages();
  const showFavorites = props.showFavorites ?? true;
  const [hoveredGroupKey, setHoveredGroupKey] = useState<string | null>(null);
  const sidebarContentRef = useRef<HTMLDivElement>(null);
  const [selectedIndicatorTop, setSelectedIndicatorTop] = useState<number | null>(null);
  const groups = deriveModelPickerSidebarGroups({
    instanceEntries: props.instanceEntries,
    poolEntries: props.poolEntries ?? [],
  });
  const selectedGroupKey =
    props.selectedInstanceId === "favorites"
      ? "favorites"
      : (groups.find((group) =>
          group.targets.some((target) => target.key === props.selectedInstanceId),
        )?.key ?? null);

  const handleSelectGroup = (group: ModelPickerSidebarGroup) => {
    if (props.onSelectGroup) {
      props.onSelectGroup(group);
      return;
    }
    const firstEnabled = group.targets.find(
      (target) =>
        !isModelPickerSidebarTargetDisabled(target, {
          disabledInstanceIds: props.disabledInstanceIds,
          disabledPoolKeys: props.disabledPoolKeys,
          selectableUnavailableInstanceIds: props.selectableUnavailableInstanceIds,
        }),
    );
    const target = firstEnabled ?? group.targets[0];
    if (target) props.onSelectInstance(target.key);
  };

  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- reads the selected provider item's DOM offset to position the selection indicator
  useLayoutEffect(() => {
    const content = sidebarContentRef.current;
    if (!content || selectedGroupKey === null) {
      setSelectedIndicatorTop(null);
      return;
    }
    const selectedItem = Array.from(
      content.querySelectorAll<HTMLElement>("[data-model-picker-provider]"),
    ).find((item) => item.dataset.modelPickerProvider === selectedGroupKey);
    if (!selectedItem) {
      setSelectedIndicatorTop(null);
      return;
    }
    setSelectedIndicatorTop(selectedItem.offsetTop + selectedItem.offsetHeight / 2 - 10);
  }, [
    // Adding, removing or reordering providers moves the selected item, so the indicator re-measures.
    props.instanceEntries,
    props.poolEntries,
    selectedGroupKey,
    showFavorites,
  ]);

  return (
    <Toolbar.Root
      className="w-11 shrink-0 overflow-hidden bg-muted/30"
      data-model-picker-sidebar="true"
      aria-label={m(msg("Providers"))}
      orientation="vertical"
      onKeyDown={(event) => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        if (event.key === "ArrowRight") {
          event.preventDefault();
          props.onFocusSearch();
          return;
        }
      }}
    >
      <div className="h-full overflow-y-auto overscroll-contain [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <div ref={sidebarContentRef} className="relative flex min-h-full flex-col gap-1 p-1">
          {selectedIndicatorTop !== null ? (
            <div
              data-model-picker-selected-indicator="true"
              className="pointer-events-none absolute right-1 z-10 h-5 w-0.75 rounded-full bg-primary transition-[top] duration-200 ease-out"
              style={{ top: selectedIndicatorTop }}
            />
          ) : null}
          {showFavorites ? (
            <>
              <div className="relative w-full" data-model-picker-provider="favorites">
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Toolbar.Button
                        className={cn(
                          "relative isolate flex w-full cursor-pointer aspect-square items-center justify-center rounded-md transition-colors hover:bg-foreground/10 focus-visible:bg-foreground/10 focus-visible:outline-none",
                        )}
                        onClick={() => props.onSelectInstance("favorites")}
                        type="button"
                        aria-label={m(msg("Favorites"))}
                        aria-pressed={props.selectedInstanceId === "favorites"}
                      >
                        <StarIcon className="size-5 fill-current shrink-0" aria-hidden />
                      </Toolbar.Button>
                    }
                  />
                  <TooltipPopup
                    side={PICKER_TOOLTIP_SIDE}
                    sideOffset={PICKER_TOOLTIP_SIDE_OFFSET}
                    align="center"
                  >
                    <T>Favorites</T>
                  </TooltipPopup>
                </Tooltip>
              </div>
              <div className="border-b border-border/70" aria-hidden="true" />
            </>
          ) : null}

          {groups.map((group) => (
            <ModelPickerSidebarGroupItem
              key={group.key}
              group={group}
              instanceEntries={props.instanceEntries}
              selectedInstanceId={props.selectedInstanceId}
              selected={selectedGroupKey === group.key}
              hovered={hoveredGroupKey === group.key}
              disabledInstanceIds={props.disabledInstanceIds}
              disabledPoolKeys={props.disabledPoolKeys}
              selectableUnavailableInstanceIds={props.selectableUnavailableInstanceIds}
              getDisabledInstanceTooltip={props.getDisabledInstanceTooltip}
              messageResolver={m}
              onSelectGroup={handleSelectGroup}
              setHoveredGroupKey={setHoveredGroupKey}
            />
          ))}
        </div>
      </div>
    </Toolbar.Root>
  );
});
