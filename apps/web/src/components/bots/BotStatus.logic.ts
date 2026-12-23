import type { BotActivity } from "~/state/bots";

type BotRowStatusKind = "approval" | "answer" | "working" | "idle";

const PREVIEW_SOURCE_LENGTH = 400;

/**
 * One line of a message for a list row: its words, without the Markdown around them. Code only
 * shows when the message is nothing but code.
 */
export function compactBotPreviewText(text: string | null | undefined): string | null {
  const source = (text ?? "").slice(0, PREVIEW_SOURCE_LENGTH);
  const prose = source.replace(/```[\s\S]*?(?:```|$)/g, " ");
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
  const needsApproval =
    activity?.pending?.status === "awaiting_approval" ||
    activity?.pendingPermission === true ||
    activity?.needsApproval === true;
  if (needsApproval) return "approval";
  const answerNeeded =
    (activity?.pending ?? null) !== null || (activity?.standaloneWait ?? null) !== null;
  if (answerNeeded) return "answer";
  if (activity?.working === true) return "working";
  return "idle";
}
