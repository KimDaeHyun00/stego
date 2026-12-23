import type { EnvironmentConnectionPhase } from "@stego-dev/client-runtime/connection";

import { cn } from "~/lib/utils";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { DotMatrix } from "./DotMatrix";

export function connectionPhaseDotClassName(phase: EnvironmentConnectionPhase): string {
  switch (phase) {
    case "connected":
      return "bg-success";
    case "connecting":
    case "reconnecting":
      return "bg-warning";
    case "error":
      return "bg-destructive";
    default:
      return "bg-muted-foreground/40";
  }
}

export function isConnectionUnderWay(phase: EnvironmentConnectionPhase): boolean {
  return phase === "connecting" || phase === "reconnecting";
}

type ConnectionStatusDotProps = {
  tooltipText?: string | null;
  dotClassName: string;
  /** On its way from one state to the next: a moving mark stands in for the dot. */
  underWay?: boolean;
};

export function ConnectionStatusDot({
  tooltipText,
  dotClassName,
  underWay = false,
}: ConnectionStatusDotProps) {
  const mark = underWay ? (
    <DotMatrix mark="connecting" />
  ) : (
    <span className={cn("size-2 rounded-full", dotClassName)} />
  );

  if (!tooltipText) {
    return <span className="flex size-4 shrink-0 items-center justify-center">{mark}</span>;
  }

  const dot = (
    <button
      type="button"
      aria-label={tooltipText}
      className="flex size-4 shrink-0 cursor-help items-center justify-center rounded-sm outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      {mark}
    </button>
  );

  return <SharedTooltipTrigger render={dot} label={tooltipText} className="whitespace-pre-wrap" />;
}
