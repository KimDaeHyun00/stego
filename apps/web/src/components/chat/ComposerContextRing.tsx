import type { ContextWindowSnapshot } from "@stego-dev/client-runtime/state/context-window";
import type { ParsedAutoCompactWindow } from "@stego-dev/contracts";
import { T, useGT, useLocale, useMessages } from "gt-react";
import { Minimize2Icon, RotateCcwIcon } from "lucide-react";
import { useState } from "react";

import { useFormattingLocale } from "../../i18n/I18nProvider";
import { formatContextWindowTokens } from "../../lib/contextWindow";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { formatContextWindowCompactionMessage } from "./compaction.logic";

const RING_SIZE = 16;
const RING_STROKE = 2;
const RING_RADIUS = (RING_SIZE - RING_STROKE) / 2;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

export interface ComposerContextRingProps {
  readonly usage: ContextWindowSnapshot | null;
  readonly effectiveAutoCompactLimit?: ParsedAutoCompactWindow;
  readonly canCompact?: boolean;
  readonly compacting?: boolean;
  readonly onCompact?: (() => void) | undefined;
  readonly canResetContext?: boolean;
  readonly resettingContext?: boolean;
  readonly onResetContext?: (() => void) | undefined;
  readonly size?: "sm" | "xs";
}

/**
 * Compact radial context-window indicator for code and bot composers (following Orca's MIT ring
 * pattern). Click opens usage details, the auto-compact threshold, and manual compact/reset actions.
 */
export function ComposerContextRing({
  usage,
  effectiveAutoCompactLimit = null,
  canCompact = false,
  compacting = false,
  onCompact,
  canResetContext = false,
  resettingContext = false,
  onResetContext,
  size = "sm",
}: ComposerContextRingProps) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const formattingLocale = useFormattingLocale();
  const [open, setOpen] = useState(false);

  if (usage === null) return null;

  const maxTokens = usage.maxTokens != null && usage.maxTokens > 0 ? usage.maxTokens : null;
  const configuredThreshold =
    effectiveAutoCompactLimit === "off"
      ? null
      : typeof effectiveAutoCompactLimit === "number"
        ? effectiveAutoCompactLimit
        : (usage.autoCompactThreshold ?? null);
  const referenceWindow =
    maxTokens !== null && configuredThreshold !== null
      ? Math.min(maxTokens, configuredThreshold)
      : (maxTokens ?? configuredThreshold);
  const usedPercent =
    referenceWindow !== null && referenceWindow > 0
      ? Math.round(Math.max(0, Math.min(100, (usage.usedTokens / referenceWindow) * 100)))
      : usage.usedPercentage !== null
        ? Math.round(Math.max(0, Math.min(100, usage.usedPercentage)))
        : null;
  const barMax = maxTokens ?? configuredThreshold;
  const barPercent =
    barMax !== null && barMax > 0
      ? Math.max(0, Math.min(100, (usage.usedTokens / barMax) * 100))
      : 0;
  const tickPercent =
    maxTokens !== null &&
    configuredThreshold !== null &&
    configuredThreshold > 0 &&
    configuredThreshold < maxTokens
      ? (configuredThreshold / maxTokens) * 100
      : null;

  const ringFill = usedPercent ?? 25;
  const toneClass =
    usedPercent === null
      ? "text-muted-foreground"
      : usedPercent >= 90
        ? "text-destructive"
        : usedPercent >= 80
          ? "text-warning-foreground"
          : "text-muted-foreground";
  const barFillClass =
    usedPercent !== null && usedPercent >= 90
      ? "bg-destructive"
      : usedPercent !== null && usedPercent >= 80
        ? "bg-warning-foreground"
        : "bg-foreground/70";

  const usedLabel = formatContextWindowTokens(usage.usedTokens, formattingLocale);
  const maxLabel =
    maxTokens !== null ? formatContextWindowTokens(maxTokens, formattingLocale) : null;
  const ariaLabel =
    usedPercent !== null
      ? maxLabel !== null
        ? gt`Context: ${{ used: usedLabel }} of ${{ max: maxLabel }} (${{ percent: usedPercent }}% used)`
        : gt`Context: ${{ percent: usedPercent }}% used`
      : gt`Context: ${{ used: usedLabel }} tokens used`;

  const showCompactAction = onCompact !== undefined && (canCompact || compacting);
  const showResetAction = onResetContext !== undefined && (canResetContext || resettingContext);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            aria-label={ariaLabel}
            data-composer-context-ring="true"
            data-context-used-percent={usedPercent ?? undefined}
            className={cn(
              "flex shrink-0 cursor-pointer items-center justify-center rounded-md outline-none transition-colors hover:bg-foreground/[0.09] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-popup-open:bg-foreground/[0.09] data-popup-open:text-foreground",
              size === "xs" ? "size-6" : "size-7",
              toneClass,
              compacting && "animate-pulse",
            )}
          />
        }
      >
        <svg
          width={RING_SIZE}
          height={RING_SIZE}
          viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`}
          aria-hidden="true"
          className="-rotate-90"
        >
          <circle
            cx={RING_SIZE / 2}
            cy={RING_SIZE / 2}
            r={RING_RADIUS}
            fill="none"
            stroke="currentColor"
            strokeWidth={RING_STROKE}
            className="opacity-25"
          />
          <circle
            cx={RING_SIZE / 2}
            cy={RING_SIZE / 2}
            r={RING_RADIUS}
            fill="none"
            stroke="currentColor"
            strokeWidth={RING_STROKE}
            strokeLinecap="round"
            strokeDasharray={RING_CIRCUMFERENCE}
            strokeDashoffset={RING_CIRCUMFERENCE * (1 - ringFill / 100)}
          />
        </svg>
      </PopoverTrigger>
      <PopoverPopup side="top" align="end" sideOffset={8} width="sm" padding="compact">
        <div className="flex flex-col gap-2.5 text-xs">
          <div className="flex items-baseline justify-between gap-3">
            <span className="font-medium text-foreground">
              <T>Context window</T>
            </span>
            <span className="tabular-nums text-muted-foreground">
              {maxLabel !== null ? `${usedLabel} / ${maxLabel}` : usedLabel}
              {usedPercent !== null ? ` · ${usedPercent}%` : ""}
            </span>
          </div>

          {barMax !== null ? (
            <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-foreground/12">
              <div
                className={cn("h-full rounded-full transition-[width] duration-200", barFillClass)}
                style={{ width: `${barPercent}%` }}
              />
              {tickPercent !== null ? (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-foreground/60"
                  style={{ left: `${tickPercent}%` }}
                />
              ) : null}
            </div>
          ) : null}

          <div className="flex flex-col gap-1 text-muted-foreground">
            {maxTokens !== null ? (
              <span className="tabular-nums">
                {gt`${{ used: usage.usedTokens.toLocaleString(locale) }} of ${{ max: maxTokens.toLocaleString(locale) }} tokens`}
              </span>
            ) : (
              <span className="tabular-nums">
                {gt`${{ used: usage.usedTokens.toLocaleString(locale) }} tokens used`}
              </span>
            )}
            <span>
              {effectiveAutoCompactLimit === "off"
                ? gt`Stego auto-compaction is off for this thread.`
                : formatContextWindowCompactionMessage(configuredThreshold, m, locale)}
            </span>
          </div>

          {showCompactAction || showResetAction ? (
            <div className="flex flex-wrap items-center gap-1.5 border-t border-border/70 pt-2">
              {showCompactAction ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={!canCompact || compacting}
                  onClick={() => {
                    setOpen(false);
                    onCompact();
                  }}
                >
                  <Minimize2Icon aria-hidden="true" className="size-3.5" />
                  {compacting ? <T>Compacting…</T> : <T>Compact now</T>}
                </Button>
              ) : null}
              {showResetAction ? (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={!canResetContext || resettingContext}
                  onClick={() => {
                    setOpen(false);
                    onResetContext();
                  }}
                >
                  <RotateCcwIcon aria-hidden="true" className="size-3.5" />
                  {resettingContext ? <T>Starting fresh…</T> : <T>Fresh thread</T>}
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
