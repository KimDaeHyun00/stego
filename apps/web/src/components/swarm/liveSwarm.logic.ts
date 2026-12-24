// What the screens of a live swarm show, worked out from its rows alone.
import type { LiveSwarmView } from "@stego-dev/client-runtime/state/live-swarms";
import {
  LIVE_SWARM_EVERYONE,
  LIVE_SWARM_LEAD,
  LIVE_SWARM_OWNER,
  type LiveSwarm,
  type LiveSwarmActivity,
  type LiveSwarmGroup,
  type LiveSwarmId,
  type LiveSwarmMember,
  type LiveSwarmMemberState,
  type LiveSwarmMoment,
  type LiveSwarmPost,
  type LiveSwarmTask,
  type LiveSwarmTaskState,
} from "@stego-dev/contracts";

import type { BotFace } from "../bots/BotAvatar";
import type { DotMatrixMark } from "../dotMatrix.logic";

/** Where a swarm stands, as its owner cares about it: a state that needs them has a name of its own. */
export type LiveSwarmPhase =
  | "planning"
  | "approval"
  | "asking"
  | "working"
  | "stalled"
  | "stopped"
  | "done"
  | "partial"
  | "blocked"
  | "failed";

export function liveSwarmPhase(
  swarm: Pick<LiveSwarm, "status" | "question" | "needsOwnerCount" | "stalled" | "outcome">,
): LiveSwarmPhase {
  switch (swarm.status) {
    case "planning":
    case "running":
      if (swarm.question !== null || swarm.needsOwnerCount > 0) return "asking";
      if (swarm.stalled) return "stalled";
      return swarm.status === "planning" ? "planning" : "working";
    case "awaiting_approval":
      return "approval";
    case "done":
      return swarm.outcome === "partial" || swarm.outcome === "blocked" ? swarm.outcome : "done";
    case "stopped":
      // Stego paused it, not the owner, and it is for them to say how it goes on.
      return swarm.stalled ? "stalled" : "stopped";
    case "failed":
      return "failed";
  }
}

/** Its clock runs: members work, or could as soon as someone tells them what to do. */
export const isRunning = (swarm: Pick<LiveSwarm, "status">) =>
  swarm.status === "planning" || swarm.status === "running";

/** Why a stuck swarm does not go on by itself. */
export type SwarmHitch =
  | { readonly why: "only_talk" }
  | { readonly why: "lead_down"; readonly state: "failed" | "paused"; readonly words: string }
  | { readonly why: "nothing_left" };

export function swarmHitch({
  members,
  swarm,
}: Pick<LiveSwarmView, "members" | "swarm">): SwarmHitch {
  if (swarm.status === "stopped") return { why: "only_talk" };
  const lead = members.find((member) => member.handle === LIVE_SWARM_LEAD);
  return lead?.state === "failed" || lead?.state === "paused"
    ? { why: "lead_down", state: lead.state, words: lead.failure ?? "" }
    : { why: "nothing_left" };
}

/** Whether a page of the swarm surface is a live swarm. The older runs have ids of another shape. */
export const isLiveSwarmId = (id: string): id is LiveSwarmId => /^swarm-[0-9a-f]{24}$/u.test(id);

export const needsOwner = (phase: LiveSwarmPhase) =>
  phase === "approval" || phase === "asking" || phase === "stalled";

/** Nobody starts anything by themselves any more; a word from the owner still wakes the master. */
export const isOver = (phase: LiveSwarmPhase) =>
  phase === "done" || phase === "partial" || phase === "blocked" || phase === "failed";

/** Members work or are about to. */
export const isUnderWay = (phase: LiveSwarmPhase) =>
  phase === "planning" || phase === "working" || phase === "asking";

export const phaseMarks: Record<LiveSwarmPhase, DotMatrixMark> = {
  planning: "writing",
  approval: "approve",
  asking: "answer",
  working: "team",
  stalled: "problem",
  stopped: "paused",
  done: "done",
  partial: "problem",
  blocked: "problem",
  failed: "failed",
};

const activityMarks: Record<LiveSwarmActivity["kind"], DotMatrixMark> = {
  thinking: "thinking",
  reading: "scanning",
  searching: "scanning",
  editing: "writing",
  running: "running",
  tool: "working",
};

/**
 * A member's state as it is shown. Whoever was in a swarm when it finished is finished with their
 * part, also when the swarm goes on after that, while to the server they are retired like anyone who
 * left along the way.
 */
export type ShownState = LiveSwarmMemberState | "finished";

export type ShownMember = Omit<LiveSwarmMember, "state"> & { readonly state: ShownState };

export type ShownSwarm = Omit<LiveSwarmView, "members"> & {
  readonly members: ReadonlyArray<ShownMember>;
};

export function shownSwarm(view: LiveSwarmView): ShownSwarm {
  const over = view.swarm.endedAt !== null;
  const endings = new Set(
    view.posts.flatMap((post) => (post.kind === "done" ? [post.createdAt] : [])),
  );
  if (!over && endings.size === 0) return view;
  return {
    ...view,
    members: view.members.map((member) =>
      (over && member.state === "waiting") ||
      (member.retiredAt !== null && endings.has(member.retiredAt))
        ? { ...member, state: "finished" as const }
        : member,
    ),
  };
}

type Standing = Pick<ShownMember, "state" | "activity" | "heldBy" | "resumesAt">;

export function memberMark(member: Standing): DotMatrixMark {
  switch (member.state) {
    case "planned":
    case "retired":
      return "idle";
    case "starting":
      return member.heldBy === null ? "connecting" : "queued";
    case "working":
      return member.activity === null ? "working" : activityMarks[member.activity.kind];
    case "waiting":
      return member.heldBy === null ? "resting" : "queued";
    case "needs_owner":
      return "answer";
    case "paused":
      return "scheduled";
    case "failed":
      return member.resumesAt === null ? "failed" : "scheduled";
    case "finished":
      return "done";
  }
}

const memberFaces: Record<Exclude<ShownState, "working">, BotFace> = {
  planned: "idle",
  starting: "thinking",
  waiting: "sleeping",
  needs_owner: "asking",
  paused: "cooldown",
  failed: "failed",
  retired: "idle",
  finished: "happy",
};

export const memberFace = (member: Pick<ShownMember, "state" | "activity">): BotFace =>
  member.state !== "working"
    ? memberFaces[member.state]
    : member.activity?.kind === "thinking"
      ? "thinking"
      : "working";

export const taskMarks: Record<LiveSwarmTaskState, DotMatrixMark> = {
  todo: "idle",
  doing: "working",
  blocked: "problem",
  review: "scanning",
  done: "done",
  dropped: "cancelled",
};

/** What comes first in the list of members: whoever only the owner can help, then who is busy. */
const memberUrgency: Record<ShownState, number> = {
  needs_owner: 0,
  failed: 1,
  paused: 2,
  working: 3,
  starting: 4,
  waiting: 5,
  planned: 6,
  finished: 7,
  retired: 8,
};

export interface MemberSections {
  readonly active: ReadonlyArray<ShownMember>;
  readonly standingBy: ReadonlyArray<ShownMember>;
  readonly finished: ReadonlyArray<ShownMember>;
  readonly left: ReadonlyArray<ShownMember>;
}

export function memberSections(members: ReadonlyArray<ShownMember>): MemberSections {
  const active: Array<ShownMember> = [];
  const standingBy: Array<ShownMember> = [];
  const finished: Array<ShownMember> = [];
  const left: Array<ShownMember> = [];
  for (const member of members) {
    if (member.state === "retired") left.push(member);
    else if (member.state === "finished") finished.push(member);
    else if (member.state === "waiting" || member.state === "planned") standingBy.push(member);
    else active.push(member);
  }
  return {
    active: active.toSorted((one, other) => memberUrgency[one.state] - memberUrgency[other.state]),
    standingBy,
    finished,
    left: left.toReversed(),
  };
}

export interface TaskTally {
  readonly total: number;
  readonly done: number;
  readonly review: number;
  readonly doing: number;
  readonly blocked: number;
  readonly todo: number;
}

/** Tasks that were dropped count for nothing. */
export function taskTally(tasks: ReadonlyArray<LiveSwarmTask>): TaskTally {
  const tally = { total: 0, done: 0, review: 0, doing: 0, blocked: 0, todo: 0 };
  for (const { state } of tasks) {
    if (state === "dropped") continue;
    tally.total += 1;
    tally[state] += 1;
  }
  return tally;
}

export interface WorkGroup {
  /** Null gathers what belongs to no group. */
  readonly group: LiveSwarmGroup | null;
  readonly tasks: ReadonlyArray<LiveSwarmTask>;
}

const taskOrder: Record<LiveSwarmTaskState, number> = {
  blocked: 0,
  doing: 1,
  review: 2,
  todo: 3,
  done: 4,
  dropped: 5,
};

/** The swarm's work, group by group: what is under way first, what is over last. */
export function workGroups({
  groups,
  tasks,
}: Pick<LiveSwarmView, "groups" | "tasks">): ReadonlyArray<WorkGroup> {
  const known = new Set(groups.map((group) => group.id));
  return [...groups, null]
    .map((group) => {
      const belongs = (id: string | null) =>
        group === null ? id === null || !known.has(id) : id === group.id;
      return {
        group,
        tasks: tasks
          .filter((task) => belongs(task.groupId))
          .toSorted(
            (one, other) =>
              taskOrder[one.state] - taskOrder[other.state] || one.position - other.position,
          ),
      };
    })
    .filter(({ group, tasks }) => group !== null || tasks.length > 0);
}

export interface ChangedFile {
  readonly path: string;
  readonly additions: number;
  readonly deletions: number;
  /** Everyone who changed it. More than one is worth a look. */
  readonly by: ReadonlyArray<string>;
}

/** What the whole swarm changed, the largest change first. */
export function changedFiles(
  members: ReadonlyArray<Pick<LiveSwarmMember, "handle" | "files">>,
): ReadonlyArray<ChangedFile> {
  const files = new Map<string, ChangedFile>();
  for (const { files: own, handle } of members) {
    for (const { additions, deletions, path } of own) {
      const file = files.get(path);
      files.set(path, {
        path,
        additions: additions + (file?.additions ?? 0),
        deletions: deletions + (file?.deletions ?? 0),
        by: [...(file?.by ?? []), handle],
      });
    }
  }
  const size = (file: ChangedFile) => file.additions + file.deletions;
  return [...files.values()].toSorted(
    (one, other) => size(other) - size(one) || one.path.localeCompare(other.path),
  );
}

/** What it took: the hours of everyone together, and their tokens. */
export const swarmEffort = (
  members: ReadonlyArray<Pick<LiveSwarmMember, "workedMs" | "inputTokens" | "outputTokens">>,
) =>
  members.reduce(
    (sum, member) => ({
      workedMs: sum.workedMs + member.workedMs,
      tokens: sum.tokens + member.inputTokens + member.outputTokens,
    }),
    { workedMs: 0, tokens: 0 },
  );

/** Everyone a post was written to that could read it, by handle. */
function readersOf(
  post: LiveSwarmPost,
  members: ReadonlyArray<LiveSwarmMember>,
): ReadonlyArray<LiveSwarmMember> {
  const everyone = post.to.includes(LIVE_SWARM_EVERYONE);
  return members.filter(
    (member) =>
      member.handle !== post.from &&
      (everyone ? member.joinedAt <= post.createdAt : post.to.includes(member.handle)),
  );
}

/** Whoever a post is meant for and has not reached yet. */
function stillToRead(
  post: LiveSwarmPost,
  members: ReadonlyArray<LiveSwarmMember>,
): ReadonlyArray<LiveSwarmMember> {
  return readersOf(post, members).filter(
    (member) => member.state !== "retired" && member.seenSeq < post.seq,
  );
}

/** How far back a post is still worth saying that somebody has not read it. */
const WATCHED_POSTS = 60;

/** The newest posts that are still on their way, each with whom it has not reached. */
export const postsOnTheirWay = (
  posts: ReadonlyArray<LiveSwarmPost>,
  members: ReadonlyArray<LiveSwarmMember>,
): ReadonlyArray<readonly [number, ReadonlyArray<string>]> =>
  posts.slice(-WATCHED_POSTS).flatMap((post) => {
    if (post.from === null) return [];
    const waiting = stillToRead(post, members).map((member) => member.handle);
    return waiting.length === 0 ? [] : [[post.seq, waiting] as const];
  });

export type BoardFilter = "all" | "owner" | "questions" | "reports";

export interface BoardSearch {
  readonly query: string;
  readonly filter: BoardFilter;
  /** Only what this member wrote or was told. */
  readonly handle: string | null;
}

export const NO_BOARD_SEARCH: BoardSearch = { query: "", filter: "all", handle: null };

function passes(post: LiveSwarmPost, filter: BoardFilter): boolean {
  switch (filter) {
    case "all":
      return true;
    case "owner":
      return post.from === LIVE_SWARM_OWNER || post.to.includes(LIVE_SWARM_OWNER);
    case "questions":
      return post.kind === "question";
    case "reports":
      return post.kind === "report" || post.kind === "done";
  }
}

export function searchBoard(
  posts: ReadonlyArray<LiveSwarmPost>,
  { filter, handle, query }: BoardSearch,
  nameOf: (handle: string) => string,
): ReadonlyArray<LiveSwarmPost> {
  const words = query.trim().toLowerCase();
  if (words === "" && filter === "all" && handle === null) return posts;
  return posts.filter((post) => {
    if (!passes(post, filter)) return false;
    if (handle !== null && post.from !== handle && !post.to.includes(handle)) return false;
    if (words === "") return true;
    if (words === `#${post.seq}`) return true;
    return (
      post.body.toLowerCase().includes(words) ||
      [post.from, ...post.to].some(
        (party) =>
          party !== null &&
          (party.toLowerCase().includes(words) || nameOf(party).toLowerCase().includes(words)),
      )
    );
  });
}

const SAME_BREATH_MS = 3 * 60_000;

/** Whether a post only goes on from the one above it, so it needs no second face. */
export function goesOn(post: LiveSwarmPost, before: LiveSwarmPost | undefined): boolean {
  return (
    before !== undefined &&
    before.from !== null &&
    before.from === post.from &&
    before.kind !== "notice" &&
    before.to.join() === post.to.join() &&
    Date.parse(post.createdAt) - Date.parse(before.createdAt) < SAME_BREATH_MS
  );
}

const CODE = /(```[\s\S]*?(?:```|$)|`[^`\n]*`)/u;
const MENTION = /(?<![\p{L}\p{N}_@/.])@([\p{L}\p{N}][\p{L}\p{N}_-]{0,31})/gu;
const REFERENCE = /(?<![\p{L}\p{N}&/#])#(\d{1,6})(?![\p{L}\p{N}])/gu;

export interface BoardText {
  readonly markdown: string;
  /** What each reference in the text stands for, by the number in its link. */
  readonly mentions: ReadonlyArray<string>;
}

/**
 * A post's words with the people and posts they name made into links. Names the swarm does not know
 * stay as they were written, and so does everything inside code.
 */
export function boardText(
  post: Pick<LiveSwarmPost, "body" | "refs">,
  nameOf: (handle: string) => string | null,
): BoardText {
  const mentions: Array<string> = [];
  const link = (kind: "swarm-member" | "swarm-post", target: string, label: string) => {
    mentions.push(target);
    return `[${label.replace(/[[\]\\]/gu, " ")}](t3-context://v1/${kind}/${mentions.length - 1})`;
  };
  const markdown = post.body
    .split(CODE)
    .map((part, index) =>
      index % 2 === 1
        ? part
        : part
            .replace(MENTION, (written: string, name: string) => {
              // A handle can end a sentence with a dash or an underscore that is not part of it.
              const handle = [name, name.replace(/[-_]+$/u, "")].find(
                (one) => nameOf(one) !== null,
              );
              if (handle === undefined) return written;
              return `${link("swarm-member", handle, `@${nameOf(handle)}`)}${name.slice(handle.length)}`;
            })
            .replace(REFERENCE, (written: string, seq: string) =>
              post.refs.includes(Number(seq)) ? link("swarm-post", seq, written) : written,
            ),
    )
    .join("");
  return { markdown, mentions };
}

/**
 * Every time something happened, oldest first. One change of a swarm stamps all it touched alike,
 * so what belongs together is one step of the replay.
 */
export function swarmSteps({
  moments,
  posts,
}: Pick<LiveSwarmView, "moments" | "posts">): ReadonlyArray<number> {
  const times = new Set<number>();
  for (const post of posts) times.add(Date.parse(post.createdAt));
  for (const moment of moments) times.add(Date.parse(moment.at));
  return [...times].toSorted((one, other) => one - other);
}

export interface StateSpan {
  readonly state: LiveSwarmMemberState;
  readonly from: number;
  readonly to: number;
}

/** What each member did from when to when. */
export function memberSpans(
  moments: ReadonlyArray<LiveSwarmMoment>,
  end: number,
): ReadonlyMap<string, ReadonlyArray<StateSpan>> {
  const spans = new Map<string, Array<StateSpan>>();
  for (const moment of moments) {
    if (moment.subject !== "member") continue;
    const from = Date.parse(moment.at);
    const own = spans.get(moment.id) ?? [];
    const last = own.at(-1);
    if (last !== undefined) own[own.length - 1] = { ...last, to: from };
    own.push({ state: moment.state as LiveSwarmMemberState, from, to: Math.max(from, end) });
    spans.set(moment.id, own);
  }
  return spans;
}

/** A member's state at some time, or null before it joined. */
export const stateAt = (
  spans: ReadonlyArray<StateSpan> | undefined,
  time: number,
): LiveSwarmMemberState | null => spans?.findLast((span) => span.from <= time)?.state ?? null;

/** A line from 0 to 1 that stands for the time a swarm took. */
export interface TimeScale {
  /** Where on the line a time lies. */
  readonly at: (time: number) => number;
  /** Which time a place on the line stands for. */
  readonly timeAt: (along: number) => number;
}

const within = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** The last step at or before a time, or the first one. */
export function stepAt(steps: ReadonlyArray<number>, time: number): number {
  let low = 0;
  let high = Math.max(0, steps.length - 1);
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (steps[middle]! <= time) low = middle;
    else high = middle - 1;
  }
  return low;
}

/** As the clock had it, or with every step as far from the next as any other. */
export function timeScale(steps: ReadonlyArray<number>, end: number, even: boolean): TimeScale {
  const start = steps[0] ?? end;
  if (!even || steps.length < 2) {
    const length = Math.max(1, end - start);
    return {
      at: (time) => within((time - start) / length, 0, 1),
      timeAt: (along) => start + within(along, 0, 1) * length,
    };
  }
  // The time since the last step is one step more, so what goes on right now has room too.
  const marks = end > steps.at(-1)! ? [...steps, end] : steps;
  const last = marks.length - 1;
  return {
    at: (time) => {
      const step = stepAt(marks, time);
      const from = marks[step]!;
      const to = marks[step + 1];
      const between = to === undefined || time <= from ? 0 : (time - from) / (to - from);
      return within((step + between) / last, 0, 1);
    },
    timeAt: (along) => {
      const place = within(along, 0, 1) * last;
      const step = Math.min(last - 1, Math.floor(place));
      const from = marks[step]!;
      return from + (place - step) * (marks[step + 1]! - from);
    },
  };
}

const TICK_STEPS_MS = [
  10_000, 30_000, 60_000, 120_000, 300_000, 600_000, 900_000, 1_800_000, 3_600_000, 7_200_000,
  14_400_000, 21_600_000, 43_200_000, 86_400_000, 172_800_000, 604_800_000,
];

export interface TimeTick {
  readonly time: number;
  readonly along: number;
}

/**
 * The times to write under the line: round ones by the clock, else whatever lies evenly along it.
 * `seconds` when several of them fall into the same minute.
 */
export function timeTicks(
  scale: TimeScale,
  even: boolean,
  most: number,
): { readonly ticks: ReadonlyArray<TimeTick>; readonly seconds: boolean } {
  const start = scale.timeAt(0);
  const end = scale.timeAt(1);
  if (even) {
    const ticks = Array.from({ length: most }, (_, index) => {
      const along = index / Math.max(1, most - 1);
      return { time: scale.timeAt(along), along };
    });
    return { ticks, seconds: end - start < 60_000 * most };
  }
  const step =
    TICK_STEPS_MS.find((candidate) => (end - start) / candidate <= most) ?? TICK_STEPS_MS.at(-1)!;
  const ticks: Array<TimeTick> = [];
  // Whole hours and minutes read as such only by the reader's own clock.
  const offset = new Date(start).getTimezoneOffset() * 60_000;
  for (
    let time = Math.ceil((start - offset) / step) * step + offset;
    time <= end && ticks.length < most;
    time += step
  )
    ticks.push({ time, along: scale.at(time) });
  return { ticks, seconds: step < 60_000 };
}

/** The clock would leave one long gap and squeeze everything that happened to its edges. */
export function hasLongGap(steps: ReadonlyArray<number>, end: number): boolean {
  const start = steps[0];
  if (start === undefined) return false;
  const longest = steps.reduce(
    (most, step, index) => Math.max(most, (steps[index + 1] ?? end) - step),
    0,
  );
  return longest > (end - start) / 2 && end - start > 10 * 60_000;
}

export interface Talk {
  readonly key: string;
  readonly one: string;
  readonly other: string;
  /** Posts from `one` to `other`, and the ones that came back. */
  readonly there: number;
  readonly back: number;
  readonly latest: LiveSwarmPost;
}

/** Who has written to whom up to some time. A word to everyone is nobody's in particular. */
export function swarmTalk(posts: ReadonlyArray<LiveSwarmPost>, until: number): ReadonlyArray<Talk> {
  const talks = new Map<string, Talk>();
  for (const post of posts) {
    if (post.from === null || Date.parse(post.createdAt) > until) continue;
    for (const to of post.to) {
      if (to === LIVE_SWARM_EVERYONE || to === post.from) continue;
      const [one, other] = post.from < to ? [post.from, to] : [to, post.from];
      const key = `${one}>${other}`;
      const { back, there } = talks.get(key) ?? { there: 0, back: 0 };
      const talk = { key, one, other, there, back, latest: post };
      talks.set(
        key,
        post.from === one ? { ...talk, there: there + 1 } : { ...talk, back: back + 1 },
      );
    }
  }
  return [...talks.values()];
}
