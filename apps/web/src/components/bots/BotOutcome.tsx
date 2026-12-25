import type { BotTask } from "@stego-dev/contracts";
import { useGT } from "gt-react";

import { cn } from "~/lib/utils";
import { DotMatrix } from "../DotMatrix";
import type { DotMatrixMark } from "../dotMatrix.logic";
import { wasTakenBack } from "./BotConversation.logic";

type BotOutcomeTone = "success" | "neutral" | "unverified" | "question" | "error" | "skipped";

type BotOutcome = {
  readonly label: string;
  readonly tone: BotOutcomeTone;
};

/** How finished work ended, in the words every bot screen uses. Null while it is not finished. */
export function useBotOutcome(task: BotTask, waitingOnOwner: boolean): BotOutcome | null {
  const gt = useGT();
  if (task.status === "cancelled") {
    return {
      label: wasTakenBack(task)
        ? gt({ context: "bot task status" })`Cancelled`
        : gt({ context: "the owner stopped the bot while it was working" })`Stopped`,
      tone: "skipped",
    };
  }
  if (task.status === "failed") {
    return { label: gt({ context: "bot task status" })`Failed`, tone: "error" };
  }
  if (task.status !== "done") return null;
  switch (task.outcome) {
    case "verified":
      return { label: gt({ context: "bot task outcome" })`Verified`, tone: "success" };
    case "needs_input":
      return waitingOnOwner
        ? { label: gt`Answer needed`, tone: "question" }
        : { label: gt({ context: "bot question that has a reply" })`Answered`, tone: "neutral" };
    case "failed":
      return { label: gt({ context: "bot task outcome" })`Failed`, tone: "error" };
    case "cancelled":
      return { label: gt({ context: "bot task outcome" })`Cancelled`, tone: "skipped" };
    case "completed_unverified":
    case "malformed_completion":
      return { label: gt({ context: "bot task outcome" })`Done, not checked`, tone: "unverified" };
    case null:
      return { label: gt({ context: "bot task status" })`Done`, tone: "neutral" };
  }
}

const marks: Record<BotOutcomeTone, DotMatrixMark> = {
  success: "done",
  neutral: "done",
  unverified: "done",
  question: "answer",
  error: "failed",
  skipped: "stopped",
};

/** How finished work ended. Only a checked result is green: finishing alone proves nothing. */
export function BotOutcomeMark({
  tone,
  className,
}: {
  readonly tone: BotOutcomeTone;
  readonly className?: string;
}) {
  return (
    <DotMatrix
      mark={marks[tone]}
      className={cn(
        (tone === "neutral" || tone === "unverified") && "text-muted-foreground",
        className,
      )}
    />
  );
}
