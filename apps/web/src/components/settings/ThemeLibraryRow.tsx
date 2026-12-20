import { T, useGT } from "gt-react";
import { CheckIcon, MoonIcon, SunIcon } from "lucide-react";
import { useRef, type ReactNode } from "react";

import { cn } from "../../lib/utils";
import type { ThemeAppearance } from "../../themePalette";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

export function ThemeVariantReadout({ mode, label }: { mode: ThemeAppearance; label: string }) {
  const Icon = mode === "light" ? SunIcon : MoonIcon;
  return (
    <div className="min-w-0">
      <span className="mb-1 flex items-center gap-1 text-2xs font-medium text-muted-foreground">
        <Icon aria-hidden className="size-3" />
        {mode === "light" ? <T>Light</T> : <T>Dark</T>}
      </span>
      <span className="flex h-7 min-w-0 items-center text-sm text-foreground sm:h-6 sm:text-xs">
        <span className="min-w-0 truncate">{label}</span>
      </span>
    </div>
  );
}

export function ThemeVariantSelect({
  mode,
  collectionLabel,
  options,
  onSelect,
}: {
  mode: ThemeAppearance;
  collectionLabel: string;
  options: ReadonlyArray<{
    themeId: string;
    label: string;
    active: boolean;
  }>;
  onSelect: (themeId: string) => void;
}) {
  const gt = useGT();
  const selected = options.find((option) => option.active) ?? options[0];
  if (!selected) return null;
  const Icon = mode === "light" ? SunIcon : MoonIcon;

  return (
    <div className="min-w-0">
      <span className="mb-1 flex items-center gap-1 text-2xs font-medium text-muted-foreground">
        <Icon aria-hidden className="size-3" />
        {mode === "light" ? <T>Light</T> : <T>Dark</T>}
      </span>
      <Select
        items={options.map((option) => ({ label: option.label, value: option.themeId }))}
        value={selected.themeId}
        onValueChange={(value) => {
          if (typeof value === "string" && value !== selected.themeId) onSelect(value);
        }}
      >
        <SelectTrigger
          aria-label={
            mode === "light"
              ? gt`Choose light variant for ${{ collection: collectionLabel }}`
              : gt`Choose dark variant for ${{ collection: collectionLabel }}`
          }
          className="w-full min-w-0"
          size="xs"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectPopup align="start" alignItemWithTrigger={false}>
          {options.map((option) => (
            <SelectItem key={option.themeId} label={option.label} value={option.themeId}>
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="min-w-0 truncate">{option.label}</span>
                {option.active ? (
                  <CheckIcon aria-hidden className="size-3.5 shrink-0 text-primary" />
                ) : null}
              </span>
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </div>
  );
}

function ActiveModeStatus({ activeModes }: { activeModes: ReadonlyArray<ThemeAppearance> }) {
  if (activeModes.length === 0) return null;
  const hasLight = activeModes.includes("light");
  const hasDark = activeModes.includes("dark");
  return (
    <span className="inline-flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
      <CheckIcon aria-hidden className="size-3.5 shrink-0 text-primary" />
      {hasLight ? (
        <span className="inline-flex items-center gap-0.5">
          <SunIcon aria-hidden className="size-3 text-primary" />
          <T>Light</T>
        </span>
      ) : null}
      {hasLight && hasDark ? <span aria-hidden>+</span> : null}
      {hasDark ? (
        <span className="inline-flex items-center gap-0.5">
          <MoonIcon aria-hidden className="size-3 text-primary" />
          <T>Dark</T>
        </span>
      ) : null}
    </span>
  );
}

export function ThemeLibraryRow({
  title,
  preview,
  activeModes,
  supportedModes,
  useAriaLabel,
  onUse,
  onUseMode,
  actions,
  variantControls,
  onInspect,
  onInspectEnd,
  rowKey,
}: {
  title: string;
  preview: ReactNode;
  activeModes: ReadonlyArray<ThemeAppearance>;
  supportedModes: ReadonlyArray<ThemeAppearance>;
  useAriaLabel: string;
  onUse: () => void;
  onUseMode?: (mode: ThemeAppearance) => void;
  actions?: ReactNode;
  variantControls?: ReactNode;
  onInspect?: () => void;
  onInspectEnd?: () => void;
  rowKey: string;
}) {
  const gt = useGT();
  const isActive = activeModes.length > 0;
  const inspectSources = useRef({ focus: false, hover: false });
  const endInspectIfInactive = () => {
    if (!inspectSources.current.focus && !inspectSources.current.hover) onInspectEnd?.();
  };

  return (
    <article
      className="group px-1 py-1 sm:px-2"
      data-theme-library-row={rowKey}
      onBlurCapture={(event) => {
        const nextTarget = event.relatedTarget;
        if (!(nextTarget instanceof Node) || !event.currentTarget.contains(nextTarget)) {
          inspectSources.current.focus = false;
          endInspectIfInactive();
        }
      }}
      onFocusCapture={() => {
        inspectSources.current.focus = true;
        onInspect?.();
      }}
      onMouseEnter={() => {
        inspectSources.current.hover = true;
        onInspect?.();
      }}
      onMouseLeave={() => {
        inspectSources.current.hover = false;
        endInspectIfInactive();
      }}
    >
      <div
        className={cn(
          "rounded-lg px-1.5 py-2.5 transition-colors sm:px-2.5",
          isActive ? "bg-accent/25" : "group-hover:bg-muted/25",
        )}
      >
        <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-center">
          <div className="w-full min-w-0 shrink-0 sm:w-48 lg:w-52">{preview}</div>
          <div className="min-w-0 flex-1">
            <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2">
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                <h4 className="min-w-0 truncate text-sm font-medium text-foreground">{title}</h4>
                <ActiveModeStatus activeModes={activeModes} />
              </div>
              {variantControls ? <div className="col-span-2 mt-2">{variantControls}</div> : null}
              <div className="col-span-2 mt-2 flex flex-wrap items-center gap-1.5">
                <Button
                  aria-label={
                    supportedModes.length === 1
                      ? supportedModes[0] === "light"
                        ? gt`Use ${{ label: title }} for light mode only`
                        : gt`Use ${{ label: title }} for dark mode only`
                      : useAriaLabel
                  }
                  size="xs"
                  variant="outline"
                  onClick={onUse}
                >
                  <T>Use</T>
                </Button>
                {onUseMode && supportedModes.length > 1
                  ? supportedModes.map((mode) => {
                      const modeActive = activeModes.includes(mode);
                      const Icon = mode === "light" ? SunIcon : MoonIcon;
                      return (
                        <Button
                          aria-label={
                            mode === "light"
                              ? gt`Use ${{ label: title }} for light mode only`
                              : gt`Use ${{ label: title }} for dark mode only`
                          }
                          aria-pressed={modeActive}
                          key={mode}
                          size="xs"
                          variant={modeActive ? "secondary" : "ghost"}
                          onClick={() => onUseMode(mode)}
                        >
                          <Icon aria-hidden className={modeActive ? "text-primary" : undefined} />
                          {mode === "light" ? <T>Light only</T> : <T>Dark only</T>}
                        </Button>
                      );
                    })
                  : null}
              </div>
              {actions ? (
                <div className="col-start-2 row-start-1 flex shrink-0 items-center justify-end gap-0.5">
                  {actions}
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </div>
    </article>
  );
}
