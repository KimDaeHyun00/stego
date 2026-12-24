import type { BotId, BotTask, EnvironmentId } from "@stego-dev/contracts";
import * as Schema from "effect/Schema";
import { useEffect } from "react";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { isAssigned } from "./bots";

const SeenReplies = Schema.Struct({
  /** Replies from before this device first kept track are history, not news. */
  since: Schema.String,
  bots: Schema.Record(Schema.String, Schema.String),
});
type SeenReplies = typeof SeenReplies.Type;

const NOTHING_SEEN: SeenReplies = { since: new Date().toISOString(), bots: {} };

const seenRepliesKey = (environmentId: string) => `t3code:bots:seen-replies:${environmentId}`;

/** Which replies this device has shown, kept per bot as the time of the newest one on screen. */
export function useSeenBotReplies(environmentId: EnvironmentId | null) {
  return useLocalStorage(seenRepliesKey(environmentId ?? ""), NOTHING_SEEN, SeenReplies);
}

/** When the bot last answered, by the server's clock. Empty when it never has. */
export function newestReplyAt(tasks: ReadonlyArray<BotTask>): string {
  return tasks.reduce(
    (latest, task) =>
      task.completedAt !== null && task.completedAt > latest ? task.completedAt : latest,
    "",
  );
}

export function countRepliesSince(tasks: ReadonlyArray<BotTask>, at: string): number {
  return tasks.filter(
    (task) =>
      task.kind !== "review" &&
      (task.status === "done" || task.status === "failed") &&
      task.completedAt !== null &&
      task.completedAt > at,
  ).length;
}

export function countUnreadReplies(
  tasks: ReadonlyArray<BotTask>,
  seen: SeenReplies,
  botId: BotId,
): number {
  return countRepliesSince(
    tasks.filter((task) => !isAssigned(task)),
    seen.bots[botId] ?? seen.since,
  );
}

/** Marks a bot's replies read while its conversation is on screen in a visible window. */
export function useMarkBotRepliesSeen(
  environmentId: EnvironmentId,
  botId: BotId,
  tasks: ReadonlyArray<BotTask>,
  onScreen: boolean,
): void {
  const [seen, setSeen] = useSeenBotReplies(environmentId);
  const newest = newestReplyAt(tasks);
  const unseen = onScreen && newest !== "" && newest !== seen.bots[botId];
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- records on this device that the replies were shown, once the window is actually visible
  useEffect(() => {
    if (!unseen) return;
    const mark = () => {
      if (document.visibilityState !== "visible") return;
      setSeen((current) => ({ ...current, bots: { ...current.bots, [botId]: newest } }));
    };
    mark();
    document.addEventListener("visibilitychange", mark);
    return () => document.removeEventListener("visibilitychange", mark);
  }, [unseen, newest, botId, setSeen]);
}
