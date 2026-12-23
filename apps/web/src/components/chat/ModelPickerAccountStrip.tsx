import type { ProviderInstanceId } from "@stego-dev/contracts";
import { accountUsageWindows, remainingPercent } from "@stego-dev/shared/usageLimits";
import { useGT } from "gt-react";
import { LayersIcon, TriangleAlertIcon } from "lucide-react";
import { useLayoutEffect, useRef, type ReactNode } from "react";

import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";
import type { MessageResolver } from "../../i18n/messages";
import {
  isProviderInstancePickerReady,
  normalizeProviderAccentColor,
  type ProviderInstanceEntry,
} from "../../providerInstances";
import { poolPickerKey, type PoolPickerKey } from "../../providerPools";
import { remainingTone, type AccountMeterTone } from "../settings/AccountMeter";
import { SlidingHighlight } from "../SlidingHighlight";
import { ScrollArea } from "../ui/scroll-area";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { describeUnavailableInstance, type ModelPickerSidebarGroup } from "./ModelPickerSidebar";

type AccountTargetId = ProviderInstanceId | PoolPickerKey;

const ringClassName: Record<AccountMeterTone, string> = {
  plenty: "text-success",
  low: "text-warning",
  out: "text-destructive",
};

/** What the account has left before its tightest limit, as a ring around the account's own color. */
function AccountMark({
  left,
  color,
  selected,
}: {
  readonly left: number | null;
  readonly color: string | undefined;
  readonly selected: boolean;
}) {
  return (
    <span aria-hidden className="relative flex size-3.5 shrink-0 items-center justify-center">
      {left === null ? null : (
        <svg
          viewBox="0 0 14 14"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          className={cn(
            "absolute inset-0 size-full -rotate-90",
            ringClassName[remainingTone(left)],
          )}
        >
          <circle cx={7} cy={7} r={5.75} className="opacity-25" />
          {left === 0 ? null : (
            <circle
              cx={7}
              cy={7}
              r={5.75}
              pathLength={1}
              strokeDasharray={1}
              strokeDashoffset={1 - left / 100}
              strokeLinecap="round"
              className="transition-[stroke-dashoffset] duration-700 ease-drawer starting:[stroke-dashoffset:1] motion-reduce:transition-none"
            />
          )}
        </svg>
      )}
      {left !== null && color === undefined ? null : (
        <span
          className={cn(
            "size-1.5 rounded-full",
            color === undefined && (selected ? "bg-primary" : "bg-muted-foreground/45"),
          )}
          style={color === undefined ? undefined : { backgroundColor: color }}
        />
      )}
    </span>
  );
}

function AccountChip({
  targetKey,
  kind,
  name,
  label,
  tooltip,
  accentColor,
  selected,
  disabled,
  mark,
  count,
  onSelect,
}: {
  readonly targetKey: AccountTargetId;
  readonly kind: "pool" | "instance";
  readonly name: string;
  readonly label: string;
  readonly tooltip: string | null;
  readonly accentColor: string | undefined;
  readonly selected: boolean;
  readonly disabled: boolean;
  readonly mark: ReactNode;
  readonly count?: number;
  readonly onSelect: (targetId: AccountTargetId) => void;
}) {
  const button = (
    <button
      type="button"
      disabled={disabled}
      aria-pressed={selected}
      aria-label={label}
      data-highlight-key={targetKey}
      data-model-picker-target={targetKey}
      data-model-picker-target-kind={kind}
      data-provider-accent-color={accentColor}
      onClick={() => onSelect(targetKey)}
      className={cn(
        "flex h-6 w-full min-w-0 cursor-pointer items-center justify-center gap-1.5 rounded-md px-2 text-xs whitespace-nowrap outline-none transition-colors duration-200 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset pointer-coarse:h-9",
        selected ? "font-medium text-foreground" : "text-muted-foreground hover:text-foreground",
        disabled && "cursor-not-allowed opacity-50 hover:text-muted-foreground",
      )}
    >
      {mark}
      <span className="max-w-36 truncate">{name}</span>
      {count === undefined ? null : (
        <span aria-hidden className="text-2xs font-normal text-muted-foreground tabular-nums">
          {count}
        </span>
      )}
    </button>
  );
  if (tooltip === null) return <span className="flex flex-auto">{button}</span>;
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="flex flex-auto">{button}</span>} />
      <TooltipPopup side="bottom" align="center">
        {tooltip}
      </TooltipPopup>
    </Tooltip>
  );
}

/** Which account of one provider the models run on: its pools first, then every account. */
export function ModelPickerAccountStrip({
  group,
  selectedTargetId,
  disabledInstanceIds,
  disabledPoolKeys,
  selectableUnavailableInstanceIds,
  getDisabledInstanceTooltip,
  messageResolver,
  onSelectTarget,
}: {
  readonly group: ModelPickerSidebarGroup;
  readonly selectedTargetId: AccountTargetId;
  readonly disabledInstanceIds: ReadonlySet<ProviderInstanceId> | undefined;
  readonly disabledPoolKeys: ReadonlySet<PoolPickerKey> | undefined;
  readonly selectableUnavailableInstanceIds: ReadonlySet<ProviderInstanceId> | undefined;
  readonly getDisabledInstanceTooltip: ((entry: ProviderInstanceEntry) => string) | undefined;
  readonly messageResolver: MessageResolver;
  readonly onSelectTarget: (targetId: AccountTargetId) => void;
}) {
  const gt = useGT();
  const now = Date.parse(`${useNowMinute()}:00.000Z`);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const shownGroupRef = useRef<string | null>(null);
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- scrolls the chosen account's DOM node into view when it sits past the edge of the strip
  useLayoutEffect(() => {
    // Only a strip that is already on screen has somewhere to glide from.
    const glide =
      shownGroupRef.current === group.key &&
      !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    shownGroupRef.current = group.key;
    trackRef.current
      ?.querySelector(`[data-highlight-key="${CSS.escape(selectedTargetId)}"]`)
      ?.scrollIntoView({
        block: "nearest",
        inline: "nearest",
        behavior: glide ? "smooth" : "auto",
      });
  }, [group.key, selectedTargetId]);
  return (
    <div
      data-model-picker-account-strip="true"
      role="group"
      aria-label={group.label}
      className="shrink-0 border-b border-border/60"
      onWheel={(event) => {
        if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
        trackRef.current?.closest("[data-slot=scroll-area-viewport]")?.scrollBy(event.deltaY, 0);
      }}
      onMouseDown={(event) => event.stopPropagation()}
      onTouchStart={(event) => event.stopPropagation()}
    >
      <ScrollArea hideScrollbars scrollFade focusRing={false} radius="none" className="h-auto">
        <div className="w-max min-w-full px-2.5 py-2">
          <div
            key={group.key}
            ref={trackRef}
            className="relative isolate flex rounded-lg bg-foreground/6 p-0.5 transition-opacity duration-200 starting:opacity-0 motion-reduce:transition-none"
          >
            <SlidingHighlight
              activeKey={selectedTargetId}
              layoutKey={group.targets.map((target) => target.key).join("|")}
              fit="card"
              className="-z-10 rounded-md border-0 bg-background shadow-xs dark:bg-foreground/12"
            />
            {group.pools.map((pool) => {
              const targetKey = poolPickerKey(pool.poolId);
              const selected = selectedTargetId === targetKey;
              const accentColor = normalizeProviderAccentColor(pool.accentColor);
              return (
                <AccountChip
                  key={targetKey}
                  targetKey={targetKey}
                  kind="pool"
                  name={pool.displayName}
                  label={pool.displayName}
                  tooltip={null}
                  accentColor={accentColor}
                  selected={selected}
                  disabled={disabledPoolKeys?.has(targetKey) ?? false}
                  count={pool.memberInstanceIds.length}
                  mark={
                    <LayersIcon
                      aria-hidden
                      className={cn("size-3.5 shrink-0", selected && "text-primary")}
                      style={accentColor === undefined ? undefined : { color: accentColor }}
                    />
                  }
                  onSelect={onSelectTarget}
                />
              );
            })}
            {group.instances.map((entry) => {
              const selected = selectedTargetId === entry.instanceId;
              const unavailable = !isProviderInstancePickerReady(entry);
              const outOfContext = disabledInstanceIds?.has(entry.instanceId) ?? false;
              const reachable = selectableUnavailableInstanceIds?.has(entry.instanceId) ?? false;
              const accentColor = normalizeProviderAccentColor(entry.accentColor);
              const windows = unavailable ? [] : accountUsageWindows(entry.snapshot, now);
              const left = windows.length === 0 ? null : Math.min(...windows.map(remainingPercent));
              const leftText = left === null ? null : gt`${{ percent: left }}% left`;
              const problem = unavailable
                ? describeUnavailableInstance(entry, messageResolver)
                : outOfContext
                  ? (getDisabledInstanceTooltip?.(entry) ?? entry.displayName)
                  : null;
              return (
                <AccountChip
                  key={entry.instanceId}
                  targetKey={entry.instanceId}
                  kind="instance"
                  name={entry.displayName}
                  label={
                    problem ??
                    (leftText === null ? entry.displayName : `${entry.displayName}, ${leftText}`)
                  }
                  tooltip={problem ?? leftText}
                  accentColor={accentColor}
                  selected={selected}
                  disabled={(unavailable && !reachable) || outOfContext}
                  mark={
                    unavailable ? (
                      <TriangleAlertIcon aria-hidden className="size-3.5 shrink-0 text-warning" />
                    ) : (
                      <AccountMark left={left} color={accentColor} selected={selected} />
                    )
                  }
                  onSelect={onSelectTarget}
                />
              );
            })}
          </div>
        </div>
      </ScrollArea>
    </div>
  );
}
