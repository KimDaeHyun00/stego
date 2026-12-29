// Holds every live swarm: in memory while it is in use, written through to SQLite with each
// change. All writes go through `update`, one at a time for each swarm, so readers and watchers
// always see a whole step.
import {
  LiveSwarm,
  LiveSwarmError,
  type LiveSwarmFrame,
  LiveSwarmGroup,
  LiveSwarmId,
  type LiveSwarmListFrame,
  LiveSwarmMember,
  LiveSwarmMoment,
  type LiveSwarmNotice,
  LiveSwarmPost,
  type LiveSwarmPostKind,
  LiveSwarmTask,
  type LiveSwarmActivity,
  IsoDateTime,
  NonNegativeInt,
  type ThreadId,
} from "@stego-dev/contracts";
import * as KeyedLock from "@stego-dev/shared/KeyedLock";
import * as NodeSqliteClient from "@stego-dev/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import { isLive, postRefs, summarize } from "./liveSwarm.logic.ts";

export const StoredSwarm = Schema.Struct({
  ...LiveSwarm.fields,
  /** Hold the first team until the owner approved it. */
  approvePlan: Schema.Boolean,
  /** How often the lead was asked to go on since anyone last wrote anything. */
  nudges: NonNegativeInt,
  /** The last step forward: how many there were by then, after which post, and whether the lead was
   * told since that talk alone leads nowhere. */
  progress: Schema.Struct({
    steps: NonNegativeInt,
    seq: NonNegativeInt,
    warned: Schema.Boolean,
  }),
  /** How it ended before the owner wrote to it again, for as long as that led to no new work. */
  ended: Schema.NullOr(Schema.Struct({ outcome: LiveSwarm.fields.outcome, endedAt: IsoDateTime })),
});
export type StoredSwarm = typeof StoredSwarm.Type;

export const StoredMember = Schema.Struct({
  ...LiveSwarmMember.fields,
  /** Its first message once it starts. */
  brief: Schema.String,
  /** Posts up to this one are on their way; set before they go, so a crash sends the same again. */
  sendingSeq: Schema.NullOr(NonNegativeInt),
  /** Posts up to this one could not be handed over. A newer one, or a retry, brings them along. */
  refusedSeq: NonNegativeInt,
  /** When others hear of its usage limit, unless another account took it over by then. */
  limitNoticeAt: Schema.NullOr(IsoDateTime),
  /** Its last turn was cut short, so it goes on even when nothing new was posted. */
  cutOff: Schema.Boolean,
  /** How often it went on by itself after a failure since its last good turn. */
  retries: NonNegativeInt,
  /** The number of its last turn already accounted for. */
  settledRun: NonNegativeInt,
  /** The end of its last turn, held back while work it left running can still wake it. */
  unsaid: Schema.NullOr(Schema.String),
  /** Whoever wrote it a post after this one gets the words that end its turn. */
  answeredSeq: NonNegativeInt,
  /** The lead has heard the end of all it asked for up to this post. */
  reportedSeq: NonNegativeInt,
});
export type StoredMember = typeof StoredMember.Type;

export interface SwarmState {
  /** New each time the swarm is read from disk, so a watcher's older row numbers do not count. */
  readonly epoch: number;
  readonly rev: number;
  readonly swarm: StoredSwarm;
  readonly groups: ReadonlyMap<string, LiveSwarmGroup>;
  readonly tasks: ReadonlyMap<string, LiveSwarmTask>;
  readonly members: ReadonlyMap<string, StoredMember>;
  readonly posts: ReadonlyArray<LiveSwarmPost>;
  readonly moments: ReadonlyArray<LiveSwarmMoment>;
  /** Which revision last changed each group, task and member, by kind and id. */
  readonly revs: ReadonlyMap<string, number>;
}

type RowKind = "group" | "task" | "member" | "post" | "moment";

const StoredSwarmJson = Schema.fromJsonString(StoredSwarm);
const encodeSwarm = Schema.encodeEffect(StoredSwarmJson);
const decodeSwarm = Schema.decodeUnknownEffect(StoredSwarmJson);
const encodeGroup = Schema.encodeEffect(Schema.fromJsonString(LiveSwarmGroup));
const encodeTask = Schema.encodeEffect(Schema.fromJsonString(LiveSwarmTask));
const encodeMember = Schema.encodeEffect(Schema.fromJsonString(StoredMember));
const encodePost = Schema.encodeEffect(Schema.fromJsonString(LiveSwarmPost));
const encodeMoment = Schema.encodeEffect(Schema.fromJsonString(LiveSwarmMoment));
const decodeGroup = Schema.decodeUnknownEffect(Schema.fromJsonString(LiveSwarmGroup));
const decodeTask = Schema.decodeUnknownEffect(Schema.fromJsonString(LiveSwarmTask));
const decodeMember = Schema.decodeUnknownEffect(Schema.fromJsonString(StoredMember));
const decodePost = Schema.decodeUnknownEffect(Schema.fromJsonString(LiveSwarmPost));
const decodeMoment = Schema.decodeUnknownEffect(Schema.fromJsonString(LiveSwarmMoment));

/** A burst of changes goes out as one frame. */
const FRAME_DELAY = "60 millis";
/** A long board arrives newest first, in frames a slow connection can take. */
const POSTS_PER_FRAME = 200;
/** Finished swarms kept in memory after someone looked at them. */
const MAX_FINISHED_IN_MEMORY = 12;
/** What the list keeps offering; older ones stay on disk. */
const MAX_LISTED = 200;

export const isFinished = (swarm: Pick<LiveSwarm, "status">) =>
  swarm.status === "done" || swarm.status === "failed";

/** One change of a swarm. Reads show what this change already did; nothing is kept if it fails. */
export class SwarmDraft {
  readonly now: string;
  readonly #base: SwarmState;
  #swarm: StoredSwarm;
  readonly #groups = new Map<string, LiveSwarmGroup>();
  readonly #tasks = new Map<string, LiveSwarmTask>();
  readonly #members = new Map<string, StoredMember | null>();
  /** Members of which only the activity changed: shown at once, and not worth a write. */
  readonly #passing = new Set<string>();
  readonly #posts: Array<LiveSwarmPost> = [];
  readonly #moments: Array<LiveSwarmMoment> = [];

  constructor(base: SwarmState, now: string) {
    this.#base = base;
    this.#swarm = base.swarm;
    this.now = now;
  }

  get swarm(): StoredSwarm {
    return this.#swarm;
  }
  get groups(): ReadonlyArray<LiveSwarmGroup> {
    return [...new Map([...this.#base.groups, ...this.#groups]).values()];
  }
  get tasks(): ReadonlyArray<LiveSwarmTask> {
    return [...new Map([...this.#base.tasks, ...this.#tasks]).values()];
  }
  get members(): ReadonlyArray<StoredMember> {
    return [...new Map([...this.#base.members, ...this.#members]).values()].filter(
      (member) => member !== null,
    );
  }
  get posts(): ReadonlyArray<LiveSwarmPost> {
    return this.#posts.length === 0 ? this.#base.posts : [...this.#base.posts, ...this.#posts];
  }

  member(handle: string): StoredMember | undefined {
    const changed = this.#members.get(handle);
    return changed === undefined ? this.#base.members.get(handle) : (changed ?? undefined);
  }
  task(id: string): LiveSwarmTask | undefined {
    return this.#tasks.get(id) ?? this.#base.tasks.get(id);
  }
  group(id: string): LiveSwarmGroup | undefined {
    return this.#groups.get(id) ?? this.#base.groups.get(id);
  }

  setSwarm(patch: Partial<StoredSwarm>) {
    const before = this.#swarm;
    this.#swarm = { ...before, ...patch };
    if (this.#swarm.status !== before.status)
      this.#moment("swarm", this.#swarm.id, this.#swarm.status);
  }

  setGroup(group: LiveSwarmGroup) {
    this.#groups.set(group.id, group);
  }

  setTask(task: LiveSwarmTask) {
    const before = this.task(task.id);
    this.#tasks.set(task.id, task);
    if (before?.state !== task.state) this.#moment("task", task.id, task.state);
  }

  addMember(member: StoredMember) {
    this.#passing.delete(member.handle);
    this.#members.set(member.handle, member);
    this.#moment("member", member.handle, member.state);
  }

  setMember(handle: string, patch: Partial<StoredMember>) {
    const before = this.member(handle);
    if (before === undefined) return;
    this.#passing.delete(handle);
    const moved = patch.state !== undefined && patch.state !== before.state;
    this.#members.set(handle, {
      ...before,
      ...patch,
      ...(moved ? { stateSince: this.now } : {}),
    });
    if (moved && patch.state !== undefined) this.#moment("member", handle, patch.state);
  }

  setActivity(handle: string, activity: LiveSwarmActivity | null) {
    const before = this.member(handle);
    if (before === undefined) return;
    if (!this.#members.has(handle)) this.#passing.add(handle);
    this.#members.set(handle, { ...before, activity });
  }

  /** Only for a member that never started: everyone else retires and stays in the history. */
  removeMember(handle: string) {
    this.#passing.delete(handle);
    this.#members.set(handle, null);
  }

  post(input: {
    readonly from: string | null;
    readonly to: ReadonlyArray<string>;
    readonly kind: LiveSwarmPostKind;
    readonly body: string;
    readonly taskId?: string | null;
    readonly notice?: LiveSwarmNotice;
  }): LiveSwarmPost {
    const seq = this.#base.posts.length + this.#posts.length + 1;
    const post: LiveSwarmPost = {
      seq,
      from: input.from,
      to: [...input.to],
      kind: input.kind,
      body: input.body,
      refs: postRefs(input.body, seq),
      taskId: input.taskId ?? null,
      ...(input.notice === undefined ? {} : { notice: input.notice }),
      createdAt: this.now,
    };
    this.#posts.push(post);
    const author = input.from === null ? undefined : this.member(input.from);
    if (author !== undefined)
      this.setMember(author.handle, { lastPostSeq: seq, postCount: author.postCount + 1 });
    return post;
  }

  #moment(subject: LiveSwarmMoment["subject"], id: string, state: string) {
    this.#moments.push({
      seq: this.#base.moments.length + this.#moments.length + 1,
      at: this.now,
      subject,
      id,
      state,
    });
  }

  /** The next state with the rows to write, or null when nothing changed. */
  commit() {
    const rows: Array<{
      readonly kind: RowKind;
      readonly id: string;
      readonly json: Effect.Effect<string, Schema.SchemaError> | null;
    }> = [
      ...[...this.#groups.values()].map((group) => ({
        kind: "group" as const,
        id: group.id,
        json: encodeGroup(group),
      })),
      ...[...this.#tasks.values()].map((task) => ({
        kind: "task" as const,
        id: task.id,
        json: encodeTask(task),
      })),
      ...[...this.#members]
        .filter(([handle]) => !this.#passing.has(handle))
        .map(([handle, member]) => ({
          kind: "member" as const,
          id: handle,
          json: member === null ? null : encodeMember(member),
        })),
      ...this.#posts.map((post) => ({
        kind: "post" as const,
        id: String(post.seq),
        json: encodePost(post),
      })),
      ...this.#moments.map((moment) => ({
        kind: "moment" as const,
        id: String(moment.seq),
        json: encodeMoment(moment),
      })),
    ];
    if (rows.length === 0 && this.#passing.size === 0 && this.#swarm === this.#base.swarm)
      return null;
    const rev = this.#base.rev + 1;
    const revs = new Map(this.#base.revs);
    for (const row of rows) {
      if (row.kind !== "post" && row.kind !== "moment") revs.set(`${row.kind}:${row.id}`, rev);
    }
    for (const handle of this.#passing) revs.set(`member:${handle}`, rev);
    const state: SwarmState = {
      epoch: this.#base.epoch,
      rev,
      swarm: this.#swarm,
      groups: new Map([...this.#base.groups, ...this.#groups]),
      tasks: new Map([...this.#base.tasks, ...this.#tasks]),
      members: new Map(this.members.map((member) => [member.handle, member])),
      posts: this.posts,
      moments:
        this.#moments.length === 0 ? this.#base.moments : [...this.#base.moments, ...this.#moments],
      revs,
    };
    return {
      state: { ...state, swarm: summarize(state, this.#base.swarm, this.now) },
      rows,
    };
  }
}

const storeError = (message: string, input?: { swarmId?: LiveSwarmId; cause?: unknown }) =>
  new LiveSwarmError({
    message,
    ...(input?.swarmId === undefined ? {} : { swarmId: input.swarmId }),
    ...(input?.cause === undefined ? {} : { cause: input.cause }),
  });

export const publicSwarm = ({
  approvePlan: _approvePlan,
  nudges: _nudges,
  progress: _progress,
  ended: _ended,
  ...swarm
}: StoredSwarm) => swarm satisfies LiveSwarm;

const publicMember = ({
  brief: _brief,
  sendingSeq: _sendingSeq,
  refusedSeq: _refusedSeq,
  limitNoticeAt: _limitNoticeAt,
  cutOff: _cutOff,
  retries: _retries,
  settledRun: _settledRun,
  unsaid: _unsaid,
  answeredSeq: _answeredSeq,
  reportedSeq: _reportedSeq,
  ...member
}: StoredMember) => member satisfies LiveSwarmMember;

export class LiveSwarmStore extends Context.Service<
  LiveSwarmStore,
  {
    readonly get: (swarmId: LiveSwarmId) => Effect.Effect<SwarmState, LiveSwarmError>;
    /** Every swarm on record, newest first. */
    readonly list: Effect.Effect<ReadonlyArray<StoredSwarm>, LiveSwarmError>;
    /** False when a swarm with this id exists already, which then stays as it is. */
    readonly create: (
      swarm: StoredSwarm,
      first: (draft: SwarmDraft) => void,
    ) => Effect.Effect<boolean, LiveSwarmError>;
    readonly update: <A, E, R>(
      swarmId: LiveSwarmId,
      edit: (draft: SwarmDraft) => Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E | LiveSwarmError, R>;
    readonly remove: (swarmId: LiveSwarmId) => Effect.Effect<void, LiveSwarmError>;
    /** Whether one of these threads is a member's who may be needed again any moment. */
    readonly mayNeed: (threadIds: ReadonlySet<ThreadId>) => Effect.Effect<boolean, LiveSwarmError>;
    readonly watch: (swarmId: LiveSwarmId) => Stream.Stream<LiveSwarmFrame, LiveSwarmError>;
    readonly watchList: Stream.Stream<LiveSwarmListFrame, LiveSwarmError>;
  }
>()("stego/swarm/LiveSwarmStore") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const locks = yield* KeyedLock.make<LiveSwarmId>();
  // Says only that something changed: a watcher compares revisions, so one waiting pulse is enough.
  const pulses = yield* PubSub.sliding<void>(1);
  const states = new Map<LiveSwarmId, SwarmState>();
  let epochs = 0;
  let listRev = 0;
  let listed: Map<LiveSwarmId, { readonly rev: number; readonly swarm: StoredSwarm }> | undefined;
  const removed: Array<{ readonly rev: number; readonly id: LiveSwarmId }> = [];

  const isoNow = Effect.map(DateTime.now, (now) => DateTime.formatIso(DateTime.toUtc(now)));
  const pulse = PubSub.publish(pulses, undefined);

  /** A row a newer or broken build wrote is left out instead of taking the whole swarm with it. */
  const readable = <A>(
    swarmId: LiveSwarmId,
    kind: string,
    decoded: Effect.Effect<A, Schema.SchemaError>,
  ) =>
    decoded.pipe(
      Effect.asSome,
      Effect.catch((cause) =>
        Effect.logWarning("A live swarm row could not be read", { swarmId, kind, cause }).pipe(
          Effect.as(Option.none<A>()),
        ),
      ),
    );

  const swarms = Effect.gen(function* () {
    if (listed !== undefined) return listed;
    const rows = yield* sql<{ readonly swarm_id: string; readonly payload_json: string }>`
      SELECT swarm_id, payload_json FROM live_swarms ORDER BY created_at ASC
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => storeError("Could not load the swarms.", { cause })),
    );
    const read = new Map<LiveSwarmId, { readonly rev: number; readonly swarm: StoredSwarm }>();
    for (const row of rows) {
      const id = LiveSwarmId.make(row.swarm_id);
      const swarm = yield* readable(id, "swarm", decodeSwarm(row.payload_json));
      if (Option.isSome(swarm)) read.set(id, { rev: 0, swarm: swarm.value });
    }
    listed ??= read;
    return listed;
  });

  const forgetFinished = () => {
    const finished = [...states.values()].filter((state) => isFinished(state.swarm));
    for (const state of finished.slice(0, Math.max(0, finished.length - MAX_FINISHED_IN_MEMORY)))
      states.delete(state.swarm.id);
  };

  const get = Effect.fn("LiveSwarmStore.get")(function* (swarmId: LiveSwarmId) {
    const held = states.get(swarmId);
    if (held !== undefined) return held;
    const swarm = (yield* swarms).get(swarmId)?.swarm;
    if (swarm === undefined) return yield* storeError("This swarm no longer exists.", { swarmId });
    const rows = yield* sql<{ readonly kind: string; readonly payload_json: string }>`
      SELECT kind, payload_json FROM live_swarm_rows WHERE swarm_id = ${swarmId}
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => storeError("Could not load the swarm.", { swarmId, cause })),
    );
    const groups = new Map<string, LiveSwarmGroup>();
    const tasks = new Map<string, LiveSwarmTask>();
    const members = new Map<string, StoredMember>();
    const posts: Array<LiveSwarmPost> = [];
    const moments: Array<LiveSwarmMoment> = [];
    for (const { kind, payload_json } of rows) {
      yield* readable(
        swarmId,
        kind,
        kind === "group"
          ? Effect.map(decodeGroup(payload_json), (row) => void groups.set(row.id, row))
          : kind === "task"
            ? Effect.map(decodeTask(payload_json), (row) => void tasks.set(row.id, row))
            : kind === "member"
              ? Effect.map(decodeMember(payload_json), (row) => void members.set(row.handle, row))
              : kind === "post"
                ? Effect.map(decodePost(payload_json), (row) => void posts.push(row))
                : Effect.map(decodeMoment(payload_json), (row) => void moments.push(row)),
      );
    }
    // Another reader may have been faster, and an update may have moved its state on since.
    const raced = states.get(swarmId);
    if (raced !== undefined) return raced;
    epochs += 1;
    const byKey = <Row extends { readonly position?: number; readonly joinedAt?: string }>(
      map: Map<string, Row>,
      order: (left: Row, right: Row) => number,
    ) => new Map([...map].toSorted(([, left], [, right]) => order(left, right)));
    const state: SwarmState = {
      epoch: epochs,
      rev: 1,
      swarm,
      groups: byKey(groups, (left, right) => left.position - right.position),
      tasks: byKey(tasks, (left, right) => left.position - right.position),
      members: byKey(members, (left, right) => left.joinedAt.localeCompare(right.joinedAt)),
      posts: posts.toSorted((left, right) => left.seq - right.seq),
      moments: moments.toSorted((left, right) => left.seq - right.seq),
      revs: new Map(),
    };
    states.set(swarmId, state);
    forgetFinished();
    return state;
  });

  const keep = (state: SwarmState, before: StoredSwarm | undefined) => {
    const { swarm } = state;
    states.delete(swarm.id);
    states.set(swarm.id, state);
    // `updatedAt` moves only with something the list shows, so a member's activity stays off it.
    if (before?.updatedAt !== swarm.updatedAt || before === undefined) {
      listRev += 1;
      listed?.set(swarm.id, { rev: listRev, swarm });
    } else {
      const entry = listed?.get(swarm.id);
      if (entry !== undefined) listed?.set(swarm.id, { ...entry, swarm });
    }
  };

  const save = Effect.fn("LiveSwarmStore.save")(
    function* (
      state: SwarmState,
      rows: NonNullable<ReturnType<SwarmDraft["commit"]>>["rows"],
      before: StoredSwarm | undefined,
    ) {
      const { swarm } = state;
      if (rows.length === 0 && swarm === before) {
        keep(state, before);
        return yield* pulse;
      }
      const swarmJson = yield* encodeSwarm(swarm);
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`
            INSERT INTO live_swarms (swarm_id, bot_id, status, payload_json, created_at)
            VALUES (${swarm.id}, ${swarm.botId}, ${swarm.status}, ${swarmJson}, ${swarm.createdAt})
            ON CONFLICT (swarm_id) DO UPDATE
            SET status = excluded.status, payload_json = excluded.payload_json
          `;
          for (const row of rows) {
            if (row.json === null) {
              yield* sql`
                DELETE FROM live_swarm_rows
                WHERE swarm_id = ${swarm.id} AND kind = ${row.kind} AND row_id = ${row.id}
              `;
              continue;
            }
            yield* sql`
              INSERT INTO live_swarm_rows (swarm_id, kind, row_id, payload_json)
              VALUES (${swarm.id}, ${row.kind}, ${row.id}, ${yield* row.json})
              ON CONFLICT (swarm_id, kind, row_id) DO UPDATE
              SET payload_json = excluded.payload_json
            `;
          }
        }),
      );
      keep(state, before);
      yield* pulse;
    },
    (effect, state) =>
      effect.pipe(
        Effect.mapError((cause) =>
          storeError("Could not save the swarm.", { swarmId: state.swarm.id, cause }),
        ),
        Effect.uninterruptible,
      ),
  );

  const create: LiveSwarmStore["Service"]["create"] = Effect.fn("LiveSwarmStore.create")(
    (swarm, first) =>
      locks.withLock(
        swarm.id,
        Effect.gen(function* () {
          if ((yield* swarms).has(swarm.id)) return false;
          epochs += 1;
          const draft = new SwarmDraft(
            {
              epoch: epochs,
              rev: 0,
              swarm,
              groups: new Map(),
              tasks: new Map(),
              members: new Map(),
              posts: [],
              moments: [],
              revs: new Map(),
            },
            swarm.createdAt,
          );
          draft.setSwarm({});
          first(draft);
          const next = draft.commit();
          if (next !== null) yield* save(next.state, next.rows, undefined);
          return true;
        }),
      ),
  );

  const update: LiveSwarmStore["Service"]["update"] = (swarmId, edit) =>
    locks.withLock(
      swarmId,
      Effect.gen(function* () {
        const state = yield* get(swarmId);
        const draft = new SwarmDraft(state, yield* isoNow);
        const result = yield* edit(draft);
        const next = draft.commit();
        if (next !== null) yield* save(next.state, next.rows, state.swarm);
        return result;
      }),
    );

  const remove: LiveSwarmStore["Service"]["remove"] = Effect.fn("LiveSwarmStore.remove")(
    (swarmId) =>
      locks.withLock(
        swarmId,
        Effect.gen(function* () {
          const known = yield* swarms;
          yield* sql
            .withTransaction(
              Effect.gen(function* () {
                yield* sql`DELETE FROM live_swarm_rows WHERE swarm_id = ${swarmId}`;
                yield* sql`DELETE FROM live_swarms WHERE swarm_id = ${swarmId}`;
                yield* sql`DELETE FROM work_link_sources WHERE swarm_id = ${swarmId}`;
                yield* sql`DELETE FROM work_notes WHERE swarm_id = ${swarmId}`;
              }),
            )
            .pipe(
              Effect.mapError((cause) =>
                storeError("Could not delete the swarm.", { swarmId, cause }),
              ),
            );
          states.delete(swarmId);
          known.delete(swarmId);
          listRev += 1;
          removed.push({ rev: listRev, id: swarmId });
          yield* pulse;
        }).pipe(Effect.uninterruptible),
      ),
  );

  const mayNeed: LiveSwarmStore["Service"]["mayNeed"] = Effect.fn("LiveSwarmStore.mayNeed")(
    function* (threadIds) {
      for (const { swarm } of (yield* swarms).values()) {
        if (!isLive(swarm)) continue;
        for (const { state, threadId } of (yield* get(swarm.id)).members.values())
          if (threadId !== null && state !== "retired" && threadIds.has(threadId)) return true;
      }
      return false;
    },
  );

  /** Frames for as long as someone watches: `next` returns nothing when nothing changed for them. */
  const frames = <Frame>(next: Effect.Effect<ReadonlyArray<Frame>, LiveSwarmError>) =>
    Stream.unwrap(
      Effect.map(PubSub.subscribe(pulses), (changes) =>
        Stream.concat(
          Stream.fromIterableEffect(next),
          Stream.fromSubscription(changes).pipe(
            Stream.mapEffect(() => Effect.andThen(Effect.sleep(FRAME_DELAY), next)),
            Stream.flatMap((batch) => Stream.fromIterable(batch)),
          ),
        ),
      ),
    );

  const watch: LiveSwarmStore["Service"]["watch"] = (swarmId) =>
    Stream.suspend(() => {
      let seen = { epoch: 0, rev: 0, post: 0, moment: 0 };
      return frames(
        Effect.map(get(swarmId), (state) => {
          if (state.epoch === seen.epoch && state.rev === seen.rev) return [];
          const reset = state.epoch !== seen.epoch;
          const since = reset ? { rev: 0, post: 0, moment: 0 } : seen;
          const changed = <Row>(kind: RowKind, rows: ReadonlyMap<string, Row>) =>
            [...rows]
              .filter(([id]) => reset || (state.revs.get(`${kind}:${id}`) ?? 0) > since.rev)
              .map(([, row]) => row);
          const posts = state.posts.slice(since.post);
          const frame: LiveSwarmFrame = {
            reset,
            swarm: publicSwarm(state.swarm),
            groups: changed("group", state.groups),
            tasks: changed("task", state.tasks),
            members: changed("member", state.members).map(publicMember),
            gone: reset
              ? []
              : [...state.revs].flatMap(([key, rev]) => {
                  const handle = key.startsWith("member:") ? key.slice("member:".length) : null;
                  return handle === null || rev <= since.rev || state.members.has(handle)
                    ? []
                    : [handle];
                }),
            posts: posts.slice(-POSTS_PER_FRAME),
            moments: state.moments.slice(since.moment),
          };
          seen = {
            epoch: state.epoch,
            rev: state.rev,
            post: state.posts.length,
            moment: state.moments.length,
          };
          const older: Array<LiveSwarmFrame> = [];
          for (let end = posts.length - POSTS_PER_FRAME; end > 0; end -= POSTS_PER_FRAME) {
            older.push({
              reset: false,
              swarm: frame.swarm,
              groups: [],
              tasks: [],
              members: [],
              gone: [],
              posts: posts.slice(Math.max(0, end - POSTS_PER_FRAME), end),
              moments: [],
            });
          }
          return [frame, ...older];
        }),
      );
    });

  const watchList: LiveSwarmStore["Service"]["watchList"] = Stream.suspend(() => {
    let seen = -1;
    return frames(
      Effect.map(swarms, (known): ReadonlyArray<LiveSwarmListFrame> => {
        if (seen === listRev) return [];
        const since = seen;
        seen = listRev;
        const rows = [...known.values()].slice(-MAX_LISTED).filter((entry) => entry.rev > since);
        return [
          {
            reset: since === -1,
            swarms: rows.map((entry) => publicSwarm(entry.swarm)),
            removed: removed.filter((entry) => entry.rev > since).map((entry) => entry.id),
          },
        ];
      }),
    );
  });

  return LiveSwarmStore.of({
    get,
    list: Effect.map(swarms, (known) =>
      [...known.values()].map((entry) => entry.swarm).toReversed(),
    ),
    create,
    update,
    remove,
    mayNeed,
    watch,
    watchList,
  });
});

export const layer: Layer.Layer<LiveSwarmStore, never, SqlClient.SqlClient> = Layer.effect(
  LiveSwarmStore,
  make,
);
