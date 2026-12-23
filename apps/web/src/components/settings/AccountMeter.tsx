import type { CSSProperties } from "react";

import { cn } from "../../lib/utils";

export type AccountMeterTone = "plenty" | "low" | "out";

const barClassName: Record<AccountMeterTone, string> = {
  plenty: "bg-success",
  low: "bg-warning",
  out: "bg-destructive",
};

const trackClassName: Record<AccountMeterTone, string> = {
  plenty: "bg-foreground/10",
  low: "bg-foreground/10",
  out: "bg-destructive/25",
};

/** The same steps as the rings in the usage rail, so one account reads the same everywhere. */
export function remainingTone(remainingPercent: number): AccountMeterTone {
  if (remainingPercent <= 15) return "out";
  return remainingPercent <= 40 ? "low" : "plenty";
}

/** A bar that slides to its new length. `mark` is the point where something happens. */
export function AccountMeter({
  percent,
  tone,
  mark,
  checking = false,
  className,
}: {
  readonly percent: number;
  readonly tone: AccountMeterTone;
  readonly mark?: number;
  readonly checking?: boolean;
  readonly className?: string;
}) {
  return (
    <span aria-hidden className={cn("relative block h-1.5", className)}>
      <span
        className={cn(
          "absolute inset-0 overflow-hidden rounded-full transition-[background-color] duration-300",
          trackClassName[tone],
          checking && "motion-safe:animate-skeleton",
        )}
      >
        <span
          data-meter-tone={tone}
          className={cn(
            "absolute inset-0 translate-x-(--meter-rest) rounded-full transition-[translate,background-color] delay-150 duration-900 ease-drawer starting:-translate-x-full motion-reduce:transition-none",
            barClassName[tone],
          )}
          style={
            { "--meter-rest": `${Math.max(0, Math.min(100, percent)) - 100}%` } as CSSProperties
          }
        />
      </span>
      {mark === undefined ? null : (
        <span
          className="absolute -inset-y-0.5 w-0.5 -translate-x-1/2 rounded-full bg-foreground/60 ring-2 ring-card transition-[left] duration-350 ease-drawer motion-reduce:transition-none"
          style={{ left: `${mark}%` }}
        />
      )}
    </span>
  );
}
