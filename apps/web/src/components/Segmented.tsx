import type { LucideIcon } from "lucide-react";
import type { KeyboardEvent, ReactNode } from "react";

import { cn } from "~/lib/utils";
import { DotMatrix } from "./DotMatrix";

const trackClassName = "segmented-track grid auto-cols-fr grid-flow-col rounded-lg p-0.5";

const itemClassName =
  "relative flex min-w-0 cursor-pointer items-center justify-center gap-1.5 px-3 text-xs font-medium whitespace-nowrap outline-hidden transition-colors duration-200 motion-reduce:transition-none before:pointer-events-none before:absolute before:inset-x-0 before:rounded-md focus-visible:before:ring-2 focus-visible:before:ring-inset focus-visible:before:ring-ring";

/**
 * `sm` is as tall as the small icon buttons it shares a title row with. For a finger a segment is
 * 44px in both, but it reaches past the track, which itself stays slim. The focus ring is drawn on
 * the part inside the track.
 */
type SegmentedSize = "sm" | "default";

const itemSizeClassName: Record<SegmentedSize, string> = {
  sm: "-my-2 min-h-11 before:inset-y-2 sm:my-0 sm:min-h-6 sm:before:inset-y-0 pointer-coarse:-my-2 pointer-coarse:min-h-11 pointer-coarse:before:inset-y-2",
  default:
    "-my-1.5 min-h-11 before:inset-y-1.5 sm:my-0 sm:min-h-7 sm:before:inset-y-0 pointer-coarse:-my-1.5 pointer-coarse:min-h-11 pointer-coarse:before:inset-y-1.5",
};

/** The raised part of the track. It slides, so a switch shows where it went. */
function SlidingMarker({ index, count }: { readonly index: number; readonly count: number }) {
  return (
    <span
      aria-hidden
      className="segmented-thumb absolute inset-y-0.5 start-0.5 -z-10 transition-[translate] duration-350 ease-spring motion-reduce:transition-none"
      style={{
        width: `calc((100% - 4px) / ${count})`,
        translate: `${Math.max(0, index) * 100}% 0`,
      }}
    />
  );
}

function SegmentIcon({
  icon: Icon,
  active,
  className,
}: {
  readonly icon: LucideIcon;
  readonly active: boolean;
  readonly className?: string;
}) {
  return (
    <Icon
      aria-hidden
      className={cn(
        "size-3.5 shrink-0 transition-[scale] duration-350 ease-spring-pop motion-reduce:transition-none",
        active && "scale-110",
        className,
      )}
    />
  );
}

/** Two or three ways to see or send the same thing. */
export function Segmented<Value extends string>({
  value,
  options,
  onChange,
  label,
  size = "default",
  className,
}: {
  readonly value: Value;
  readonly options: ReadonlyArray<{
    readonly value: Value;
    readonly label: ReactNode;
    readonly icon?: LucideIcon;
  }>;
  readonly onChange: (value: Value) => void;
  readonly label: string;
  readonly size?: SegmentedSize;
  readonly className?: string;
}) {
  return (
    <div role="group" aria-label={label} className={cn(trackClassName, "shrink-0", className)}>
      <SlidingMarker
        index={options.findIndex((option) => option.value === value)}
        count={options.length}
      />
      {options.map((option) => {
        const Icon = option.icon;
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(option.value)}
            className={cn(
              itemClassName,
              itemSizeClassName[size],
              "max-sm:min-w-11",
              active ? "text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {Icon === undefined ? null : <SegmentIcon icon={Icon} active={active} />}
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/** Tabs over one panel, in the same track. `idPrefix` ties each tab to its panel's id. */
export function SegmentedTabs<Value extends string>({
  value,
  tabs,
  onChange,
  label,
  idPrefix,
  size = "default",
  className,
}: {
  readonly value: Value;
  readonly tabs: ReadonlyArray<{
    readonly value: Value;
    readonly label: string;
    readonly count?: number;
    /** Still being counted. */
    readonly counting?: boolean;
    readonly icon?: LucideIcon;
  }>;
  readonly onChange: (value: Value) => void;
  readonly label: string;
  readonly idPrefix: string;
  readonly size?: SegmentedSize;
  readonly className?: string;
}) {
  const index = tabs.findIndex((tab) => tab.value === value);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? tabs.length - 1
          : event.key === "ArrowRight"
            ? (index + 1) % tabs.length
            : event.key === "ArrowLeft"
              ? (index - 1 + tabs.length) % tabs.length
              : null;
    const tab = next === null ? undefined : tabs[next];
    if (tab === undefined) return;
    event.preventDefault();
    event.currentTarget.querySelector<HTMLElement>(`[data-tab="${tab.value}"]`)?.focus();
    onChange(tab.value);
  };
  return (
    <div
      role="tablist"
      aria-label={label}
      className={cn(trackClassName, "min-w-0", className)}
      onKeyDown={onKeyDown}
    >
      <SlidingMarker index={index} count={tabs.length} />
      {tabs.map((tab) => {
        const Icon = tab.icon;
        const active = tab.value === value;
        return (
          <button
            key={tab.value}
            id={`${idPrefix}-${tab.value}-tab`}
            type="button"
            role="tab"
            aria-selected={active}
            aria-controls={`${idPrefix}-${tab.value}-panel`}
            tabIndex={active ? 0 : -1}
            data-tab={tab.value}
            onClick={() => onChange(tab.value)}
            className={cn(
              itemClassName,
              itemSizeClassName[size],
              "@max-md:px-1.5",
              active ? "text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {Icon === undefined ? null : (
              <SegmentIcon icon={Icon} active={active} className="@max-md:hidden" />
            )}
            <span className="truncate">{tab.label}</span>
            {tab.counting === true ? (
              <DotMatrix mark="scanning" className="text-icon-muted @max-sm:hidden" />
            ) : (tab.count ?? 0) > 0 ? (
              <span
                aria-hidden
                className="shrink-0 text-2xs font-normal text-muted-foreground tabular-nums @max-sm:hidden"
              >
                {tab.count}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
