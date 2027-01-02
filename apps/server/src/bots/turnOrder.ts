import type { BotTask } from "@stego-dev/contracts";

/**
 * Sorts the turns of one piece of work by when each had its say, so the last one tells how the work
 * stands. What is open comes after all that is over: a turn its bot set aside goes on after later
 * ones. A review can close a turn long after it ran, so there its start counts.
 */
export const turnOrder = ({
  status,
  startedAt,
  completedAt,
}: Pick<BotTask, "status" | "startedAt" | "completedAt">): string => {
  switch (status) {
    case "done":
      return startedAt ?? completedAt ?? "";
    case "failed":
    case "cancelled":
      return completedAt ?? "";
    default:
      return "open";
  }
};
