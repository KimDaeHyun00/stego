import type { Bot } from "@stego-dev/contracts";

type Placed = Pick<Bot, "role" | "projectId">;

/**
 * Whether a bot may hand work to another. The bots of a project work with each other, the chief
 * reaches every bot, and only a captain reaches back up to the chief: two projects meet nowhere
 * but there.
 */
export const botReaches = (from: Placed, to: Placed): boolean =>
  from.role === "chief" ||
  (to.role === "chief" ? from.role === "master" : from.projectId === to.projectId);

/** Whether a bot answers for the work of another: the chief for everyone's, a captain for its team's. */
export const botLeads = (from: Placed, to: Placed): boolean =>
  to.role !== "chief" &&
  (from.role === "chief" || (from.role === "master" && from.projectId === to.projectId));
