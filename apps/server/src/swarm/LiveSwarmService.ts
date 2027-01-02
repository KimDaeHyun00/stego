// Runs live swarms: starts members, delivers the board, follows every member's thread, and works
// out from the state alone whose turn it is. What gets done is up to the lead and its members.
import {
  type Bot,
  BotTaskId,
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  isOrchestrationV2WorkActive,
  LIVE_SWARM_LEAD,
  LIVE_SWARM_MAX_WORKING_DEFAULT,
  LIVE_SWARM_OWNER,
  LIVE_SWARM_POST_MAX_LENGTH,
  type LiveSwarm,
  type LiveSwarmActivity,
  type LiveSwarmControlInput,
  LiveSwarmError,
  LiveSwarmId,
  type LiveSwarmMemberControlInput,
  type LiveSwarmNotice,
  type LiveSwarmPost,
  type LiveSwarmStartInput,
  type LiveSwarmTask,
  type LiveSwarmTaskState,
  type LiveSwarmThreadMember,
  MessageId,
  type ModelSelection,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
  orchestrationV2RunWorkStartedAt,
  type ProjectId,
  type RunId,
  type ThreadId,
} from "@stego-dev/contracts";
import {
  SUBAGENT_RESULT_TURN_ITEM_TYPES,
  subagentResultForRun,
} from "@stego-dev/provider-core/server/subagentProjection";
import * as HostProcess from "@stego-dev/shared/HostProcess";
import { modelSelectionsEqual } from "@stego-dev/shared/model";
import * as NodeSqliteClient from "@stego-dev/shared/nodeSqliteClient";
import {
  backgroundWorkHoldsCompletion,
  monitorHoldsWakeCompletion,
} from "@stego-dev/shared/orchestrationV2PendingBackgroundWork";
import { latestRootProviderFailure } from "@stego-dev/shared/orchestrationV2ThreadError";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { resolveAttachmentPath } from "../attachmentStore.ts";
import * as BotKnowledge from "../bots/BotKnowledge.ts";
import { resolveBotModelSelection } from "../bots/botModelSelection.ts";
import { botProse } from "../bots/botProse.ts";
import * as BotService from "../bots/BotService.ts";
import * as BotTaskInputs from "../bots/BotTaskInputs.ts";
import * as ServerConfig from "../config.ts";
import { readHostPressure, waitForHostPressureClear } from "../harness/HostPressure.ts";
import * as AttachmentClaims from "../orchestration-v2/AttachmentClaims.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import type * as DocumentText from "../provider/DocumentText.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AppliedWorkRules from "../workRules/AppliedWorkRules.ts";
import {
  activityOf,
  freeFace,
  idleTalk,
  answersTo,
  excerpt,
  isActive,
  isKnownToRest,
  isLive,
  nextMoves,
  numberedHandles,
  openQuestion,
  overheardByLead,
  pathsMeet,
  resolveRecipients,
  toHandle,
  unreadBy,
  workspacePath,
} from "./liveSwarm.logic.ts";
import * as LiveSwarmStore from "./LiveSwarmStore.ts";
import type { StoredMember, StoredSwarm, SwarmDraft, SwarmState } from "./LiveSwarmStore.ts";
import {
  boardMessage,
  leadInstructions,
  memberInstructions,
  noticeText,
  quietMessage,
  type SwarmChoice,
} from "./liveSwarmWords.ts";

/** Posts written in one go reach a member in one message. */
const SETTLE_DELAY = "120 millis";
/** One turn's events come in bursts, and only the state after them counts. */
const REFRESH_DELAY = "30 millis";
/** What a member is doing this moment changes faster than anyone can read. */
const ACTIVITY_DELAY = "700 millis";
/** Starting an engine is the heaviest thing a swarm does to the computer. */
const STARTS_AT_ONCE = 3;
/** An engine that takes longer to come up no longer keeps the next one waiting. */
const START_SHARE = "10 seconds";
const LIVE_SESSION_STATUSES: ReadonlySet<string> = new Set(["ready", "running", "waiting"]);
const MAX_MEMBERS = 32;
const MAX_FILES_PER_MEMBER = 200;
const TITLE_LENGTH = 80;
const LAST_WORDS_LENGTH = 4_000;
/** A failure that may pass gets this many more tries, each after a longer pause. */
const RETRY_PAUSES_MS = [5_000, 30_000];
/** A turn nobody asked to stop, as after a restart, goes on after this. */
const CUT_OFF_PAUSE_MS = 5_000;
/** The server's own recovery resumes a thread or moves it to a new account first. */
const RESUME_GRACE_MS = 5_000;
/** Moving to another account takes this long at most, and then nobody has to know of the limit. */
const MOVE_ACCOUNT_MS = 10_000;
/** After a longer break the owner decides whether a swarm still goes on. */
const STALE_AFTER_MS = 12 * 60 * 60 * 1_000;
const CONVERSATION_WINDOW_MS = 2 * 60 * 60 * 1_000;
const CONVERSATION_EXCHANGES = 6;
const CONVERSATION_LINE_LENGTH = 700;
const MAX_REMEMBERED_POSTS = 500;

const QUIET_MARKER = /<quiet\s*\/?>/giu;

export interface SwarmMemberRequest {
  readonly name: string;
  /** Several members with the same brief, numbered. */
  readonly count?: number | undefined;
  readonly role: string;
  readonly brief: string;
  readonly group?: string | undefined;
  readonly paths?: ReadonlyArray<string> | undefined;
  /** Set only when the lead named a model. */
  readonly modelSelection?: ModelSelection | undefined;
  readonly bot?: string | undefined;
  readonly tasks?: ReadonlyArray<string> | undefined;
}

export interface SwarmTaskRequest {
  readonly id?: string | undefined;
  readonly title?: string | undefined;
  readonly group?: string | undefined;
  readonly owner?: string | null | undefined;
  readonly state?: LiveSwarmTaskState | undefined;
  readonly note?: string | undefined;
  readonly waitingOn?: ReadonlyArray<string> | undefined;
}

export interface SwarmPlanRequest {
  readonly title?: string | undefined;
  readonly summary?: string | undefined;
  readonly groups?:
    | ReadonlyArray<{ readonly name: string; readonly about?: string | undefined }>
    | undefined;
  readonly tasks?: ReadonlyArray<SwarmTaskRequest> | undefined;
}

export class LiveSwarmService extends Context.Service<
  LiveSwarmService,
  {
    readonly start: (
      input: LiveSwarmStartInput & {
        /** The master wrote the goal itself, so it says everything the lead has to know. */
        readonly byBot?: true;
      },
    ) => Effect.Effect<LiveSwarm, LiveSwarmError, DocumentText.DocumentText>;
    readonly post: (input: {
      readonly swarmId: LiveSwarmId;
      /** A member's handle, or the owner. */
      readonly from: string;
      readonly to: ReadonlyArray<string>;
      readonly body: string;
      readonly kind?: "message" | "question" | undefined;
      readonly taskId?: string | undefined;
      /** The same key writes only once. */
      readonly key: string;
    }) => Effect.Effect<LiveSwarmPost, LiveSwarmError>;
    readonly control: (input: LiveSwarmControlInput) => Effect.Effect<void, LiveSwarmError>;
    readonly controlMember: (
      input: LiveSwarmMemberControlInput,
      by: "owner" | "lead",
    ) => Effect.Effect<void, LiveSwarmError>;
    readonly plan: (
      swarmId: LiveSwarmId,
      input: SwarmPlanRequest,
    ) => Effect.Effect<ReadonlyArray<LiveSwarmTask>, LiveSwarmError>;
    readonly addMembers: (
      swarmId: LiveSwarmId,
      requests: ReadonlyArray<SwarmMemberRequest>,
    ) => Effect.Effect<
      { readonly added: ReadonlyArray<string>; readonly warnings: ReadonlyArray<string> },
      LiveSwarmError
    >;
    /** The selection behind a model id of the lead's list. */
    readonly modelFor: (
      swarmId: LiveSwarmId,
      model: string,
    ) => Effect.Effect<ModelSelection, LiveSwarmError>;
    readonly setTask: (
      swarmId: LiveSwarmId,
      by: string,
      request: SwarmTaskRequest,
    ) => Effect.Effect<LiveSwarmTask, LiveSwarmError>;
    readonly finish: (
      swarmId: LiveSwarmId,
      input: {
        readonly report: string;
        readonly outcome: NonNullable<LiveSwarm["outcome"]>;
      },
    ) => Effect.Effect<void, LiveSwarmError>;
    /** Test hook: wait until nothing this service started is under way. */
    readonly drain: Effect.Effect<void>;
  }
>()("stego/swarm/LiveSwarmService") {}

const fail = (message: string, swarmId?: LiveSwarmId, cause?: unknown) =>
  new LiveSwarmError({
    message,
    ...(swarmId === undefined ? {} : { swarmId }),
    ...(cause === undefined ? {} : { cause }),
  });

const newMember = (
  input: Pick<
    StoredMember,
    | "handle"
    | "botId"
    | "name"
    | "role"
    | "avatarSeed"
    | "avatarHue"
    | "groupId"
    | "modelSelection"
    | "paths"
    | "brief"
    | "seenSeq"
  > & { readonly planned: boolean; readonly now: string },
): StoredMember => {
  const { planned, now, ...member } = input;
  return {
    ...member,
    threadId: null,
    state: planned ? "planned" : "starting",
    stateSince: now,
    failure: null,
    heldBy: planned ? null : "slot",
    resumesAt: null,
    activity: null,
    files: [],
    lastWords: null,
    lastPostSeq: null,
    postCount: 0,
    turnCount: 0,
    workedMs: 0,
    inputTokens: 0,
    outputTokens: 0,
    joinedAt: now,
    retiredAt: null,
    sendingSeq: null,
    refusedSeq: 0,
    limitNoticeAt: null,
    cutOff: false,
    retries: 0,
    settledRun: 0,
    unsaid: null,
    // What it is asked first is still to be answered.
    answeredSeq: Math.max(0, member.seenSeq - 1),
    reportedSeq: Math.max(0, member.seenSeq - 1),
  };
};

const notify = (draft: SwarmDraft, to: ReadonlyArray<string>, notice: LiveSwarmNotice) =>
  draft.post({ from: null, to, kind: "notice", body: noticeText(notice), notice });

/** Tells whoever has to act on what happened to a member: the lead, or the owner when it is the lead. */
const notifyAbout = (
  draft: SwarmDraft,
  handle: string,
  type: LiveSwarmNotice["type"],
  detail: string | null = null,
  until: string | null = null,
) =>
  notify(draft, [handle === LIVE_SWARM_LEAD ? LIVE_SWARM_OWNER : LIVE_SWARM_LEAD], {
    type,
    handles: [handle],
    detail,
    until,
  });

const laterThan = (now: string, ms: number) =>
  DateTime.formatIso(DateTime.makeUnsafe(Date.parse(now) + ms));

const openTasks = (tasks: ReadonlyArray<LiveSwarmTask>) =>
  tasks.filter((task) => task.state !== "done" && task.state !== "dropped");

/** Whether a member still has something to do in tasks of its own, or null when it owns none. */
const workLeft = (tasks: ReadonlyArray<LiveSwarmTask>, handle: string) => {
  const own = tasks.filter((task) => task.owner === handle);
  return own.length === 0 ? null : openTasks(own).some((task) => task.state !== "review");
};

const threadIdsOf = (members: Iterable<StoredMember>) =>
  [...members].flatMap((member) => (member.threadId === null ? [] : [member.threadId]));

const handleList = (members: ReadonlyArray<StoredMember>) =>
  members.map((member) => `@${member.handle}`).join(", ");

const requireLive = (draft: SwarmDraft) =>
  isLive(draft.swarm)
    ? Effect.void
    : Effect.fail(
        fail(
          draft.swarm.status === "stopped"
            ? "The owner paused this swarm. End your turn."
            : "This swarm has ended.",
          draft.swarm.id,
        ),
      );

/** A paused or finished swarm goes on where it was. */
const reopen = (draft: SwarmDraft) => {
  const { endedAt, outcome } = draft.swarm;
  draft.setSwarm({
    ...(endedAt === null ? {} : { ended: { endedAt, outcome } }),
    status: draft.members.some((member) => member.state === "planned")
      ? "awaiting_approval"
      : draft.members.length > 1
        ? "running"
        : "planning",
    outcome: null,
    endedAt: null,
    stalled: false,
    nudges: 0,
    // Whoever lets it go on gives it as much room as it had at first.
    progress: { ...draft.swarm.progress, seq: draft.posts.length, warned: false },
  });
};

const releaseTasks = (draft: SwarmDraft, handle: string) => {
  for (const task of openTasks(draft.tasks)) {
    if (task.owner !== handle) continue;
    draft.setTask({
      ...task,
      owner: null,
      state: task.state === "doing" ? "todo" : task.state,
      updatedAt: draft.now,
    });
  }
};

const retire = (draft: SwarmDraft, member: StoredMember) => {
  releaseTasks(draft, member.handle);
  if (member.state === "planned" || (member.state === "starting" && member.heldBy === "slot")) {
    draft.removeMember(member.handle);
    return;
  }
  draft.setMember(member.handle, {
    state: "retired",
    retiredAt: draft.now,
    activity: null,
    sendingSeq: null,
    limitNoticeAt: null,
    heldBy: null,
    cutOff: false,
    resumesAt: null,
  });
};

const ensureGroup = (draft: SwarmDraft, name: string, about?: string) => {
  const id = name.trim().toLowerCase();
  const known = draft.group(id);
  if (known === undefined)
    draft.setGroup({
      id,
      name: name.trim(),
      about: about?.trim() ?? "",
      position: draft.groups.length,
    });
  else if (about !== undefined && about.trim() !== known.about)
    draft.setGroup({ ...known, about: about.trim() });
  return id;
};

const putTask = Effect.fnUntraced(function* (
  draft: SwarmDraft,
  by: string,
  request: SwarmTaskRequest,
) {
  const wanted = request.id?.trim();
  const known =
    wanted === undefined
      ? undefined
      : draft.tasks.find((task) => task.id.toLowerCase() === wanted.toLowerCase());
  if (known === undefined && (request.title ?? "").trim() === "")
    return yield* fail(
      wanted === undefined
        ? "A new task needs a title."
        : `There is no task ${wanted}. Give it a title to add it.`,
      draft.swarm.id,
    );
  let number = draft.tasks.length + 1;
  while (draft.task(`T${number}`) !== undefined) number += 1;
  const owner =
    request.owner === undefined
      ? (known?.owner ?? null)
      : request.owner === null
        ? null
        : (draft.members.find(
            (member) =>
              member.handle.toLowerCase() ===
              request.owner?.trim().replace(/^@/u, "").toLowerCase(),
          )?.handle ?? toHandle(request.owner));
  const state = request.state ?? known?.state ?? "todo";
  const task: LiveSwarmTask = {
    id: known?.id ?? wanted ?? `T${number}`,
    title: request.title?.trim() || (known?.title ?? ""),
    groupId:
      request.group === undefined
        ? (known?.groupId ?? null)
        : request.group.trim() === ""
          ? null
          : ensureGroup(draft, request.group),
    owner,
    state,
    note: request.note === undefined ? (known?.note ?? null) : request.note.trim() || null,
    waitingOn:
      state === "done" || state === "dropped"
        ? []
        : (request.waitingOn ?? known?.waitingOn ?? []).map((name) =>
            name.trim().replace(/^@/u, ""),
          ),
    position: known?.position ?? draft.tasks.length,
    createdAt: known?.createdAt ?? draft.now,
    updatedAt: draft.now,
    doneAt: state === "done" ? (known?.doneAt ?? draft.now) : null,
  };
  draft.setTask(task);
  if (openTasks([task]).length > 0) draft.setSwarm({ ended: null });
  if (state === "done" || state === "dropped") {
    for (const waiting of draft.tasks) {
      if (!waiting.waitingOn.some((name) => name.toLowerCase() === task.id.toLowerCase())) continue;
      const waitingOn = waiting.waitingOn.filter(
        (name) => name.toLowerCase() !== task.id.toLowerCase(),
      );
      const free = waitingOn.length === 0;
      draft.setTask({
        ...waiting,
        waitingOn,
        state: free && waiting.state === "blocked" ? "todo" : waiting.state,
        updatedAt: draft.now,
      });
      const next = waiting.owner === null ? undefined : draft.member(waiting.owner);
      if (free && next !== undefined && next.handle !== by && next.state !== "retired")
        notify(draft, [next.handle], {
          type: "unblocked",
          handles: [next.handle],
          detail: waiting.id,
          until: null,
        });
    }
  }
  return task;
});

/** What a member's engine did since the last write, collected so a burst costs one write. */
interface LiveTrace {
  activity: LiveSwarmActivity | null;
  readonly files: Map<string, { additions: number; deletions: number }>;
  readonly counted: Set<string>;
  /** Whom its last post went to, while it has done nothing since. */
  postedTo: ReadonlyArray<string> | null;
}

const make = Effect.gen(function* () {
  const store = yield* LiveSwarmStore.LiveSwarmStore;
  const bots = yield* BotService.BotService;
  const knowledge = yield* BotKnowledge.BotKnowledge;
  const launcher = yield* ThreadLaunchService.ThreadLaunchService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const inputs = yield* BotTaskInputs.BotTaskInputStore;
  const projects = yield* ProjectService.ProjectService;
  const settings = yield* ServerSettings.ServerSettingsService;
  const workRules = yield* AppliedWorkRules.AppliedWorkRules;
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const platform = yield* HostProcess.Platform;
  const digest = yield* Digest.Digest;
  const random = yield* SecureRandom.SecureRandom;
  const sql = yield* SqlClient.SqlClient;
  const jobs = yield* FiberSet.make<void>();
  const starts = yield* Semaphore.make(STARTS_AT_ONCE);

  const followed = new Map<ThreadId, LiveSwarmThreadMember>();
  const traces = new Map<ThreadId, LiveTrace>();
  const roots = new Map<ProjectId, string | null>();
  const alarms = new Map<LiveSwarmId, number>();
  /** New members whose engine is coming up. */
  const openings = new Map<ThreadId, Deferred.Deferred<void>>();
  /** Turns already asked to stop, so each is asked once. */
  const halted = new Set<RunId>();
  /** Members the lead itself stopped, so it is not told of it. */
  const stoppedByLead = new Set<ThreadId>();
  const written = new Map<string, LiveSwarmPost>();

  const nowMs = Effect.map(DateTime.now, DateTime.toEpochMillis);
  const isoNow = Effect.map(DateTime.now, (now) => DateTime.formatIso(DateTime.toUtc(now)));
  const change = <A>(swarmId: LiveSwarmId, edit: (draft: SwarmDraft) => A) =>
    store.update(swarmId, (draft) => Effect.sync(() => edit(draft)));

  /** Not once the owner deleted it, while something it had asked for was still on its way. */
  const isOnRecord = (swarmId: LiveSwarmId) =>
    store.list.pipe(
      Effect.map((swarms) => swarms.some((swarm) => swarm.id === swarmId)),
      Effect.orElseSucceed(() => true),
    );

  const inBackground = <E>(what: string, swarmId: LiveSwarmId, job: Effect.Effect<unknown, E>) =>
    FiberSet.run(
      jobs,
      job.pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.void
            : Effect.logWarning(`live swarm ${what} failed`, { swarmId, cause }).pipe(
                Effect.when(isOnRecord(swarmId)),
              ),
        ),
        Effect.asVoid,
      ),
    ).pipe(Effect.asVoid);

  /** Does a job for a key once, a moment after the first of a burst of asks. */
  const soon = <Key>(
    what: string,
    delay: Duration.Input,
    swarmOf: (key: Key) => LiveSwarmId | undefined,
    job: (key: Key) => Effect.Effect<void, LiveSwarmError>,
  ) => {
    const asked = new Set<Key>();
    return (key: Key) =>
      Effect.suspend(() => {
        const swarmId = swarmOf(key);
        if (asked.has(key) || swarmId === undefined) return Effect.void;
        asked.add(key);
        return inBackground(
          what,
          swarmId,
          Effect.sleep(delay).pipe(
            Effect.ensuring(Effect.sync(() => asked.delete(key))),
            Effect.andThen(Effect.suspend(() => job(key))),
          ),
        );
      });
  };

  const traceOf = (threadId: ThreadId): LiveTrace => {
    const known = traces.get(threadId);
    if (known !== undefined) return known;
    const trace: LiveTrace = {
      activity: null,
      files: new Map(),
      counted: new Set(),
      postedTo: null,
    };
    traces.set(threadId, trace);
    return trace;
  };

  const rootOf = Effect.fnUntraced(function* (projectId: ProjectId) {
    const known = roots.get(projectId);
    if (known !== undefined) return known;
    const root = yield* projects.getById(projectId).pipe(
      Effect.map((project) => (Option.isSome(project) ? project.value.workspaceRoot : null)),
      Effect.orElseSucceed(() => null),
    );
    roots.set(projectId, root);
    return root;
  });

  const roster = bots.list().pipe(
    Effect.map((list) => list.bots.filter((bot) => bot.archivedAt === null)),
    Effect.mapError((cause) => fail("Could not load the bots.", undefined, cause)),
  );

  const homeOf = (bot: Bot) =>
    knowledge.open(bot).pipe(
      Effect.map((home) => ({ bot, ...home })),
      Effect.mapError((cause) => fail(`Could not open the home of ${bot.name}.`, undefined, cause)),
    );

  /** Stops the turns of these threads. What they end with comes back as an event. */
  const halt = Effect.fn("LiveSwarmService.halt")(function* (
    projectId: ProjectId,
    threadIds: ReadonlyArray<ThreadId>,
  ) {
    yield* Effect.forEach(
      threadIds,
      (threadId) =>
        random.uuidV4().pipe(
          Effect.flatMap((id) =>
            threads.interruptThread({
              projectId,
              threadId,
              commandId: CommandId.make(`swarm-stop:${id}`),
            }),
          ),
          Effect.catchCause((cause) =>
            Effect.logWarning("live swarm member could not be stopped", { threadId, cause }),
          ),
        ),
      { concurrency: 8, discard: true },
    );
  });

  /** Writes what a member's engine did lately into its row. */
  const applyTrace = (draft: SwarmDraft, threadId: ThreadId, handle: string) => {
    const trace = traces.get(threadId);
    const member = draft.member(handle);
    if (trace === undefined || member === undefined) return;
    if (trace.files.size > 0) {
      const files = new Map(member.files.map((file) => [file.path, file]));
      for (const [changed, count] of trace.files) {
        const before = files.get(changed);
        files.set(changed, {
          path: changed,
          additions: (before?.additions ?? 0) + count.additions,
          deletions: (before?.deletions ?? 0) + count.deletions,
        });
        const others = draft.members.filter(
          (other) =>
            other.handle !== handle &&
            other.state === "working" &&
            other.files.some((file) => file.path === changed),
        );
        const told = draft.posts.some(
          (post) => post.notice?.type === "same_file" && post.notice.detail === changed,
        );
        if (others.length > 0 && !told) {
          const handles = [...others.map((other) => other.handle), handle];
          notify(draft, [...handles, LIVE_SWARM_LEAD], {
            type: "same_file",
            handles,
            detail: changed,
            until: null,
          });
        }
      }
      trace.files.clear();
      draft.setMember(handle, { files: [...files.values()].slice(-MAX_FILES_PER_MEMBER) });
    }
    const { activity } = trace;
    if (
      member.state === "working" &&
      (member.activity?.kind !== activity?.kind || member.activity?.detail !== activity?.detail)
    )
      draft.setActivity(handle, activity);
  };

  const showActivity = soon(
    "activity",
    ACTIVITY_DELAY,
    (swarmId: LiveSwarmId) => swarmId,
    (swarmId) =>
      change(swarmId, (draft) => {
        for (const member of draft.members)
          if (member.threadId !== null) applyTrace(draft, member.threadId, member.handle);
      }),
  );

  const noteItem = Effect.fnUntraced(function* (
    swarmId: LiveSwarmId,
    threadId: ThreadId,
    item: OrchestrationV2TurnItem,
  ) {
    const root = yield* rootOf((yield* store.get(swarmId)).swarm.projectId);
    const activity = activityOf(item, root);
    if (activity === null) return;
    const trace = traceOf(threadId);
    if (activity.kind !== "thinking") trace.postedTo = null;
    if (item.type === "file_change" && item.status === "completed" && !trace.counted.has(item.id)) {
      trace.counted.add(item.id);
      const changed = [
        ...new Set((item.changes?.map((detail) => detail.path) ?? [item.fileName]).filter(Boolean)),
      ];
      for (const file of changed) {
        const name = workspacePath(file, root);
        const count = trace.files.get(name) ?? { additions: 0, deletions: 0 };
        // An item counts its lines for all its files together.
        if (changed.length === 1) {
          count.additions += item.additions ?? 0;
          count.deletions += item.deletions ?? 0;
        }
        trace.files.set(name, count);
      }
    }
    trace.activity = isOrchestrationV2WorkActive(item.status)
      ? activity
      : { kind: "thinking", detail: "" };
    yield* showActivity(swarmId);
  });

  /** Posts the words that ended a member's turn to whoever waits for them. */
  const speak = (draft: SwarmDraft, handle: string) => {
    const member = draft.member(handle);
    if (member === undefined || member.unsaid === null) return;
    const { tasks } = draft;
    const to = answersTo(draft.posts, member, (name) => workLeft(tasks, name) === false);
    // "I wait for the copy" is no report yet: the lead also hears how the member's tasks end.
    const reported = to.includes(LIVE_SWARM_LEAD) && workLeft(tasks, handle) !== true;
    draft.setMember(handle, {
      unsaid: null,
      answeredSeq: member.seenSeq,
      ...(reported ? { reportedSeq: member.seenSeq } : {}),
    });
    if (to.length === 0) return;
    // "I posted my report" after the report itself says nothing new.
    const postedTo = member.threadId === null ? null : traces.get(member.threadId)?.postedTo;
    if (postedTo != null && to.every((name) => postedTo.includes(name))) return;
    draft.post({
      from: handle,
      to,
      kind: handle === LIVE_SWARM_LEAD ? "message" : "report",
      body:
        member.unsaid.length <= LIVE_SWARM_POST_MAX_LENGTH
          ? member.unsaid
          : `${member.unsaid.slice(0, LIVE_SWARM_POST_MAX_LENGTH - 1).trimEnd()}…`,
    });
    draft.setSwarm({ nudges: 0, stalled: false });
  };

  /** Accounts for one ended turn: what it cost, what it said, and whether the member goes on. */
  const settle = Effect.fn("LiveSwarmService.settle")(function* (
    draft: SwarmDraft,
    handle: string,
    threadId: ThreadId,
    run: OrchestrationV2Run,
  ) {
    const member = draft.member(handle);
    if (member === undefined) return;
    const neverRan = run.status === "cancelled" && run.startedAt === null;
    if (neverRan) {
      draft.setMember(handle, { settledRun: run.ordinal });
      return;
    }
    const records = yield* threads
      .getThreadRecords(threadId, ["messages", "turnItems", "providerTurns"], {
        messageRoles: ["assistant"],
        messageRunIds: [run.id],
        turnItemRunId: run.id,
        turnItemTypes: [...SUBAGENT_RESULT_TURN_ITEM_TYPES, "run_interrupt_request"],
        providerTurnAttemptIds: run.activeAttemptId === null ? [] : [run.activeAttemptId],
      })
      .pipe(Effect.mapError((cause) => fail("Could not read a member's turn.", undefined, cause)));
    let inputTokens = 0;
    let outputTokens = 0;
    for (const turn of records.providerTurns) {
      inputTokens += turn.turnTokenUsage?.inputTokens ?? 0;
      outputTokens += turn.turnTokenUsage?.outputTokens ?? 0;
    }
    const workedMs =
      run.completedAt === null
        ? 0
        : Math.max(
            0,
            DateTime.toEpochMillis(run.completedAt) -
              DateTime.toEpochMillis(orchestrationV2RunWorkStartedAt(run)),
          );
    const result = subagentResultForRun(records, run);
    // What a failed turn ends with are its engine's words, not the member's.
    const text =
      run.status === "failed" ||
      run.status === "rolled_back" ||
      (result.messageId === null && result.turnItemId === null)
        ? null
        : botProse(result.text.replace(QUIET_MARKER, ""));
    draft.setMember(handle, {
      settledRun: run.ordinal,
      turnCount: member.turnCount + 1,
      workedMs: member.workedMs + workedMs,
      inputTokens: member.inputTokens + inputTokens,
      outputTokens: member.outputTokens + outputTokens,
      ...(text === null ? {} : { lastWords: text.slice(0, LAST_WORDS_LENGTH) }),
    });
    if (member.state === "retired") return;

    if (run.status === "failed") {
      const failure = latestRootProviderFailure(run, records.turnItems);
      const words = failure?.message ?? "The turn ended with an error.";
      const until = failure?.resetAt ?? null;
      if (failure?.class === "usage_limit") {
        const retries = workedMs < ProjectionStore.REFUSED_WITHIN_MS ? member.retries + 1 : 0;
        // Refused over and over, the end its provider names means nothing.
        const resumesAt = retries < ProjectionStore.MAX_REFUSALS_IN_A_ROW ? until : null;
        draft.setMember(handle, {
          state: "paused",
          failure: words,
          cutOff: resumesAt !== null,
          retries,
          resumesAt,
          limitNoticeAt: laterThan(draft.now, MOVE_ACCOUNT_MS),
        });
        return;
      }
      const pause = RETRY_PAUSES_MS[member.retries];
      const mayPass = failure?.retryable ?? failure?.class === "transport_error";
      if (mayPass && pause !== undefined) {
        draft.setMember(handle, {
          state: "failed",
          failure: words,
          cutOff: true,
          retries: member.retries + 1,
          resumesAt: laterThan(draft.now, pause),
        });
        return;
      }
      draft.setMember(handle, {
        state: "failed",
        failure: words,
        cutOff: false,
        retries: 0,
        resumesAt: null,
      });
      notifyAbout(draft, handle, "turn_failed", excerpt(words));
      if (handle === LIVE_SWARM_LEAD) draft.setSwarm({ stalled: true });
      return;
    }

    if (run.status === "completed" || run.status === "rolled_back") {
      draft.setMember(handle, {
        state: "waiting",
        failure: null,
        cutOff: false,
        retries: 0,
        resumesAt: null,
        ...(text === null ? {} : { unsaid: text }),
      });
      return;
    }

    const asked = records.turnItems.some(
      (item) =>
        item.type === "run_interrupt_request" &&
        item.runId === run.id &&
        item.status !== "cancelled",
    );
    // A paused swarm and a restart cut turns short that are meant to go on; the owner's stop is
    // meant to last until someone writes to the member.
    const goesOn = !asked || !isLive(draft.swarm);
    draft.setMember(handle, {
      state: "waiting",
      failure: null,
      cutOff: goesOn,
      resumesAt: asked ? null : laterThan(draft.now, CUT_OFF_PAUSE_MS),
    });
    if (goesOn) return;
    if (handle === LIVE_SWARM_LEAD) draft.setSwarm({ stalled: true });
    else if (!stoppedByLead.delete(threadId)) notifyAbout(draft, handle, "interrupted");
  });

  /** A turn is there before its engine is, and that one can take a minute to come up. */
  const waitsForEngine = (threadId: ThreadId, run: OrchestrationV2Run) =>
    run.status !== "preparing" && run.status !== "starting"
      ? Effect.succeed(false)
      : threads
          .getThreadRecords(threadId, ["providerSessions"])
          .pipe(
            Effect.map(
              ({ providerSessions }) =>
                !providerSessions.some(
                  (session) =>
                    session.providerInstanceId === run.providerInstanceId &&
                    LIVE_SESSION_STATUSES.has(session.status),
                ),
            ),
          );

  /** Brings a member's row up to what its thread shows now. */
  const refreshNow = Effect.fn("LiveSwarmService.refresh")(function* (threadId: ThreadId) {
    const at = followed.get(threadId);
    if (at === undefined) return;
    const { handle, swarmId } = at;
    // Reading inside the update keeps an older reading from landing after a newer one.
    const unwanted = yield* store.update(
      swarmId,
      Effect.fnUntraced(function* (draft) {
        const member = draft.member(handle);
        if (member === undefined) return null;
        if (member.threadId !== null && member.threadId !== threadId) return null;
        const readError = (cause: unknown) =>
          fail("Could not read a member's conversation.", swarmId, cause);
        const shell = yield* threads.getThreadShell(threadId).pipe(Effect.mapError(readError));
        if (shell === null || shell.deletedAt !== null) {
          followed.delete(threadId);
          if (member.state !== "retired") retire(draft, member);
          draft.setMember(handle, { threadId: null });
          return null;
        }
        if (member.threadId === null) draft.setMember(handle, { threadId });
        applyTrace(draft, threadId, handle);
        const { runs } = yield* threads
          .getThreadRecords(threadId, ["runs"], { latestRunLimit: 6 })
          .pipe(Effect.mapError(readError));
        const inOrder = runs
          .filter((run) => run.ordinal > member.settledRun)
          .toSorted((left, right) => left.ordinal - right.ordinal);
        for (const run of inOrder) {
          // A turn that still runs is reported before any later one.
          if (!ThreadManagementService.isTerminalRunStatus(run.status)) break;
          yield* settle(draft, handle, threadId, run);
        }

        const running = runs.find(
          (run) =>
            ThreadManagementService.isActiveRun(run) ||
            (run.status === "queued" && run.queueHeld !== true),
        );
        const { state } = draft.member(handle) ?? member;
        const request = shell.pendingRuntimeRequest;
        const wakesLater =
          backgroundWorkHoldsCompletion(shell.pendingBackgroundTasks ?? []) ||
          monitorHoldsWakeCompletion(shell);
        if (!modelSelectionsEqual(shell.modelSelection, member.modelSelection))
          draft.setMember(handle, { modelSelection: shell.modelSelection });
        if (state === "retired" || !isLive(draft.swarm)) {
          const ended = draft.swarm.status === "done";
          // The lead's own last turn ends by itself after it finished the swarm, and its report
          // says what the end of that turn could.
          const mayEnd = ended && handle === LIVE_SWARM_LEAD;
          const unsaid = draft.member(handle)?.unsaid ?? null;
          if ((ended || state === "retired") && unsaid !== null)
            draft.setMember(handle, { unsaid: null, answeredSeq: member.seenSeq });
          if (running === undefined) {
            traces.delete(threadId);
            if (member.activity !== null) draft.setActivity(handle, null);
            return null;
          }
          return mayEnd || halted.has(running.id) ? null : running.id;
        }
        if (request !== null && request.blocking !== false) {
          if (state !== "needs_owner")
            draft.setMember(handle, { state: "needs_owner", activity: null });
        } else if (running !== undefined || wakesLater) {
          const now =
            running !== undefined &&
            (yield* waitsForEngine(threadId, running).pipe(Effect.mapError(readError)))
              ? "starting"
              : "working";
          if (state !== now || draft.member(handle)?.cutOff === true)
            draft.setMember(handle, {
              state: now,
              failure: null,
              heldBy: null,
              resumesAt: null,
              limitNoticeAt: null,
              cutOff: false,
            });
        } else {
          const trace = traces.get(threadId);
          if (trace !== undefined) trace.activity = null;
          const current = draft.member(handle);
          if (current?.activity != null) draft.setMember(handle, { activity: null });
          // A message on its way means the next turn is about to begin, and so does a new thread.
          const wasBusy =
            state === "needs_owner" ||
            state === "working" ||
            (state === "starting" && runs.length > 0);
          if (wasBusy && current?.sendingSeq === null)
            draft.setMember(handle, { state: "waiting" });
        }
        if (!wakesLater) speak(draft, handle);
        return null;
      }),
    );
    const { members, swarm } = yield* store.get(swarmId);
    const opening = openings.get(threadId);
    if (opening !== undefined && members.get(handle)?.state !== "starting")
      yield* Deferred.succeed(opening, undefined);
    if (unwanted !== null) {
      halted.add(unwanted);
      yield* halt(swarm.projectId, [threadId]);
    }
    yield* stir(swarmId);
  });

  const refresh = soon(
    "refresh",
    REFRESH_DELAY,
    (threadId: ThreadId) => followed.get(threadId)?.swarmId,
    refreshNow,
  );

  const follow = (state: SwarmState) => {
    for (const member of state.members.values()) {
      if (member.threadId !== null)
        followed.set(member.threadId, { swarmId: state.swarm.id, handle: member.handle });
    }
  };

  const recentConversation = Effect.fn("LiveSwarmService.recentConversation")(function* (
    swarm: StoredSwarm,
  ) {
    const since = DateTime.formatIso(
      DateTime.makeUnsafe(Date.parse(swarm.createdAt) - CONVERSATION_WINDOW_MS),
    );
    const rows = yield* sql<{ readonly prompt: string; readonly reply_excerpt: string | null }>`
      SELECT prompt, reply_excerpt
      FROM bot_tasks
      WHERE bot_id = ${swarm.botId} AND kind = 'chat'
        AND created_at > ${since} AND created_at <= ${swarm.createdAt}
      ORDER BY ordinal DESC
      LIMIT ${CONVERSATION_EXCHANGES}
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.orElseSucceed(() => []),
    );
    const lines = rows.toReversed().flatMap((row) => {
      const reply = botProse(row.reply_excerpt);
      return [
        `Owner: ${excerpt(row.prompt, CONVERSATION_LINE_LENGTH)}`,
        ...(reply === null ? [] : [`You: ${excerpt(reply, CONVERSATION_LINE_LENGTH)}`]),
      ];
    });
    return lines.length === 0 ? null : lines.join("\n");
  });

  const choicesFor = (bot: Bot, team: ReadonlyArray<Bot>): ReadonlyArray<SwarmChoice> => [
    ...(bot.swarmRoutes ?? []).map((route) => ({
      kind: "model" as const,
      id: route.id,
      about: `${route.label}${route.description === undefined ? "" : `. ${route.description}`}`,
    })),
    ...team
      .filter((mate) => mate.id !== bot.id && mate.projectId === bot.projectId)
      .map((mate) => ({ kind: "bot" as const, id: mate.name, about: excerpt(mate.purpose) })),
  ];

  /** Lets the lead know that a member cannot go on, unless it left the swarm meanwhile. */
  const giveUp = (swarmId: LiveSwarmId, handle: string, error: { readonly message: string }) =>
    change(swarmId, (draft) => {
      const member = draft.member(handle);
      if (member === undefined || member.state === "retired") return;
      draft.setMember(handle, {
        state: "failed",
        failure: error.message,
        heldBy: null,
        cutOff: false,
        resumesAt: null,
        // The next try is a new request, not a repeat of the one that was refused.
        retries: member.retries + 1,
        sendingSeq: null,
        ...(member.sendingSeq === null ? {} : { refusedSeq: member.sendingSeq }),
      });
      notifyAbout(draft, handle, "turn_failed", excerpt(error.message));
      if (handle === LIVE_SWARM_LEAD) draft.setSwarm({ stalled: true });
    }).pipe(Effect.andThen(Effect.suspend(() => stir(swarmId))));

  /** Opens a member's thread with its instructions and its first message. */
  const begin = Effect.fn("LiveSwarmService.begin")(
    function* (swarmId: LiveSwarmId, handle: string) {
      if (readHostPressure().hold) {
        yield* change(swarmId, (draft) => draft.setMember(handle, { heldBy: "host" }));
        yield* waitForHostPressureClear();
        yield* change(swarmId, (draft) => draft.setMember(handle, { heldBy: null }));
      }
      const state = yield* store.get(swarmId);
      const { swarm } = state;
      const member = state.members.get(handle);
      if (member === undefined || member.state !== "starting" || !isLive(swarm)) return;
      const team = yield* roster;
      const leader = team.find((bot) => bot.id === swarm.botId);
      if (leader === undefined) return yield* fail("The captain is gone.", swarmId);
      const lead = handle === LIVE_SWARM_LEAD;
      const own = member.botId === null ? undefined : team.find((bot) => bot.id === member.botId);
      if (member.botId !== null && own === undefined)
        return yield* fail(`The bot ${member.name} is gone.`, swarmId);
      const attachments = lead ? (swarm.attachments ?? []) : [];
      const renderedInput = lead
        ? leadInstructions({
            home: yield* homeOf(leader),
            swarm,
            choices: choicesFor(leader, team),
            // A goal the master wrote says everything already.
            conversation: swarm.byBot ? null : yield* recentConversation(swarm),
            files: attachments.flatMap((attachment) => {
              const file = resolveAttachmentPath({
                attachmentsDir: config.attachmentsDir,
                attachment,
              });
              return file === null ? [] : [file];
            }),
            platform,
          })
        : memberInstructions({
            ...(yield* settings.getSettings.pipe(
              Effect.map(({ ponytail, playbook }) => ({ ponytail, playbook })),
              Effect.orElseSucceed(() => ({ ponytail: false, playbook: false })),
            )),
            state,
            member,
            home: own === undefined ? null : yield* homeOf(own),
            platform,
          });
      const key = `swarm:${swarmId}:${handle}:start:${member.retries}`;
      const messageId = MessageId.make(key);
      yield* inputs.put({
        messageId,
        taskId: BotTaskId.make(key),
        phase: "execute",
        renderedInput,
      });
      const launched = yield* launcher.launch({
        commandId: CommandId.make(key),
        projectId: swarm.projectId,
        title: lead ? swarm.title : `${member.name}: ${excerpt(member.role, TITLE_LENGTH)}`,
        titleRenamed: true,
        modelSelection: member.modelSelection,
        runtimeMode: (own ?? leader).runtimeMode,
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        workspaceStrategy: { type: "root" },
        initialMessage: { messageId, text: lead ? swarm.goal : member.brief, attachments },
        createdBy: lead ? "user" : "agent",
        creationSource: "server",
        botId: (own ?? leader).id,
        swarm: { swarmId, handle },
      });
      followed.set(launched.threadId, { swarmId, handle });
      yield* change(swarmId, (draft) =>
        draft.setMember(handle, { threadId: launched.threadId, heldBy: null }),
      );
      const opening = yield* Deferred.make<void>();
      openings.set(launched.threadId, opening);
      yield* refresh(launched.threadId);
      yield* Deferred.await(opening).pipe(
        Effect.timeoutOption(START_SHARE),
        Effect.ensuring(Effect.sync(() => openings.delete(launched.threadId))),
      );
    },
    (effect, swarmId, handle) =>
      effect.pipe(
        starts.withPermit,
        Effect.catch((error) => giveUp(swarmId, handle, error)),
      ),
  );

  /** Hands a member what it was promised in `sendingSeq`: its unread posts, or a word to go on. */
  const deliver = Effect.fn("LiveSwarmService.deliver")(
    function* (swarmId: LiveSwarmId, handle: string) {
      const state = yield* store.get(swarmId);
      const member = state.members.get(handle);
      if (member === undefined || member.sendingSeq === null || member.threadId === null) return;
      const { sendingSeq, threadId } = member;
      const posts = state.posts.slice(0, sendingSeq);
      const unread = unreadBy(posts, member);
      const news = boardMessage({
        reader: handle,
        posts: unread,
        overheard: handle === LIVE_SWARM_LEAD ? overheardByLead(posts, member) : [],
        cutOff: member.cutOff,
      });
      const text =
        unread.length > 0 || member.cutOff
          ? news
          : [news, quietMessage(state)].filter(Boolean).join("\n\n");
      const key = `swarm:${swarmId}:${handle}:to:${sendingSeq}:${member.turnCount}:${state.swarm.nudges}:${member.retries}`;
      yield* threads
        .sendToThread({
          projectId: state.swarm.projectId,
          commandId: CommandId.make(key),
          threadId,
          messageId: MessageId.make(key),
          text,
          attachments: [],
          mode: "auto",
          createdBy: "agent",
          creationSource: "server",
        })
        .pipe(Effect.retry({ times: 3, schedule: Schedule.exponential("1 second") }));
      yield* change(swarmId, (draft) => {
        const current = draft.member(handle);
        if (current === undefined) return;
        const sent = current.sendingSeq === sendingSeq;
        draft.setMember(handle, {
          seenSeq: Math.max(current.seenSeq, sendingSeq),
          ...(sent ? { sendingSeq: null } : {}),
        });
      });
      yield* refresh(threadId);
    },
    (effect, swarmId, handle) =>
      effect.pipe(Effect.catch((error) => giveUp(swarmId, handle, error))),
  );

  /** Decides in one step who goes next and marks it, so no other look at the state repeats it. */
  const claim = (draft: SwarmDraft) => {
    for (const { failure, handle, limitNoticeAt, resumesAt, retries, state } of draft.members) {
      if (limitNoticeAt === null || Date.parse(limitNoticeAt) > Date.parse(draft.now)) continue;
      draft.setMember(handle, { limitNoticeAt: null });
      if (state !== "paused") continue;
      // Where nobody knows the end it asks again each hour, and only the first refusal is news.
      if (resumesAt === null)
        draft.setMember(handle, {
          cutOff: true,
          resumesAt: laterThan(draft.now, ProjectionStore.UNKNOWN_RESET_RETRY_MS),
        });
      if (resumesAt !== null || retries <= 1 || !isKnownToRest(draft.posts, handle))
        notifyAbout(draft, handle, "out_of_quota", excerpt(failure ?? ""), resumesAt);
    }
    const talk = isLive(draft.swarm)
      ? idleTalk({ swarm: draft.swarm, members: draft.members, posts: draft.posts })
      : null;
    if (talk?.much === "too_much") {
      notify(draft, [LIVE_SWARM_OWNER], {
        type: "paused_in_circles",
        handles: talk.loudest,
        detail: String(talk.posts),
        until: null,
      });
      const working = draft.members.filter(isActive);
      draft.setSwarm({ status: "stopped", stalled: true });
      return { begins: [], tells: [], nextAt: null, halted: working };
    }
    if (talk !== null && !draft.swarm.progress.warned) {
      notify(draft, [LIVE_SWARM_LEAD], {
        type: "in_circles",
        handles: talk.loudest,
        detail: String(talk.posts),
        until: null,
      });
      draft.setSwarm({ progress: { ...draft.swarm.progress, warned: true } });
    }
    const moves = nextMoves({
      swarm: draft.swarm,
      members: draft.members,
      posts: draft.posts,
      now: draft.now,
    });
    const last = draft.posts.length;
    const begins = moves.start.map((member) => member.handle);
    const tells: Array<string> = [];
    for (const handle of begins) draft.setMember(handle, { heldBy: null });
    const tell = (member: StoredMember) => {
      // One whose thread never opened starts over; its instructions hold what it was asked.
      if (member.threadId === null) {
        begins.push(member.handle);
        draft.setMember(member.handle, { state: "starting", heldBy: null, failure: null });
        return;
      }
      tells.push(member.handle);
      draft.setMember(member.handle, {
        sendingSeq: last,
        heldBy: null,
        ...(isActive(member) ? {} : { state: "working", failure: null, resumesAt: null }),
      });
    };
    for (const member of moves.tell) tell(member);
    const held = new Set(moves.hold.map((member) => member.handle));
    for (const member of draft.members) {
      if (member.state === "starting") continue;
      const heldBy = held.has(member.handle) ? "slot" : null;
      if (member.heldBy !== heldBy) draft.setMember(member.handle, { heldBy });
    }
    const lead = draft.member(LIVE_SWARM_LEAD);
    if (moves.quiet === "ask_approval") draft.setSwarm({ status: "awaiting_approval" });
    const { ended } = draft.swarm;
    if (moves.quiet === "ask_lead" && ended !== null) {
      // The owner only had a word with a finished swarm, and got the answer.
      draft.setSwarm({ ...ended, status: "done", ended: null });
    } else if (moves.quiet === "ask_lead" && lead !== undefined) {
      draft.setSwarm({ nudges: draft.swarm.nudges + 1 });
      tell(lead);
    }
    if (moves.quiet === "stalled") {
      draft.setSwarm({ stalled: true });
      notifyAbout(draft, LIVE_SWARM_LEAD, "stalled");
    }
    return { begins, tells, nextAt: moves.nextAt, halted: [] };
  };

  const move = Effect.fn("LiveSwarmService.move")(function* (swarmId: LiveSwarmId) {
    const { begins, halted, nextAt, tells } = yield* change(swarmId, claim);
    if (halted.length > 0) {
      const { projectId } = (yield* store.get(swarmId)).swarm;
      yield* inBackground("halt", swarmId, halt(projectId, threadIdsOf(halted)));
    }
    for (const handle of begins) yield* inBackground("start", swarmId, begin(swarmId, handle));
    for (const handle of tells) yield* inBackground("delivery", swarmId, deliver(swarmId, handle));
    if (nextAt === null) return;
    const at = Date.parse(nextAt) + RESUME_GRACE_MS;
    const set = alarms.get(swarmId);
    if (set !== undefined && set <= at) return;
    alarms.set(swarmId, at);
    const wait = Math.max(0, at - (yield* nowMs));
    yield* inBackground(
      "alarm",
      swarmId,
      Effect.sleep(wait).pipe(
        Effect.andThen(
          Effect.suspend(() => {
            if (alarms.get(swarmId) === at) alarms.delete(swarmId);
            return stir(swarmId);
          }),
        ),
      ),
    );
  });

  const stir: (swarmId: LiveSwarmId) => Effect.Effect<void> = soon(
    "move",
    SETTLE_DELAY,
    (swarmId: LiveSwarmId) => swarmId,
    move,
  );

  const start: LiveSwarmService["Service"]["start"] = Effect.fn("LiveSwarmService.start")(
    function* (input) {
      const bot = (yield* roster).find((candidate) => candidate.id === input.botId);
      if (bot === undefined) return yield* fail("This bot is not there any more.");
      if (bot.role !== "master") return yield* fail("Only a project's captain can lead a swarm.");
      const key = yield* digest
        .digest(Digest.sha256, new TextEncoder().encode(`${bot.id}:${input.clientRequestId}`))
        .pipe(
          Effect.map((bytes) =>
            Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(""),
          ),
          Effect.orDie,
        );
      const swarmId = LiveSwarmId.make(`swarm-${key.slice(0, 24)}`);
      const known = (yield* store.list).find((swarm) => swarm.id === swarmId);
      if (known !== undefined) return LiveSwarmStore.publicSwarm(known);
      const modelSelection = yield* resolveBotModelSelection(
        bot,
        projects,
        settings,
        workRules,
        input.goal,
      ).pipe(Effect.mapError((cause) => fail(cause.message, undefined, cause)));
      const now = yield* isoNow;
      // The files are copied for the swarm and written down with it, or not taken at all.
      yield* Effect.gen(function* () {
        const claimed = yield* AttachmentClaims.claimPendingAttachments({
          threadId: swarmId,
          attachments: input.attachments ?? [],
        }).pipe(Effect.mapError((cause) => fail(cause.message, undefined, cause)));
        yield* store
          .create(
            {
              id: swarmId,
              botId: bot.id,
              projectId: bot.projectId,
              goal: input.goal,
              ...(claimed.attachments.length === 0
                ? {}
                : {
                    attachments: claimed.attachments as NonNullable<StoredSwarm["attachments"]>,
                  }),
              title: excerpt(input.goal, TITLE_LENGTH),
              summary: null,
              status: "planning",
              stalled: false,
              report: null,
              outcome: null,
              maxWorking: input.maxWorking ?? LIVE_SWARM_MAX_WORKING_DEFAULT,
              memberCount: 0,
              workingCount: 0,
              needsOwnerCount: 0,
              taskCount: 0,
              doneTaskCount: 0,
              postCount: 0,
              lastPost: null,
              question: null,
              faces: [],
              createdAt: now,
              updatedAt: now,
              endedAt: null,
              approvePlan: input.approvePlan ?? bot.planGate,
              byBot: input.byBot === true,
              nudges: 0,
              progress: { steps: 0, seq: 0, warned: false },
              ended: null,
            },
            (draft) => {
              draft.addMember(
                newMember({
                  handle: LIVE_SWARM_LEAD,
                  botId: bot.id,
                  name: bot.name,
                  role: bot.purpose,
                  avatarSeed: bot.avatarSeed,
                  avatarHue: bot.avatarHue,
                  groupId: null,
                  modelSelection,
                  paths: [],
                  brief: input.goal,
                  seenSeq: 1,
                  planned: false,
                  now,
                }),
              );
              draft.post({
                from: LIVE_SWARM_OWNER,
                to: [LIVE_SWARM_LEAD],
                kind: "goal",
                body: input.goal,
              });
            },
          )
          .pipe(
            Effect.onError(() => AttachmentClaims.releaseClaimedAttachments(claimed.claimedPaths)),
          );
      }).pipe(
        Effect.uninterruptible,
        Effect.provideService(ServerConfig.ServerConfig, config),
        Effect.provideService(FileSystem.FileSystem, fileSystem),
      );
      yield* move(swarmId);
      return LiveSwarmStore.publicSwarm((yield* store.get(swarmId)).swarm);
    },
  );

  const post: LiveSwarmService["Service"]["post"] = Effect.fn("LiveSwarmService.post")(
    function* (input) {
      const { from, swarmId } = input;
      const key = `${swarmId}:${from}:${input.key}`;
      const before = written.get(key);
      if (before !== undefined) return before;
      const added = yield* store.update(
        swarmId,
        Effect.fnUntraced(function* (draft) {
          const { swarm } = draft;
          if (from === LIVE_SWARM_OWNER) {
            if (!isLive(swarm)) reopen(draft);
          } else {
            const author = draft.member(from);
            if (author === undefined || author.state === "retired")
              return yield* fail(
                "You are not part of this swarm any more. End your turn.",
                swarmId,
              );
            if (swarm.status === "done" || swarm.status === "failed")
              return yield* fail("This swarm has ended.", swarmId);
          }
          const asked =
            from === LIVE_SWARM_OWNER
              ? openQuestion(draft.posts, (handle) => draft.member(handle)?.state !== "retired")
              : null;
          const names = input.to.length > 0 ? input.to : [asked?.from ?? LIVE_SWARM_LEAD];
          const { to, unknown } = resolveRecipients(
            { members: draft.members, groups: draft.groups },
            names,
            from,
          );
          if (unknown.length > 0 || to.length === 0) {
            const present = draft.members.filter(
              (member) => member.state !== "retired" && member.handle !== from,
            );
            return yield* fail(
              `${unknown.length === 0 ? "This is for nobody else." : `Nobody here is called ${unknown.join(", ")}.`} You can write to ${handleList(present)}, @owner or @all.`,
              swarmId,
            );
          }
          const added = draft.post({
            from,
            to,
            kind: input.kind ?? "message",
            body: input.body,
            taskId: input.taskId ?? null,
          });
          // The last words of one who was just halted do not change why the swarm is paused.
          if (isLive(draft.swarm)) draft.setSwarm({ nudges: 0, stalled: false });
          return added;
        }),
      );
      written.set(key, added);
      for (const oldest of written.keys()) {
        if (written.size <= MAX_REMEMBERED_POSTS) break;
        written.delete(oldest);
      }
      const state = yield* store.get(swarmId);
      if (from === LIVE_SWARM_OWNER) follow(state);
      const threadId = state.members.get(from)?.threadId;
      if (threadId != null) traceOf(threadId).postedTo = added.to;
      yield* stir(swarmId);
      return added;
    },
  );

  const control: LiveSwarmService["Service"]["control"] = Effect.fn("LiveSwarmService.control")(
    function* ({ action, swarmId }) {
      const state = yield* store.get(swarmId);
      switch (action) {
        case "approve":
          yield* change(swarmId, (draft) => {
            const planned = draft.members.filter((member) => member.state === "planned");
            if (planned.length === 0) return;
            for (const { handle } of planned)
              draft.setMember(handle, { state: "starting", heldBy: "slot" });
            draft.setSwarm({ status: "running", approvePlan: false, stalled: false, nudges: 0 });
          });
          return yield* stir(swarmId);
        case "stop": {
          if (!isLive(state.swarm)) return;
          const working = yield* change(swarmId, (draft) => {
            draft.setSwarm({ status: "stopped", stalled: false });
            return draft.members.filter(isActive);
          });
          return yield* halt(state.swarm.projectId, threadIdsOf(working));
        }
        case "resume":
          if (state.swarm.status !== "stopped") return;
          yield* change(swarmId, reopen);
          follow(state);
          // A turn that ended while the swarm was paused has yet to say what came of it.
          yield* Effect.forEach(threadIdsOf(state.members.values()), refresh, { discard: true });
          return yield* stir(swarmId);
        case "delete": {
          if (isLive(state.swarm)) return yield* fail("Stop the swarm first.", swarmId);
          const own = threadIdsOf(state.members.values());
          yield* Effect.forEach(
            own,
            (threadId) =>
              random.uuidV4().pipe(
                Effect.flatMap((id) =>
                  threads.dispatch({
                    type: "thread.delete",
                    commandId: CommandId.make(`swarm-delete:${id}`),
                    threadId,
                  }),
                ),
                Effect.catchCause((cause) =>
                  Effect.logWarning("live swarm thread could not be deleted", { threadId, cause }),
                ),
              ),
            { concurrency: 4, discard: true },
          );
          for (const threadId of own) {
            followed.delete(threadId);
            traces.delete(threadId);
          }
          return yield* store.remove(swarmId);
        }
      }
    },
  );

  const setThreadModel = (
    swarmId: LiveSwarmId,
    threadId: ThreadId,
    modelSelection: ModelSelection,
  ) =>
    random.uuidV4().pipe(
      Effect.flatMap((id) =>
        threads.dispatch({
          type: "thread.model-selection.set",
          commandId: CommandId.make(`swarm-model:${id}`),
          threadId,
          modelSelection,
        }),
      ),
      Effect.mapError((cause) => fail("Could not change the model.", swarmId, cause)),
    );

  const controlMember: LiveSwarmService["Service"]["controlMember"] = Effect.fn(
    "LiveSwarmService.controlMember",
  )(function* ({ action, handle, modelSelection, swarmId }, by) {
    const { member, projectId } = yield* store.update(
      swarmId,
      Effect.fnUntraced(function* (draft) {
        const member = draft.member(handle);
        if (member === undefined || member.state === "retired")
          return yield* fail(`@${handle} is not in this swarm any more.`, swarmId);
        const { projectId } = draft.swarm;
        switch (action) {
          case "interrupt":
            if (!isActive(member)) return yield* fail(`@${handle} is not working.`, swarmId);
            break;
          case "retry":
            if (member.state !== "failed" && member.state !== "paused")
              return yield* fail(`@${handle} has nothing to try again.`, swarmId);
            draft.setMember(handle, { cutOff: true, resumesAt: null, retries: 0 });
            draft.setSwarm({ stalled: false, nudges: 0 });
            break;
          case "retire":
            if (handle === LIVE_SWARM_LEAD)
              return yield* fail("A swarm cannot go on without its lead.", swarmId);
            retire(draft, member);
            if (by === "owner") notifyAbout(draft, handle, "retired");
            break;
          case "model": {
            if (modelSelection === undefined) return yield* fail("Choose a model.", swarmId);
            const stuck = member.state === "failed" || member.state === "paused";
            draft.setMember(handle, {
              modelSelection,
              ...(stuck ? { cutOff: true, resumesAt: null, retries: 0 } : {}),
            });
            if (by === "owner" && handle !== LIVE_SWARM_LEAD)
              notifyAbout(draft, handle, "model_changed", modelSelection.model);
            break;
          }
        }
        return { member, projectId };
      }),
    );
    const { threadId } = member;
    if (threadId !== null) {
      if (action === "model" && modelSelection !== undefined)
        yield* setThreadModel(swarmId, threadId, modelSelection);
      if ((action === "interrupt" || action === "retire") && isActive(member)) {
        if (action === "interrupt" && by === "lead") stoppedByLead.add(threadId);
        yield* halt(projectId, [threadId]);
      }
    }
    yield* stir(swarmId);
  });

  const plan: LiveSwarmService["Service"]["plan"] = Effect.fn("LiveSwarmService.plan")(
    function* (swarmId, input) {
      const tasks = yield* store.update(
        swarmId,
        Effect.fnUntraced(function* (draft) {
          yield* requireLive(draft);
          draft.setSwarm({
            ...(input.title?.trim() ? { title: excerpt(input.title, TITLE_LENGTH) } : {}),
            ...(input.summary?.trim() ? { summary: input.summary.trim() } : {}),
          });
          for (const group of input.groups ?? []) ensureGroup(draft, group.name, group.about);
          for (const task of input.tasks ?? []) yield* putTask(draft, LIVE_SWARM_LEAD, task);
          return draft.tasks;
        }),
      );
      yield* stir(swarmId);
      return tasks;
    },
  );

  const teammateFor = Effect.fnUntraced(function* (
    swarm: StoredSwarm,
    team: ReadonlyArray<Bot>,
    name: string,
  ) {
    const mates = team.filter((bot) => bot.id !== swarm.botId && bot.projectId === swarm.projectId);
    const wanted = name.trim().toLowerCase();
    const mate = mates.find((bot) => bot.id === name.trim() || bot.name.toLowerCase() === wanted);
    if (mate === undefined)
      return yield* fail(
        mates.length === 0
          ? "There are no other bots in this project. Leave out bot."
          : `There is no bot called ${name}. There are: ${mates.map((bot) => bot.name).join(", ")}.`,
        swarm.id,
      );
    return mate;
  });

  const modelFor: LiveSwarmService["Service"]["modelFor"] = Effect.fn("LiveSwarmService.modelFor")(
    function* (swarmId, model) {
      const { swarm } = yield* store.get(swarmId);
      const routes = (yield* roster).find((bot) => bot.id === swarm.botId)?.swarmRoutes ?? [];
      const wanted = model.trim().toLowerCase();
      const route = routes.find(
        (candidate) =>
          candidate.id.toLowerCase() === wanted || candidate.label.toLowerCase() === wanted,
      );
      if (route === undefined)
        return yield* fail(
          `The owner set up no model called ${model}. There are: ${routes.map((candidate) => candidate.id).join(", ") || "none"}. Name any other in target, as in delegate_task.`,
          swarmId,
        );
      return route.modelSelection;
    },
  );

  const addMembers: LiveSwarmService["Service"]["addMembers"] = Effect.fn(
    "LiveSwarmService.addMembers",
  )(function* (swarmId, requests) {
    const team = yield* roster;
    const { added, moved, warnings } = yield* store.update(
      swarmId,
      Effect.fnUntraced(function* (draft) {
        yield* requireLive(draft);
        const lead = draft.member(LIVE_SWARM_LEAD);
        if (lead === undefined) return yield* fail("This swarm has no lead.", swarmId);
        const planned = draft.swarm.approvePlan;
        const routes = team.find((bot) => bot.id === draft.swarm.botId)?.swarmRoutes;
        const added: Array<string> = [];
        const moved: Array<{ threadId: ThreadId; modelSelection: ModelSelection }> = [];
        const warnings: Array<string> = [];
        for (const request of requests) {
          const base = toHandle(request.name);
          if (base === null)
            return yield* fail(`"${request.name}" cannot be a member's name.`, swarmId);
          const mate =
            request.bot === undefined
              ? undefined
              : yield* teammateFor(draft.swarm, team, request.bot);
          const paths = (request.paths ?? []).map((owned) => owned.trim()).filter(Boolean);
          const roleRoute = `auto:${request.role.trim().toLowerCase()}`;
          const scope = Math.max(new Set(paths).size, new Set(request.tasks).size);
          const scopedRoute =
            scope === 0
              ? undefined
              : routes?.find(
                  (route) => route.id === `${roleRoute}:${scope > 1 ? "multi" : "single"}`,
                );
          const modelSelection =
            request.modelSelection ??
            (mate !== undefined
              ? yield* resolveBotModelSelection(
                  mate,
                  projects,
                  settings,
                  workRules,
                  request.brief,
                ).pipe(Effect.mapError((cause) => fail(cause.message, swarmId, cause)))
              : (scopedRoute?.modelSelection ??
                routes?.find((route) => route.id === roleRoute)?.modelSelection ??
                lead.modelSelection));
          const count = mate === undefined ? (request.count ?? 1) : 1;
          const handles =
            count === 1
              ? [base]
              : numberedHandles(
                  new Set(draft.members.map((member) => member.handle.toLowerCase())),
                  base,
                  count,
                );
          const groupId =
            request.group === undefined || request.group.trim() === ""
              ? null
              : ensureGroup(draft, request.group);
          for (const other of draft.members) {
            if (other.state === "retired" || handles.includes(other.handle)) continue;
            const shared = paths.filter((owned) =>
              other.paths.some((theirs) => pathsMeet(owned, theirs)),
            );
            if (shared.length > 0)
              warnings.push(
                `@${handles[0]} and @${other.handle} both own ${shared.join(", ")}. Tell them who goes first, or split it.`,
              );
          }
          const known = handles.flatMap((handle) => {
            const member = draft.members.find(
              (candidate) => candidate.handle.toLowerCase() === handle.toLowerCase(),
            );
            return member === undefined ? [] : [member];
          });
          const busy = known.filter(
            (member) => member.state !== "retired" && member.state !== "planned",
          );
          if (busy.length > 0)
            return yield* fail(
              `${handleList(busy)} is in the swarm already. Give it more work with swarm_post, or choose another name.`,
              swarmId,
            );
          const brief = draft.post({
            from: LIVE_SWARM_LEAD,
            to: handles,
            kind: "brief",
            body: request.brief,
          });
          for (const handle of handles) {
            const returning = known.find(
              (member) =>
                member.handle.toLowerCase() === handle.toLowerCase() && member.threadId !== null,
            );
            if (returning !== undefined) {
              draft.setMember(returning.handle, {
                state: "waiting",
                role: request.role,
                brief: request.brief,
                paths,
                groupId,
                failure: null,
                retiredAt: null,
                unsaid: null,
                seenSeq: brief.seq - 1,
                answeredSeq: brief.seq - 1,
                reportedSeq: brief.seq - 1,
                // One that comes back keeps its model unless the lead named another.
                ...(request.modelSelection === undefined ? {} : { modelSelection }),
              });
              if (request.modelSelection !== undefined && returning.threadId !== null)
                moved.push({ threadId: returning.threadId, modelSelection });
              added.push(returning.handle);
              continue;
            }
            draft.addMember(
              newMember({
                handle,
                botId: mate?.id ?? null,
                name: mate?.name ?? handle,
                role: request.role,
                avatarSeed: mate?.avatarSeed ?? `${swarmId}:${handle}`,
                avatarHue:
                  mate?.avatarHue ?? freeFace(draft.members.map((member) => member.avatarHue)),
                groupId,
                modelSelection,
                paths,
                brief: request.brief,
                seenSeq: brief.seq,
                planned,
                now: draft.now,
              }),
            );
            added.push(handle);
          }
          for (const id of request.tasks ?? []) {
            const task = draft.tasks.find(
              (candidate) => candidate.id.toLowerCase() === id.trim().toLowerCase(),
            );
            if (task === undefined) warnings.push(`There is no task ${id}.`);
            else if (handles[0] !== undefined)
              draft.setTask({ ...task, owner: handles[0], updatedAt: draft.now });
          }
        }
        const present = draft.members.filter((member) => member.state !== "retired").length - 1;
        if (present > MAX_MEMBERS)
          return yield* fail(
            `A swarm has at most ${MAX_MEMBERS} members at a time. Take some out first.`,
            swarmId,
          );
        draft.setSwarm({ ended: null, ...(planned ? {} : { status: "running" as const }) });
        return { added, moved, warnings };
      }),
    );
    for (const { modelSelection, threadId } of moved)
      yield* setThreadModel(swarmId, threadId, modelSelection);
    yield* stir(swarmId);
    return { added, warnings };
  });

  const setTask: LiveSwarmService["Service"]["setTask"] = Effect.fn("LiveSwarmService.setTask")(
    function* (swarmId, by, request) {
      const task = yield* store.update(
        swarmId,
        Effect.fnUntraced(function* (draft) {
          yield* requireLive(draft);
          return yield* putTask(draft, by, request);
        }),
      );
      yield* stir(swarmId);
      return task;
    },
  );

  const finish: LiveSwarmService["Service"]["finish"] = Effect.fn("LiveSwarmService.finish")(
    function* (swarmId, { outcome, report }) {
      yield* store.update(
        swarmId,
        Effect.fnUntraced(function* (draft) {
          yield* requireLive(draft);
          const members = draft.members.filter((member) => member.handle !== LIVE_SWARM_LEAD);
          const busy = members.filter(isActive);
          if (busy.length > 0)
            return yield* fail(
              `${handleList(busy)} still at work. End your turn to wait for them, or stop them with swarm_member first.`,
              swarmId,
            );
          const open = openTasks(draft.tasks);
          if (outcome === "achieved" && open.length > 0)
            return yield* fail(
              `Tasks still open: ${open.map((task) => task.id).join(", ")}. Set each to done or dropped with swarm_task, or finish as partial.`,
              swarmId,
            );
          for (const member of members) if (member.state !== "retired") retire(draft, member);
          draft.setSwarm({
            status: "done",
            report,
            outcome,
            endedAt: draft.now,
            stalled: false,
            ended: null,
          });
          draft.post({
            from: LIVE_SWARM_LEAD,
            to: [LIVE_SWARM_OWNER],
            kind: "done",
            body: report,
          });
        }),
      );
    },
  );

  const onEvent = (event: OrchestrationV2DomainEvent) => {
    // Events of a new thread follow its creation, so none of a member's own is missed.
    if (event.type === "thread.created" && event.payload.swarm !== undefined)
      followed.set(event.threadId, event.payload.swarm);
    const at = followed.get(event.threadId);
    if (at === undefined) return Effect.void;
    switch (event.type) {
      case "run.created":
      case "run.updated":
      case "runtime-request.updated":
      case "provider-thread.updated":
      case "thread.model-selection-updated":
      case "thread.provider-switched":
      case "thread.deleted":
        return refresh(event.threadId);
      case "turn-item.updated":
        return noteItem(at.swarmId, event.threadId, event.payload).pipe(
          Effect.catch((cause) =>
            Effect.logWarning("live swarm activity could not be read", {
              swarmId: at.swarmId,
              cause,
            }),
          ),
        );
      default:
        return Effect.void;
    }
  };

  /** Picks up every unfinished swarm after a restart; what was on its way goes out again as it was. */
  const recover = Effect.gen(function* () {
    const now = yield* nowMs;
    for (const { id, status, updatedAt } of yield* store.list) {
      if (status === "done" || status === "failed") continue;
      if (status !== "stopped" && now - Date.parse(updatedAt) > STALE_AFTER_MS)
        yield* change(id, (draft) => draft.setSwarm({ status: "stopped" }));
      const state = yield* store.get(id);
      follow(state);
      for (const member of state.members.values()) {
        if (member.threadId !== null) yield* refreshNow(member.threadId);
        else if (member.state === "starting" && member.heldBy !== "slot" && isLive(state.swarm))
          yield* inBackground("start", id, begin(id, member.handle));
        if (member.sendingSeq !== null && isLive(state.swarm))
          yield* inBackground("delivery", id, deliver(id, member.handle));
      }
    }
  });

  yield* forkParked(
    Stream.runForEach(threads.streamDomainEvents, onEvent).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.logWarning("live swarms stopped following their threads", { cause }),
      ),
    ),
  );
  yield* forkParked(
    recover.pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.logWarning("live swarms could not be picked up again", { cause }),
      ),
    ),
  );

  return LiveSwarmService.of({
    start,
    post,
    control,
    controlMember,
    plan,
    addMembers,
    modelFor,
    setTask,
    finish,
    drain: FiberSet.awaitEmpty(jobs),
  });
});

export const layer = Layer.effect(LiveSwarmService, make);
