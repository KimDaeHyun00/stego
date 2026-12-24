import type { LiveSwarmTask, LiveSwarmTaskState } from "@stego-dev/contracts";
import { part, plural, T, useGT } from "gt-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { DotMatrix } from "../DotMatrix";
import { InlineButton } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { taskMarks, taskTally, type TaskTally, type WorkGroup } from "./liveSwarm.logic";
import { PersonFace } from "./LiveSwarmPeople";
import type { LiveSwarmWords } from "./useLiveSwarmWords";
import type { SwarmPeople } from "./useSwarmPeople";

/** In the order they stand in the bar: what is done first, what nobody has begun last. */
const PARTS = ["done", "review", "doing", "blocked", "todo"] as const;

const partClassNames: Record<(typeof PARTS)[number], string> = {
  done: "bg-success",
  review: "bg-bot/55",
  doing: "bg-bot",
  blocked: "bg-warning",
  todo: "bg-foreground/12",
};

/** All of the work as one bar, cut by how far each task is. */
export function TaskBar({
  tally,
  className,
}: {
  readonly tally: TaskTally;
  readonly className?: string;
}) {
  return (
    <span aria-hidden className={cn("flex h-1.5 w-full gap-0.5", className)}>
      {tally.total === 0 ? (
        <span className="flex-1 rounded-full bg-foreground/8" />
      ) : (
        PARTS.map((state) => (
          <span
            key={state}
            className={cn(
              "min-w-0 rounded-full transition-[flex-grow] duration-700 ease-drawer motion-reduce:transition-none",
              partClassNames[state],
              tally[state] === 0 && "-me-0.5",
            )}
            style={{ flexGrow: tally[state], flexBasis: 0 }}
          />
        ))
      )}
    </span>
  );
}

/** What the colors of the bar mean, with how many tasks each stands for. */
export function TaskLegend({
  tally,
  words,
}: {
  readonly tally: TaskTally;
  readonly words: LiveSwarmWords;
}) {
  return (
    <ul className="flex min-w-0 flex-wrap gap-x-4 gap-y-1 text-xs leading-5 text-muted-foreground">
      {PARTS.filter((state) => tally[state] > 0).map((state) => (
        <li key={state} className="flex list-none items-center gap-1.5">
          <span aria-hidden className={cn("size-2 rounded-full", partClassNames[state])} />
          {words.task(state)}
          <span className="font-medium text-foreground tabular-nums">{tally[state]}</span>
        </li>
      ))}
    </ul>
  );
}

const quietStates: ReadonlySet<LiveSwarmTaskState> = new Set(["done", "dropped"]);

function TaskRow({
  task,
  moving,
  people,
  words,
  titleOf,
  onOpenPerson,
}: {
  readonly task: LiveSwarmTask;
  readonly moving: boolean;
  readonly people: SwarmPeople;
  readonly words: LiveSwarmWords;
  readonly titleOf: (id: string) => string | null;
  readonly onOpenPerson: (handle: string) => void;
}) {
  const gt = useGT();
  const { note, owner, state, waitingOn } = task;
  const waits =
    quietStates.has(state) || waitingOn.length === 0
      ? null
      : gt`Waits for ${{
          names: waitingOn.map((id) => people.known(id) ?? titleOf(id) ?? id).join(", "),
        }}`;
  const line = state === "blocked" ? (note ?? waits) : (waits ?? note);
  return (
    <li className="flex min-w-0 list-none items-start gap-2.5 py-1.5">
      <DotMatrix mark={taskMarks[state]} still={!moving} className="mt-0.5" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span
          className={cn(
            "text-sm leading-5 wrap-anywhere transition-colors duration-300 motion-reduce:transition-none",
            state === "dropped" && "line-through",
            quietStates.has(state) ? "text-muted-foreground" : "text-foreground",
          )}
        >
          {task.title}
          <span className="sr-only">{`, ${words.task(state)}`}</span>
        </span>
        {line === null || line === "" ? null : (
          <span
            className={cn(
              "line-clamp-2 text-xs leading-4.5 wrap-anywhere",
              state === "blocked" ? "text-warning-foreground" : "text-muted-foreground",
            )}
          >
            {line}
          </span>
        )}
      </span>
      {owner === null ? null : (
        <SharedTooltipTrigger
          render={
            <button
              type="button"
              aria-label={gt`Open ${{ name: people.nameOf(owner) }}`}
              onClick={() => onOpenPerson(owner)}
              className="flex shrink-0 cursor-pointer rounded-full outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            />
          }
          label={people.nameOf(owner)}
        >
          <PersonFace handle={owner} people={people} className="size-5" />
        </SharedTooltipTrigger>
      )}
    </li>
  );
}

const ROWS_AT_FIRST = 6;

/** One part of the work, with everything in it that is not over on top. */
export function WorkGroupCard({
  work,
  moving,
  people,
  words,
  titleOf,
  onOpenPerson,
}: {
  readonly work: WorkGroup;
  /** False while the swarm rests: then nothing in here is being done. */
  readonly moving: boolean;
  readonly people: SwarmPeople;
  readonly words: LiveSwarmWords;
  readonly titleOf: (id: string) => string | null;
  readonly onOpenPerson: (handle: string) => void;
}) {
  const gt = useGT();
  const [all, setAll] = useState(false);
  const { group, tasks } = work;
  const tally = taskTally(tasks);
  const open = tasks.filter((task) => !quietStates.has(task.state)).length;
  const shown = all ? tasks.length : Math.max(ROWS_AT_FIRST, Math.min(open, ROWS_AT_FIRST * 2));
  const hidden = tasks.length - shown;
  return (
    <section className="flex min-w-0 flex-col glass-panel rounded-xl px-3.5 pt-3 pb-1.5">
      <header className="flex min-w-0 items-baseline gap-2">
        <h4 className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
          {group === null ? (
            <T context="tasks of a swarm that belong to no group">Everything else</T>
          ) : (
            group.name
          )}
        </h4>
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
          {tally.total === 0 ? null : `${tally.done}/${tally.total}`}
        </span>
      </header>
      {group === null || group.about === "" ? null : (
        <p className="mt-0.5 line-clamp-2 text-xs leading-4.5 text-pretty text-muted-foreground">
          {group.about}
        </p>
      )}
      <TaskBar tally={tally} className="mt-2.5 mb-1 h-1" />
      {tasks.length === 0 ? (
        <p className="py-2 text-xs leading-5 text-muted-foreground">
          <T>No tasks yet</T>
        </p>
      ) : (
        <ul className="flex min-w-0 flex-col divide-y divide-border/50">
          {tasks.slice(0, shown).map((task) => (
            <TaskRow
              key={task.id}
              task={task}
              moving={moving}
              people={people}
              words={words}
              titleOf={titleOf}
              onOpenPerson={onOpenPerson}
            />
          ))}
        </ul>
      )}
      {hidden <= 0 && !all ? null : tasks.length <= ROWS_AT_FIRST ? null : (
        <span className="py-1.5 text-xs">
          <InlineButton tone="muted" aria-expanded={all} onClick={() => setAll(!all)}>
            {all
              ? gt`Show less`
              : gt`${plural(
                  { count: hidden },
                  {
                    one: part`Show ${{ count: hidden }} more task`,
                    other: part`Show ${{ count: hidden }} more tasks`,
                  },
                )}`}
          </InlineButton>
        </span>
      )}
    </section>
  );
}
