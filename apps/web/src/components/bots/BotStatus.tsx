import { useGT } from "gt-react";

import { cn } from "~/lib/utils";
import { DotMatrix } from "../DotMatrix";
import type { DotMatrixMark } from "../dotMatrix.logic";

type BotStatus = "approval" | "answer" | "stuck" | "working" | "failed";

const marks: Record<BotStatus, DotMatrixMark> = {
  approval: "approve",
  answer: "answer",
  stuck: "problem",
  working: "working",
  failed: "failed",
};

/** What a bot does or waits for: amber wants a decision, blue an answer. */
export function BotStatusMark({
  status,
  className,
}: {
  readonly status: BotStatus;
  readonly className?: string;
}) {
  return <DotMatrix mark={marks[status]} className={className} />;
}

/** Says who leads the team, unless the bot's own name already does. */
export function BotMasterTag({
  name,
  className,
}: {
  readonly name: string;
  readonly className?: string;
}) {
  const gt = useGT();
  const label = gt({ context: "bot sidebar master badge" })`Master`;
  const said = name.toLowerCase();
  if (said.includes(label.toLowerCase()) || said.includes("master")) return null;
  return (
    <span
      className={cn(
        "shrink-0 rounded-sm bg-foreground/7 px-1 text-3xs leading-4 font-medium text-muted-foreground",
        className,
      )}
    >
      {label}
    </span>
  );
}
