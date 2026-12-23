import { msg } from "gt-react";

import { formatWorkspaceRelativePath } from "~/filePathDisplay";
import type { MessageResolver } from "~/i18n/messages";
import {
  deriveTimelineEntriesFromVisibleTurnItems,
  workEntryDisplayIndicatesToolFailure,
  type TimelineEntriesInput,
  type WorkLogEntry,
} from "~/session-logic";
import { liveWorkEntryLabel, workEntryIsVisibleInGroup } from "../chat/MessagesTimeline.logic";
import type { WorkEntryIconName } from "../chat/TimelineToolActivityIcon";
import { workEntryIconName } from "../chat/TimelineWorkEntryRow.logic";
import { liveReplyText } from "./BotConversation.logic";
import { compactBotPreviewText } from "./BotStatus.logic";

/** What one step reads as. An edit's own label is only a path, so it gets its verb here. */
export function botStepLabel(
  entry: WorkLogEntry,
  workspaceRoot: string | undefined,
  running: boolean,
  resolve: MessageResolver,
): string {
  const edited = entry.itemType === "file_change" ? entry.changedFiles?.[0] : undefined;
  if (edited === undefined) return liveWorkEntryLabel(entry, workspaceRoot, running, resolve);
  const file = formatWorkspaceRelativePath(edited, workspaceRoot);
  return resolve(running ? msg`Editing ${{ file }}` : msg`Edited ${{ file }}`);
}

export type BotWorkStep =
  | { readonly kind: "said"; readonly key: string; readonly at: string; readonly text: string }
  | {
      readonly kind: "step";
      readonly key: string;
      readonly at: string;
      readonly label: string;
      readonly icon: WorkEntryIconName;
      readonly state: "running" | "done" | "failed";
      /** A failed command's label already says that it failed. */
      readonly labelTellsFailure: boolean;
      /** How many times in a row the bot did the same thing. */
      readonly count: number;
    };

/**
 * What the bot did, one line each, oldest first. Its private reasoning is left out: it is not an
 * update for the owner, and the live row at the end already says that it is thinking.
 */
export function botWorkSteps({
  rows,
  live,
  workspaceRoot,
  resolve,
}: {
  readonly rows: TimelineEntriesInput["visibleTurnItems"];
  readonly live: boolean;
  readonly workspaceRoot: string | undefined;
  readonly resolve: MessageResolver;
}): ReadonlyArray<BotWorkStep> {
  const entries = deriveTimelineEntriesFromVisibleTurnItems({
    visibleTurnItems: rows,
    optimisticMessages: [],
    resolve,
  });
  const steps: Array<BotWorkStep> = [];
  for (const entry of entries) {
    if (entry.kind === "message") {
      const text =
        entry.message.role === "assistant"
          ? compactBotPreviewText(liveReplyText(entry.message.text))
          : null;
      if (text !== null) steps.push({ kind: "said", key: entry.id, at: entry.createdAt, text });
      continue;
    }
    if (entry.kind !== "work" || entry.entry.itemType === "reasoning") continue;
    if (!workEntryIsVisibleInGroup(entry.entry, true)) continue;
    const running = live && entry.entry.toolLifecycleStatus === "inProgress";
    const step = {
      kind: "step" as const,
      key: entry.id,
      at: entry.createdAt,
      label: botStepLabel(entry.entry, workspaceRoot, running, resolve),
      icon: workEntryIconName(entry.entry),
      state: running
        ? ("running" as const)
        : workEntryDisplayIndicatesToolFailure(entry.entry)
          ? ("failed" as const)
          : ("done" as const),
      labelTellsFailure: entry.entry.command !== undefined,
      count: 1,
    };
    const previous = steps.at(-1);
    if (
      previous?.kind === "step" &&
      previous.label === step.label &&
      previous.state === "done" &&
      step.state === "done"
    ) {
      steps[steps.length - 1] = { ...previous, count: previous.count + 1 };
      continue;
    }
    steps.push(step);
  }
  return steps;
}
