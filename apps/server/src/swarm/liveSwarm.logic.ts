// What a live swarm does next follows from its state alone; these rules touch nothing else.
import {
  LIVE_SWARM_EVERYONE,
  LIVE_SWARM_LEAD,
  LIVE_SWARM_OWNER,
  type LiveSwarmActivity,
  type LiveSwarmGroup,
  type LiveSwarmPost,
  type OrchestrationV2TurnItem,
} from "@stego-dev/contracts";
import { resolveT3McpToolId } from "@stego-dev/shared/stegoMcpToolPresentation";
import * as Predicate from "effect/Predicate";

import type { StoredMember, StoredSwarm, SwarmState } from "./LiveSwarmStore.ts";

const EXCERPT_LENGTH = 280;
const ACTIVITY_LENGTH = 160;
const MAX_FACES = 8;
/** The lead is asked to go on this often before the swarm counts as standing still. */
const MAX_NUDGES = 2;
/** So many posts, or so many for each member, without a step forward, and the lead is told. */
const MIN_IDLE_TALK = 40;
const IDLE_TALK_EACH = 6;

export const excerpt = (text: string, length = EXCERPT_LENGTH) => {
  const line = text.replace(/\s+/gu, " ").trim();
  return line.length <= length ? line : `${line.slice(0, length - 1).trimEnd()}…`;
};

/** The earlier posts a body points at with `#12`. */
export function postRefs(body: string, seq: number): ReadonlyArray<number> {
  const refs = new Set<number>();
  for (const match of body.matchAll(/(?<![\p{L}\p{N}&/#])#(\d{1,6})(?![\p{L}\p{N}])/gu)) {
    const ref = Number(match[1]);
    if (ref > 0 && ref < seq) refs.add(ref);
  }
  return [...refs];
}

export const isActive = (member: Pick<StoredMember, "state">) =>
  member.state === "starting" || member.state === "working" || member.state === "needs_owner";

/**
 * The newest question to the owner that still waits. A word to whoever asked settles it, and so does
 * one to the master or to everyone, since the master passes on what the owner decides. A word to
 * somebody else leaves it open.
 */
export function openQuestion(
  posts: ReadonlyArray<LiveSwarmPost>,
  isPresent: (handle: string) => boolean,
): LiveSwarmPost | null {
  const answered = new Set<string>();
  for (let index = posts.length - 1; index >= 0; index -= 1) {
    const { from, kind, to } = posts[index]!;
    if (from === LIVE_SWARM_OWNER) {
      if (to.includes(LIVE_SWARM_LEAD) || to.includes(LIVE_SWARM_EVERYONE)) return null;
      for (const handle of to) answered.add(handle);
    } else if (
      from !== null &&
      kind === "question" &&
      to.includes(LIVE_SWARM_OWNER) &&
      !answered.has(from) &&
      isPresent(from)
    ) {
      return posts[index]!;
    }
  }
  return null;
}

/**
 * A step forward is what a swarm cannot do by talking alone: a member more, a change to a file, a
 * task more that is done, or a word from the owner. Done and undone again is none.
 */
function stepForward(state: SwarmState, before: StoredSwarm): StoredSwarm["progress"] {
  const { progress } = state.swarm;
  let steps = state.members.size;
  for (const member of state.members.values())
    for (const file of member.files) steps += 1 + file.additions + file.deletions;
  for (const task of state.tasks.values()) if (task.state === "done") steps += 1;
  const ownerSpoke = state.posts
    .slice(before.postCount)
    .some((post) => post.from === LIVE_SWARM_OWNER);
  return steps > progress.steps || ownerSpoke
    ? { steps: Math.max(steps, progress.steps), seq: state.posts.length, warned: false }
    : progress;
}

/** Whether the members only talk: enough of it to tell the lead, or so much that it has to end. */
export function idleTalk(input: {
  readonly swarm: Pick<StoredSwarm, "progress">;
  readonly members: ReadonlyArray<StoredMember>;
  readonly posts: ReadonlyArray<LiveSwarmPost>;
}): {
  readonly posts: number;
  readonly loudest: ReadonlyArray<string>;
  readonly much: "some" | "too_much";
} | null {
  const count = new Map<string, number>();
  let posts = 0;
  for (const { from } of input.posts.slice(input.swarm.progress.seq)) {
    if (from === null || from === LIVE_SWARM_OWNER) continue;
    posts += 1;
    count.set(from, (count.get(from) ?? 0) + 1);
  }
  const present = input.members.filter((member) => member.state !== "retired").length;
  const some = Math.max(MIN_IDLE_TALK, IDLE_TALK_EACH * present);
  if (posts < some) return null;
  const loudest = [...count]
    .toSorted(([, one], [, other]) => other - one)
    .slice(0, 2)
    .map(([handle]) => handle);
  return { posts, loudest, much: posts < 2 * some ? "some" : "too_much" };
}

/** Refreshes what the list and the chat card show. `updatedAt` moves only when that changed. */
export function summarize(state: SwarmState, before: StoredSwarm, now: string): StoredSwarm {
  const members = [...state.members.values()];
  const tasks = [...state.tasks.values()].filter((task) => task.state !== "dropped");
  const last = state.posts.at(-1);
  const next: StoredSwarm = {
    ...state.swarm,
    progress: stepForward(state, before),
    memberCount: members.length,
    workingCount: members.filter((member) => member.state === "working").length,
    needsOwnerCount: members.filter((member) => member.state === "needs_owner").length,
    taskCount: tasks.length,
    doneTaskCount: tasks.filter((task) => task.state === "done").length,
    postCount: state.posts.length,
    lastPost: last === undefined ? null : { ...last, body: excerpt(last.body) },
    question: openQuestion(state.posts, (handle) => state.members.get(handle)?.state !== "retired"),
    faces: members.slice(0, MAX_FACES).map((member) => ({
      handle: member.handle,
      name: member.name,
      avatarSeed: member.avatarSeed,
      avatarHue: member.avatarHue,
      state: member.state,
    })),
    updatedAt: before.updatedAt,
  };
  return JSON.stringify(next) === JSON.stringify(before) ? before : { ...next, updatedAt: now };
}

const plainName = (name: string) => name.trim().replace(/^@/u, "").toLowerCase();

/**
 * Turns what an author wrote into the handles a post goes to. A work group's name and the shared
 * part of numbered names ("fix" for fix-1 and fix-2) stand for everyone still in the swarm.
 */
export function resolveRecipients(
  swarm: {
    readonly members: ReadonlyArray<StoredMember>;
    readonly groups: ReadonlyArray<LiveSwarmGroup>;
  },
  names: ReadonlyArray<string>,
  author: string,
): { readonly to: ReadonlyArray<string>; readonly unknown: ReadonlyArray<string> } {
  const to = new Set<string>();
  const unknown: Array<string> = [];
  const present = swarm.members.filter((member) => member.state !== "retired");
  for (const written of names) {
    const name = plainName(written);
    if (name === "") continue;
    if (name === LIVE_SWARM_EVERYONE || name === "everyone" || name === "team") {
      to.add(LIVE_SWARM_EVERYONE);
      continue;
    }
    if (name === LIVE_SWARM_OWNER || name === "user") {
      to.add(LIVE_SWARM_OWNER);
      continue;
    }
    const exact =
      name === "coordinator" || name === "master"
        ? present.find((member) => member.handle === LIVE_SWARM_LEAD)
        : (present.find((member) => member.handle.toLowerCase() === name) ??
          present.find((member) => member.name.toLowerCase() === name));
    if (exact !== undefined) {
      to.add(exact.handle);
      continue;
    }
    const group = swarm.groups.find(
      (candidate) => candidate.id.toLowerCase() === name || candidate.name.toLowerCase() === name,
    );
    const several = present.filter(
      (member) =>
        (group !== undefined && member.groupId === group.id) ||
        (member.handle.toLowerCase().startsWith(`${name}-`) &&
          /^\d+$/u.test(member.handle.slice(name.length + 1))),
    );
    if (several.length === 0) unknown.push(written.trim());
    for (const member of several) to.add(member.handle);
  }
  if (to.has(LIVE_SWARM_EVERYONE)) {
    return {
      to: [LIVE_SWARM_EVERYONE, ...(to.has(LIVE_SWARM_OWNER) ? [LIVE_SWARM_OWNER] : [])],
      unknown,
    };
  }
  to.delete(author);
  return { to: [...to], unknown };
}

const isFor = (post: LiveSwarmPost, handle: string) =>
  post.from !== handle && (post.to.includes(handle) || post.to.includes(LIVE_SWARM_EVERYONE));

/**
 * Who gets the words that end a member's turn: whoever wrote to it by name since it last answered,
 * and the lead until it has heard the end of the work it gave out. Someone through with their own
 * work who asked nothing is not woken. The lead answers only the owner: it posts everything else.
 */
export function answersTo(
  posts: ReadonlyArray<LiveSwarmPost>,
  member: Pick<StoredMember, "handle" | "answeredSeq" | "reportedSeq" | "seenSeq">,
  isThrough: (handle: string) => boolean,
): ReadonlyArray<string> {
  const { handle } = member;
  const lead = handle === LIVE_SWARM_LEAD;
  const asked = posts
    .slice(member.answeredSeq, member.seenSeq)
    .filter(
      (post) =>
        post.from !== null &&
        post.from !== handle &&
        post.to.includes(handle) &&
        (!lead || post.from === LIVE_SWARM_OWNER),
    );
  if (asked.length === 0) return lead ? [] : [LIVE_SWARM_LEAD];
  const waits = (post: LiveSwarmPost) =>
    post.kind === "question" || post.from === null || !isThrough(post.from);
  const owesReport =
    !lead &&
    posts
      .slice(member.reportedSeq, member.seenSeq)
      .some((post) => post.from === LIVE_SWARM_LEAD && post.to.includes(handle));
  const open = asked.filter(
    (post) =>
      (post.from === LIVE_SWARM_LEAD && !lead) ||
      (waits(post) &&
        !posts.some(
          (later) =>
            later.seq > post.seq &&
            later.from === handle &&
            (later.to.includes(post.from ?? "") || later.to.includes(LIVE_SWARM_EVERYONE)),
        )),
  );
  return [
    ...new Set([
      ...open.flatMap((post) => (post.from === null ? [] : [post.from])),
      ...(owesReport ? [LIVE_SWARM_LEAD] : []),
    ]),
  ];
}

/** A member that goes on by itself at a set time is left alone until then. */
const rests = (member: Pick<StoredMember, "resumesAt">, now: string) =>
  member.resumesAt !== null && Date.parse(member.resumesAt) > Date.parse(now);

/** The posts this member has yet to read. */
export const unreadBy = (
  posts: ReadonlyArray<LiveSwarmPost>,
  member: Pick<StoredMember, "handle" | "seenSeq">,
) => posts.slice(member.seenSeq).filter((post) => isFor(post, member.handle));

/** Whether the last anyone heard of a member is a usage limit whose end nobody knows. */
export function isKnownToRest(posts: ReadonlyArray<LiveSwarmPost>, handle: string): boolean {
  const notice = posts.findLast(
    (post) => post.from === handle || post.notice?.handles.includes(handle) === true,
  )?.notice;
  return notice?.type === "out_of_quota" && notice.until === null;
}

/** What others wrote past the lead since it last looked. */
export const overheardByLead = (
  posts: ReadonlyArray<LiveSwarmPost>,
  lead: Pick<StoredMember, "handle" | "seenSeq">,
) =>
  posts
    .slice(lead.seenSeq)
    .filter((post) => post.from !== null && post.from !== lead.handle && !isFor(post, lead.handle));

export interface SwarmMoves {
  /** Members to start now, in order. */
  readonly start: ReadonlyArray<StoredMember>;
  /** Members to hand their unread posts now. */
  readonly tell: ReadonlyArray<StoredMember>;
  /** Members with something to do who wait for another to finish. */
  readonly hold: ReadonlyArray<StoredMember>;
  /** Nobody works and nothing is left to hand out. */
  readonly quiet: "ask_lead" | "ask_approval" | "stalled" | null;
  /** When there is something to do without anyone writing or finishing a turn. */
  readonly nextAt: string | null;
}

const NO_MOVES: SwarmMoves = { start: [], tell: [], hold: [], quiet: null, nextAt: null };

/** A stopped or finished swarm starts nothing. */
export const isLive = (swarm: Pick<StoredSwarm, "status">) =>
  swarm.status === "planning" || swarm.status === "running" || swarm.status === "awaiting_approval";

/** What the swarm needs next, given what is already on its way. */
export function nextMoves(input: {
  readonly swarm: StoredSwarm;
  readonly members: ReadonlyArray<StoredMember>;
  readonly posts: ReadonlyArray<LiveSwarmPost>;
  readonly now: string;
}): SwarmMoves {
  const { swarm, members, posts, now } = input;
  if (!isLive(swarm)) return NO_MOVES;
  const lead = members.find((member) => member.handle === LIVE_SWARM_LEAD);
  // A member whose posts are on their way, or whose start began, is not asked twice.
  const idle = members.filter(
    (member) =>
      member.sendingSeq === null &&
      (member.state === "waiting" || member.state === "failed" || member.state === "paused"),
  );
  const waking = idle.filter(
    (member) =>
      !rests(member, now) &&
      (member.cutOff || unreadBy(posts, member).some((post) => post.seq > member.refusedSeq)),
  );
  const steering = members.filter(
    (member) =>
      member.sendingSeq === null &&
      (member.state === "working" || member.state === "needs_owner") &&
      unreadBy(posts, member).length > 0,
  );
  const starting = members.filter(
    (member) => member.state === "starting" && member.heldBy === "slot",
  );
  const occupied = members.filter(
    (member) =>
      member.handle !== LIVE_SWARM_LEAD &&
      (member.state === "working" || (member.state === "starting" && member.heldBy !== "slot")),
  );
  let free = Math.max(0, swarm.maxWorking - occupied.length);
  // A member waiting for the owner may resume without a new admission.
  const reserved = [
    ...occupied,
    ...members.filter(
      (member) => member.handle !== LIVE_SWARM_LEAD && member.state === "needs_owner",
    ),
  ];

  const take = (member: StoredMember) => {
    if (member.handle === LIVE_SWARM_LEAD) return true;
    if (free === 0) return false;
    if (
      reserved.some((peer) =>
        peer.paths.some((path) => member.paths.some((owned) => pathsMeet(path, owned))),
      )
    )
      return false;
    reserved.push(member);
    free -= 1;
    return true;
  };
  const tell = waking.filter(take);
  const start = starting.filter(take);
  const hold = [...waking, ...starting].filter(
    (member) => !tell.includes(member) && !start.includes(member),
  );
  const nobodyMoves =
    tell.length + start.length + hold.length + steering.length === 0 &&
    !members.some(
      (member) =>
        isActive(member) ||
        member.sendingSeq !== null ||
        member.limitNoticeAt !== null ||
        (member.cutOff && rests(member, now)),
    );
  const waitsForOwner =
    openQuestion(posts, (handle) =>
      members.some((member) => member.handle === handle && member.state !== "retired"),
    ) !== null;
  const quiet =
    !nobodyMoves || swarm.stalled || swarm.status === "awaiting_approval"
      ? null
      : members.some((member) => member.state === "planned")
        ? "ask_approval"
        : waitsForOwner || lead === undefined
          ? null
          : swarm.nudges < MAX_NUDGES
            ? "ask_lead"
            : "stalled";
  const nextAt = members
    .flatMap((member) => [
      ...(member.limitNoticeAt === null ? [] : [member.limitNoticeAt]),
      ...(member.cutOff && rests(member, now) && member.resumesAt !== null
        ? [member.resumesAt]
        : []),
    ])
    .toSorted((left, right) => Date.parse(left) - Date.parse(right))[0];
  return { start, tell: [...steering, ...tell], hold, quiet, nextAt: nextAt ?? null };
}

/**
 * Looks for members that are nobody's bot. Each hue is a character of its own in the clients, and
 * the first ones look the least alike.
 */
const FACES = [
  223, 21, 142, 331, 47, 173, 4, 37, 201, 273, 26, 216, 31, 230, 258, 224, 5, 42, 20, 200, 222,
];

/** A face nobody in the swarm has yet, or else the one that is there least. */
export function freeFace(taken: ReadonlyArray<number>): number {
  // A bot's own hue may be between two characters, and then it looks like the closer one.
  const alike = (face: number, hue: number) =>
    hue === face || (!FACES.includes(hue) && Math.abs(((hue - face + 540) % 360) - 180) <= 18);
  const uses = (face: number) => taken.filter((hue) => alike(face, hue)).length;
  return FACES.reduce((best, face) => (uses(face) < uses(best) ? face : best));
}

/** Names that already mean someone or something on the board. */
const RESERVED_HANDLES = new Set([
  LIVE_SWARM_LEAD,
  LIVE_SWARM_OWNER,
  LIVE_SWARM_EVERYONE,
  "everyone",
  "team",
  "user",
  "coordinator",
  "master",
  "stego",
]);
const HANDLE_LENGTH = 32;

/** A name as the board can carry it, or null when nothing of it is left or it is taken by rule. */
export function toHandle(name: string): string | null {
  const handle = name
    .trim()
    .replace(/^@/u, "")
    .replace(/[^\p{L}\p{N}_-]+/gu, "-")
    .replace(/^[-_]+|[-_]+$/gu, "")
    .slice(0, HANDLE_LENGTH);
  return handle === "" || RESERVED_HANDLES.has(handle.toLowerCase()) ? null : handle;
}

/** `fix` for three members is fix-1, fix-2 and fix-3, past the numbers already given out. */
export function numberedHandles(taken: ReadonlySet<string>, base: string, count: number) {
  const handles: Array<string> = [];
  const stem = base.slice(0, HANDLE_LENGTH - 4);
  for (let number = 1; handles.length < count; number += 1) {
    const handle = `${stem}-${number}`;
    if (!taken.has(handle.toLowerCase())) handles.push(handle);
  }
  return handles;
}

const plainPath = (path: string) =>
  path
    .replaceAll("\\", "/")
    .replace(/\/?[^/]*\*.*$/u, "")
    .split("/")
    .filter((segment) => segment !== "" && segment !== ".")
    .join("/")
    .toLowerCase();

/** Whether two members' files meet: the same path, or one inside the other. */
export function pathsMeet(left: string, right: string): boolean {
  const [a, b] = [plainPath(left), plainPath(right)];
  if (a === "" || b === "") return false;
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

const textField = (input: unknown, names: ReadonlyArray<string>) => {
  if (!Predicate.isObject(input)) return undefined;
  for (const name of names) {
    const value = (input as Record<string, unknown>)[name];
    if (typeof value === "string" && value.trim() !== "") return value;
  }
  return undefined;
};

const READING_TOOL = /^(?:read|view|open|cat|list|ls|notebookread)/iu;
const SEARCHING_TOOL = /^(?:grep|glob|search|find|codebase_search)/iu;

/**
 * What an item of a member's turn says it is doing, or null for one that says nothing. The board is
 * how a member talks, not what it works on.
 */
export function activityOf(
  item: OrchestrationV2TurnItem,
  root: string | null,
): LiveSwarmActivity | null {
  const about = (kind: LiveSwarmActivity["kind"], detail: string | null | undefined) => ({
    kind,
    detail: excerpt(detail ?? "", ACTIVITY_LENGTH),
  });
  switch (item.type) {
    case "reasoning":
    case "assistant_message":
      return about("thinking", null);
    case "command_execution":
      return about("running", item.input);
    case "file_change":
      return about("editing", workspacePath(item.fileName ?? "", root));
    case "file_search":
      return about("searching", item.pattern);
    case "web_search":
      return about("searching", item.patterns?.[0]);
    case "dynamic_tool": {
      const own = resolveT3McpToolId(item.toolName) ?? resolveT3McpToolId(item.title);
      if (own !== null) return own.startsWith("swarm_") ? null : about("tool", own);
      const tool = (item.toolName ?? "").replace(/^mcp__\w+?__/u, "");
      if (READING_TOOL.test(tool)) {
        const file = textField(item.input, [
          "file_path",
          "path",
          "filePath",
          "AbsolutePath",
          "target_file",
        ]);
        return about("reading", file === undefined ? item.title : workspacePath(file, root));
      }
      if (SEARCHING_TOOL.test(tool))
        return about("searching", textField(item.input, ["pattern", "query"]) ?? item.title);
      return about("tool", tool || item.title);
    }
    default:
      return null;
  }
}

/** A path as the swarm writes it: from the workspace's root, with forward slashes. */
export function workspacePath(path: string, root: string | null): string {
  const slashed = path.replaceAll("\\", "/");
  if (root === null) return slashed;
  const base = `${root.replaceAll("\\", "/").replace(/\/+$/u, "")}/`;
  return slashed.toLowerCase().startsWith(base.toLowerCase())
    ? slashed.slice(base.length)
    : slashed.replace(/^\.\//u, "");
}
