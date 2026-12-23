import type { BotTask } from "@stego-dev/contracts";
import { formatDuration } from "@stego-dev/shared/orchestrationTimingCopy";
import { useGT, useMessages } from "gt-react";

import { useClientSettings } from "~/hooks/useSettings";
import { pendingBotRequests } from "~/state/bots";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import { taskDurationMs, taskTitle } from "./BotConversation.logic";
import { BotOutcomeMark, useBotOutcome } from "./BotOutcome";

function HistoryRow({
  task,
  title,
  waitingOnOwner,
  onOpen,
}: {
  readonly task: BotTask;
  readonly title: string;
  readonly waitingOnOwner: boolean;
  readonly onOpen: (task: BotTask) => void;
}) {
  const messages = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const outcome = useBotOutcome(task, waitingOnOwner);
  const durationMs = taskDurationMs(task);
  return (
    <li>
      <button
        type="button"
        onClick={() => onOpen(task)}
        className="flex w-full min-w-0 cursor-pointer items-start gap-2.5 rounded-lg px-2 py-2 text-left outline-hidden transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none"
      >
        <BotOutcomeMark tone={outcome?.tone ?? "neutral"} className="mt-0.5" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm text-foreground">{title}</span>
          <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
            {outcome === null ? null : <span className="truncate">{outcome.label}</span>}
            {durationMs === null ? null : (
              <>
                <span aria-hidden>·</span>
                <span className="shrink-0">{formatDuration(durationMs, messages)}</span>
              </>
            )}
            <span className="ms-auto shrink-0">
              {formatDayAwareTimestamp(
                task.completedAt ?? task.createdAt,
                timestampFormat,
                undefined,
                undefined,
                messages,
              )}
            </span>
          </span>
        </span>
      </button>
    </li>
  );
}

/** Finished work, newest first. A row jumps to where it sits in the conversation. */
export function BotHistoryList({
  tasks,
  allTasks,
  onOpen,
}: {
  readonly tasks: ReadonlyArray<BotTask>;
  readonly allTasks: ReadonlyArray<BotTask>;
  readonly onOpen: (task: BotTask) => void;
}) {
  const gt = useGT();
  const waiting = new Set(pendingBotRequests(allTasks).map((task) => task.id));
  return (
    <div className="flex max-h-[min(26rem,var(--available-height))] flex-col">
      <h2 className="flex items-baseline gap-2 px-3.5 pt-3 pb-1.5 text-xs font-medium text-muted-foreground">
        {gt`Finished work`}
        <span className="tabular-nums">{tasks.length}</span>
      </h2>
      <ul className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-1.5 pb-1.5">
        {tasks.map((task) => (
          <HistoryRow
            key={task.id}
            task={task}
            title={taskTitle(task, allTasks)}
            waitingOnOwner={waiting.has(task.id)}
            onOpen={onOpen}
          />
        ))}
      </ul>
    </div>
  );
}
