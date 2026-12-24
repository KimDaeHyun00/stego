// A live swarm as a client holds it. The first frame is the whole swarm and each later one only
// what changed, so a list nothing touched stays the same array and what shows it does not render.
import type {
  LiveSwarm,
  LiveSwarmFrame,
  LiveSwarmGroup,
  LiveSwarmListFrame,
  LiveSwarmMember,
  LiveSwarmMoment,
  LiveSwarmPost,
  LiveSwarmTask,
} from "@stego-dev/contracts";

export interface LiveSwarmView {
  readonly swarm: LiveSwarm;
  readonly groups: ReadonlyArray<LiveSwarmGroup>;
  readonly tasks: ReadonlyArray<LiveSwarmTask>;
  /** In the order they joined, the master first. */
  readonly members: ReadonlyArray<LiveSwarmMember>;
  readonly posts: ReadonlyArray<LiveSwarmPost>;
  readonly moments: ReadonlyArray<LiveSwarmMoment>;
}

function changed<Row>(
  rows: ReadonlyArray<Row>,
  next: ReadonlyArray<Row>,
  keyOf: (row: Row) => string,
  order: (left: Row, right: Row) => number,
  gone: ReadonlyArray<string> = [],
): ReadonlyArray<Row> {
  if (next.length === 0 && gone.length === 0) return rows;
  const byKey = new Map(rows.map((row) => [keyOf(row), row]));
  for (const key of gone) byKey.delete(key);
  for (const row of next) byKey.set(keyOf(row), row);
  return [...byKey.values()].sort(order);
}

/** Numbered rows only ever join at an end: new ones last, a long board's older ones first. */
function numbered<Row extends { readonly seq: number }>(
  rows: ReadonlyArray<Row>,
  next: ReadonlyArray<Row>,
): ReadonlyArray<Row> {
  const first = next[0];
  if (first === undefined) return rows;
  const start = rows[0];
  return start !== undefined && first.seq < start.seq ? [...next, ...rows] : [...rows, ...next];
}

export function applyLiveSwarmFrame(
  view: LiveSwarmView | null,
  frame: LiveSwarmFrame,
): LiveSwarmView {
  const base = frame.reset ? null : view;
  return {
    swarm: frame.swarm,
    groups: changed(
      base?.groups ?? [],
      frame.groups,
      (group) => group.id,
      (left, right) => left.position - right.position,
    ),
    tasks: changed(
      base?.tasks ?? [],
      frame.tasks,
      (task) => task.id,
      (left, right) => left.position - right.position,
    ),
    members: changed(
      base?.members ?? [],
      frame.members,
      (member) => member.handle,
      (left, right) => left.joinedAt.localeCompare(right.joinedAt),
      frame.gone,
    ),
    posts: numbered(base?.posts ?? [], frame.posts),
    moments: numbered(base?.moments ?? [], frame.moments),
  };
}

/** Newest first. */
export function applyLiveSwarmListFrame(
  swarms: ReadonlyArray<LiveSwarm> | null,
  frame: LiveSwarmListFrame,
): ReadonlyArray<LiveSwarm> {
  return changed(
    frame.reset || swarms === null ? [] : swarms,
    frame.swarms,
    (swarm) => swarm.id,
    (left, right) => right.createdAt.localeCompare(left.createdAt),
    frame.removed,
  );
}
