import type { BotActivity } from "~/state/bots";

type BotRowStatusKind = "approval" | "answer" | "stuck" | "working" | "paused" | "idle";

/** The bot does not go on before its owner did something. */
export const waitsForOwner = (status: BotRowStatusKind) =>
  status === "approval" || status === "answer" || status === "stuck";

const PREVIEW_SOURCE_LENGTH = 400;

/**
 * One line of a message for a list row: its words, without the Markdown around them. Code and tables
 * only show when the message is nothing else.
 */
export function compactBotPreviewText(text: string | null | undefined): string | null {
  const source = (text ?? "").slice(0, PREVIEW_SOURCE_LENGTH);
  const prose = source.replace(/```[\s\S]*?(?:```|$)/g, " ").replace(/^[ \t]*\|.*$/gm, " ");
  const compacted = (prose.trim() === "" ? source.replace(/```[^\n]*\n?/g, " ") : prose)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/([^\s.:;!?])\s*\n\s*(?=(?:[-*+]|\d+\.)\s)/g, "$1 · ")
    .replace(/(^|· )\s{0,3}(?:#{1,6}|>|[-*+]|\d+\.)\s+/gm, "$1")
    .replace(/\*\*|__|~~|`/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return compacted === "" ? null : compacted;
}

export function classifyBotStatus(activity: BotActivity | undefined): BotRowStatusKind {
  const swarm = activity?.swarm?.phase;
  const needsApproval =
    activity?.pending?.status === "awaiting_approval" ||
    activity?.pendingPermission === true ||
    activity?.needsApproval === true ||
    swarm === "approval";
  if (needsApproval) return "approval";
  const answerNeeded =
    (activity?.pending ?? null) !== null ||
    (activity?.standaloneWait ?? null) !== null ||
    swarm === "asking";
  if (answerNeeded) return "answer";
  if (swarm === "stalled") return "stuck";
  if (activity?.working !== true) return "idle";
  // Something holds its work up, and it goes on by itself. A swarm it leads works meanwhile.
  return swarm === undefined && (activity.current?.failureDetail ?? null) !== null
    ? "paused"
    : "working";
}
