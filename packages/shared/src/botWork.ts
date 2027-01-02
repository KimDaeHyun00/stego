// What the turns of bots have to do with each other. The server stops work by it and the client says so.
import type { Bot, BotTask, BotTaskId } from "@stego-dev/contracts";

type Turns = ReadonlyArray<BotTask>;

/** What tells how the turns of bots hang together. */
export type TurnLinks = Pick<BotTask, "id" | "botId"> & {
  readonly [
    Key in "continuesTaskId" | "delegatedByTaskId" | "reportForTaskId" | "reviewForTaskId"
  ]?: BotTaskId | null;
};

export const isOver = ({ status }: Pick<BotTask, "status">): boolean =>
  status === "done" || status === "failed" || status === "cancelled";

/** Leads from a turn back to the one it came from. */
const origins = <Turn extends TurnLinks>(tasks: ReadonlyArray<Turn>) => {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const find = (id: BotTaskId | null | undefined) => (id == null ? undefined : byId.get(id));
  const handedOnIn = (part: Turn) => find((find(part.continuesTaskId) ?? part).delegatedByTaskId);
  return (task: Turn): Turn | undefined => {
    // A report goes back to the turn that had handed the part on.
    const part = find(task.reportForTaskId);
    return (
      (part && handedOnIn(part)) ??
      find(task.continuesTaskId) ??
      find(task.reviewForTaskId) ??
      find(task.delegatedByTaskId)
    );
  };
};

/**
 * What is left of the named work, whoever has it now: `open` are the turns that run or wait, its own
 * and those of everything it handed on. `all` adds the turns they came from, which may be over.
 */
export function openWork(
  tasks: Turns,
  isNamed: (task: BotTask) => boolean,
): { readonly open: Turns; readonly all: Turns } {
  const cameFrom = origins(tasks);
  const open: Array<BotTask> = [];
  const all = new Set<BotTaskId>();
  for (const task of tasks) {
    if (isOver(task)) continue;
    const line: Array<BotTaskId> = [];
    let named = 0;
    for (let turn: BotTask | undefined = task; turn !== undefined; turn = cameFrom(turn)) {
      line.push(turn.id);
      if (isNamed(turn)) named = line.length;
    }
    if (named === 0) continue;
    open.push(task);
    for (const id of line.slice(0, named)) all.add(id);
  }
  return {
    open,
    all: tasks.filter(
      ({ id, continuesTaskId }) =>
        all.has(id) || (continuesTaskId !== undefined && all.has(continuesTaskId)),
    ),
  };
}

/** The turn a job began with at the bot that has it, from any turn of it. */
export function jobOf<Turn extends TurnLinks>(tasks: ReadonlyArray<Turn>, task: Turn): Turn {
  const cameFrom = origins(tasks);
  let turn = task;
  let from = cameFrom(turn);
  while (from?.botId === turn.botId) {
    turn = from;
    from = cameFrom(turn);
  }
  return turn;
}

/**
 * The turn that Stop names on this one: the whole job at the bot that has it. The leader is the one
 * exception. What it does with a report ends alone, and the captains go on with the rest.
 */
export const stopsFrom = (role: Bot["role"], tasks: Turns, task: BotTask): BotTask =>
  role === "chief" ? task : jobOf(tasks, task);

export interface BotJob<Turn> {
  /** The turn it began with at this bot: what the owner asked or another bot assigned. */
  readonly task: Turn;
  /** What runs or waits for it, also at other bots. */
  readonly open: ReadonlyArray<Turn>;
}

/** Every job that is not over. Work that was handed on is a job of each bot it went through. */
export function openJobs<Turn extends TurnLinks & Pick<BotTask, "status" | "ordinal">>(
  tasks: ReadonlyArray<Turn>,
): ReadonlyArray<BotJob<Turn>> {
  const cameFrom = origins(tasks);
  const jobs = new Map<BotTaskId, BotJob<Turn> & { readonly open: Array<Turn> }>();
  for (const task of tasks) {
    if (isOver(task)) continue;
    let turn: Turn | undefined = task;
    while (turn !== undefined) {
      const from = cameFrom(turn);
      if (from?.botId !== turn.botId) {
        const job = jobs.get(turn.id) ?? { task: turn, open: [] };
        job.open.push(task);
        jobs.set(turn.id, job);
      }
      turn = from;
    }
  }
  return [...jobs.values()].sort((a, b) => a.task.ordinal - b.task.ordinal);
}
