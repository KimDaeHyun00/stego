import type { BotRole } from "@stego-dev/contracts";
import { useGT } from "gt-react";

import { cn } from "~/lib/utils";
import { DotMatrix } from "../DotMatrix";
import type { DotMatrixMark } from "../dotMatrix.logic";

type BotStatus = "approval" | "answer" | "stuck" | "working" | "paused" | "failed";

const marks: Record<BotStatus, DotMatrixMark> = {
  approval: "approve",
  answer: "answer",
  stuck: "problem",
  working: "working",
  paused: "paused",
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

/** The same in words. */
export function useBotStatusWord(): (status: BotStatus | "idle") => string {
  const gt = useGT();
  return (status) =>
    status === "approval"
      ? gt({ context: "bot sidebar row status" })`Needs approval`
      : status === "answer"
        ? gt({ context: "bot sidebar row status" })`Answer needed`
        : status === "stuck"
          ? gt({ context: "state of a swarm that cannot go on alone" })`Stuck`
          : status === "working"
            ? gt({ context: "bot sidebar row status" })`Working`
            : status === "paused"
              ? gt({ context: "status of a bot that goes on by itself later" })`Waiting`
              : status === "failed"
                ? gt({ context: "bot sidebar row status" })`Failed`
                : gt({ context: "bot sidebar row status" })`Idle`;
}

/** What a bot is called for whom it leads. Null for one that leads nobody. */
export function useBotRoleName(): (role: BotRole) => string | null {
  const gt = useGT();
  return (role) =>
    role === "chief"
      ? gt({ context: "bot sidebar master badge" })`Master`
      : role === "master"
        ? gt({ context: "the bot that leads the other bots of its project" })`Captain`
        : null;
}

/** Says whom the bot leads, unless its own name already does. */
export function BotRoleTag({
  role,
  name,
  className,
}: {
  readonly role: BotRole;
  readonly name: string;
  readonly className?: string;
}) {
  const label = useBotRoleName()(role);
  const said = name.toLowerCase();
  if (
    label === null ||
    said.includes(label.toLowerCase()) ||
    said.includes(role === "chief" ? "master" : "captain")
  )
    return null;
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
