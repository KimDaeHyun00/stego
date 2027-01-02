// The checklist of what the user asked for, read from the runs, bot tasks and swarms that did it.
// Only the few words on each entry are stored, so a state shown here is always the state of the work.
import {
  BotId,
  BotTaskId,
  CompletionReceipt,
  MessageId,
  OrchestrationV2PlanStep,
  OrchestrationV2ProviderFailure,
  ProjectId,
  ThreadId,
  WorkNote,
  WorkRecordError,
  type OrchestrationV2Actor,
  type OrchestrationV2CreationSource,
  type OrchestrationV2Run,
  type BotTask,
  type WorkLogItem,
  type WorkLogSnapshot,
  type WorkLogState,
  type WorkLogSubscribeInput,
} from "@stego-dev/contracts";
import * as NodeSqliteClient from "@stego-dev/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as BotChangeEvents from "../bots/BotChangeEvents.ts";
import { botProse } from "../bots/botProse.ts";
import { OWNER_TASK_CONDITION } from "../bots/ownerTask.ts";
import { turnOrder } from "../bots/turnOrder.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import { messageSearchText } from "../orchestration-v2/messageSearchIndex.ts";
import * as LiveSwarmStore from "../swarm/LiveSwarmStore.ts";
import { carriesOn, closingWords, isHousekeeping } from "./workLogText.ts";
import { OWN_MESSAGE_CONDITION, OWN_THREAD_CONDITION } from "./ownMessage.ts";
import * as WorkNotes from "./WorkNotes.ts";
import { workNoteAt, workNotesPrompt } from "./workNoteText.ts";

const readSteps = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(OrchestrationV2PlanStep)),
);

export class WorkLog extends Context.Service<
  WorkLog,
  {
    /** What the user asked for, newest first, read again whenever some of the work moves on. */
    readonly subscribe: (
      input: WorkLogSubscribeInput,
    ) => Stream.Stream<WorkLogSnapshot, WorkRecordError>;
    readonly read: (
      input: WorkLogSubscribeInput,
    ) => Effect.Effect<WorkLogSnapshot, WorkRecordError>;
  }
>()("stego/workRecord/WorkLog") {}

// The client shows two lines; a stored harness prompt needs this much to be read back.
const INSTRUCTION_MAX_LENGTH = 2_000;
const ANSWER_READ_LENGTH = 4_000;
/** Runs change many times a second while agents work, and a checklist is read, not watched. */
const REFRESH_INTERVAL = "1 second";

type RunStatus = OrchestrationV2Run["status"];

interface SeedRow {
  readonly run_id: string;
  readonly thread_id: string;
  readonly ordinal: number;
}

interface RunRow extends SeedRow {
  readonly status: RunStatus;
  readonly requested_at: string;
  readonly completed_at: string | null;
  readonly continues: number;
  readonly message_id: string | null;
  readonly instruction: string | null;
  readonly created_by: OrchestrationV2Actor | null;
  readonly creation_source: OrchestrationV2CreationSource | null;
  readonly is_own: number | null;
  readonly further_messages: number;
  readonly helpers_working: number;
  readonly asks_user: number;
  readonly title: string;
  readonly project_id: string;
}

/** The runs that one instruction led to: its own, and those that went on with it. */
interface RunSegment {
  readonly first: RunRow;
  readonly runs: Array<RunRow>;
  followUps: number;
}

interface TaskRow {
  readonly root_id: string;
  readonly task_id: string;
  readonly bot_id: string;
  readonly prompt: string;
  readonly status: BotTask["status"];
  readonly kind: BotTask["kind"];
  readonly outcome: string | null;
  readonly outcome_detail_json: string | null;
  readonly reply_excerpt: string | null;
  readonly failure_detail: string | null;
  readonly thread_id: string | null;
  readonly reply_to_task_id: string | null;
  readonly created_at: string;
  readonly started_at: string | null;
  readonly completed_at: string | null;
  readonly parts_working: number;
  readonly title: string;
  readonly project_id: string;
}

interface TaskChain {
  readonly first: TaskRow;
  readonly tasks: Array<TaskRow>;
  followUps: number;
}

/** An entry with what the agent said about it, which its note is written from. */
interface Entry {
  readonly item: WorkLogItem;
  readonly answers: ReadonlyArray<string>;
}

interface NoteRow {
  readonly entry_id: string;
  readonly basis: string;
  readonly note_json: string | null;
}

const decodeReceipt = Schema.decodeUnknownOption(Schema.fromJsonString(CompletionReceipt));
const decodeFailure = Schema.decodeUnknownOption(
  Schema.fromJsonString(OrchestrationV2ProviderFailure),
);

const encodeSpans = Schema.encodeEffect(
  Schema.fromJsonString(
    Schema.Array(Schema.Struct({ threadId: Schema.String, ordinal: Schema.Number })),
  ),
);
const encodeRunLists = Schema.encodeEffect(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({ all: Schema.Array(Schema.String), own: Schema.Array(Schema.String) }),
    ),
  ),
);
const decodeNote = Schema.decodeUnknownOption(Schema.fromJsonString(WorkNote));
const encodeNote = Schema.encodeSync(Schema.fromJsonString(WorkNote));

const cut = (text: string) =>
  text.length <= INSTRUCTION_MAX_LENGTH ? text : text.slice(0, INSTRUCTION_MAX_LENGTH);

const isRunning = (status: RunStatus) =>
  status === "preparing" || status === "starting" || status === "running";

/** Splits each thread's runs, oldest first, where the user asked for something new. */
function segmentsOf(rows: ReadonlyArray<RunRow>): ReadonlyArray<RunSegment> {
  const segments: Array<RunSegment> = [];
  let current: RunSegment | undefined;
  for (const row of rows) {
    if (current !== undefined && current.first.thread_id !== row.thread_id) current = undefined;
    // Stego compacts on its own too, and how that went says nothing about the work before it.
    if (isHousekeeping(row.instruction ?? "")) continue;
    const own = row.is_own === 1;
    const wakes =
      row.continues === 1 || (row.created_by !== "user" && row.creation_source === "server");
    if (own && !wakes && !carriesOn(row.instruction ?? "")) {
      current = { first: row, runs: [row], followUps: row.further_messages };
      segments.push(current);
    } else if (own || wakes) {
      if (current === undefined) continue;
      current.runs.push(row);
      current.followUps += row.further_messages + (own && !wakes ? 1 : 0);
    } else {
      // A schedule or another agent took the thread over; what follows is no longer this work.
      current = undefined;
    }
  }
  return segments;
}

function stateOfRuns({ runs }: RunSegment): WorkLogState {
  const last = runs.at(-1)!;
  if (runs.some((run) => isRunning(run.status) || run.helpers_working === 1)) {
    return last.asks_user === 1 ? "needs_you" : "working";
  }
  switch (last.status) {
    case "queued":
      return runs.length === 1 ? "queued" : "working";
    // A waiting run has done its work and only saves its checkpoint.
    case "completed":
    case "waiting":
      return "done";
    case "failed":
      return "failed";
    default:
      return "stopped";
  }
}

/** Each task with the answers, reports and short replies that went on with it, the last word last. */
function chainsOf(rows: ReadonlyArray<TaskRow>): ReadonlyArray<TaskChain> {
  const chains = new Map<string, TaskChain>();
  const latestOfBot = new Map<string, TaskChain>();
  for (const row of rows.toSorted((left, right) =>
    left.created_at.localeCompare(right.created_at),
  )) {
    if (isHousekeeping(row.prompt)) continue;
    const known = chains.get(row.root_id);
    if (known !== undefined) {
      known.tasks.push(row);
      if (row.reply_to_task_id !== null) known.followUps += 1;
      continue;
    }
    const before = latestOfBot.get(row.bot_id);
    if (carriesOn(row.prompt)) {
      if (before === undefined) continue;
      before.tasks.push(row);
      before.followUps += 1;
      chains.set(row.root_id, before);
      continue;
    }
    const chain = { first: row, tasks: [row], followUps: 0 };
    chains.set(row.root_id, chain);
    latestOfBot.set(row.bot_id, chain);
  }
  const all = [...new Set(chains.values())];
  const order = ({ status, started_at: startedAt, completed_at: completedAt }: TaskRow) =>
    turnOrder({ status, startedAt, completedAt });
  for (const { tasks } of all) tasks.sort((a, b) => order(a).localeCompare(order(b)));
  return all;
}

function stateOfTasks({ tasks }: TaskChain): WorkLogState {
  const last = tasks.at(-1)!;
  switch (last.status) {
    case "queued":
      return tasks.length === 1 ? "queued" : "working";
    case "planning":
    case "active":
    case "reviewing":
      return "working";
    case "awaiting_approval":
      return "needs_you";
    case "failed":
      return "failed";
    case "cancelled":
      return "stopped";
    case "done":
      if (tasks.some((task) => task.parts_working === 1)) return "working";
      if (last.outcome === "needs_input") return "needs_you";
      if (last.outcome === "failed") return "failed";
      return last.outcome === "cancelled" ? "stopped" : "done";
  }
}

const summaryOfTask = (task: TaskRow): string | null => {
  const receipt = Option.getOrUndefined(decodeReceipt(task.outcome_detail_json));
  if (receipt !== undefined) return receipt.summary;
  const failure = Option.getOrUndefined(decodeFailure(task.failure_detail));
  if (failure !== undefined) return failure.message;
  const reply = botProse(task.reply_excerpt);
  return reply === null ? null : closingWords(reply);
};

const answersOfTask = (task: TaskRow): ReadonlyArray<string> =>
  [
    Option.getOrUndefined(decodeReceipt(task.outcome_detail_json))?.summary,
    botProse(task.reply_excerpt),
  ].filter((answer) => answer != null);

const isOver = (state: WorkLogState) =>
  state === "done" || state === "failed" || state === "stopped";

/** What a note of this entry was written from: it is written again once the work has ended anew. */
const basisOf = (item: WorkLogItem) => item.finishedAt ?? "open";

const failed = (message: string) => (cause: unknown) => new WorkRecordError({ message, cause });

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const eventSink = yield* EventSink.EventSinkV2;
  const botChanges = yield* BotChangeEvents.BotChangeEvents;
  const swarms = yield* LiveSwarmStore.LiveSwarmStore;
  const notes = yield* WorkNotes.WorkNotes;

  const matches = (needle: string | undefined, ...columns: ReadonlyArray<string>) =>
    needle === undefined
      ? sql`1`
      : sql.or(columns.map((column) => sql`instr(lower(${sql.literal(column)}), ${needle}) > 0`));

  const readSessions = Effect.fn("WorkLog.readSessions")(function* (input: {
    readonly limit: number;
    readonly projectId: ProjectId | undefined;
    readonly needle: string | undefined;
  }) {
    const text = messageSearchText(sql);
    const seeds = yield* sql<SeedRow>`
      SELECT run.run_id, run.thread_id, run.ordinal
      FROM orchestration_v2_projection_runs AS run
      JOIN orchestration_v2_projection_threads AS thread ON thread.thread_id = run.thread_id
      JOIN orchestration_v2_projection_messages AS messages
        ON messages.message_id = json_extract(run.payload_json, '$.userMessageId')
      WHERE run.status <> 'rolled_back'
        AND ${sql.literal(OWN_THREAD_CONDITION)}
        AND ${sql.literal(OWN_MESSAGE_CONDITION)}
        AND ${input.projectId === undefined ? sql`1` : sql`thread.project_id = ${input.projectId}`}
        AND (
          ${input.needle === undefined ? sql`1` : sql`instr(lower(${text}), ${input.needle}) > 0`}
          OR ${input.needle === undefined ? sql`0` : matches(input.needle, "thread.title")}
        )
      ORDER BY run.requested_at DESC, run.run_id DESC
      LIMIT ${input.limit + 1}
    `;
    const shown = seeds.slice(0, input.limit);
    const from = new Map<string, number>();
    for (const seed of shown) {
      from.set(seed.thread_id, Math.min(seed.ordinal, from.get(seed.thread_id) ?? Infinity));
    }
    const spans = yield* encodeSpans(
      [...from].map(([threadId, ordinal]) => ({ threadId, ordinal })),
    );
    const rows = yield* sql<RunRow>`
      SELECT
        run.run_id,
        run.thread_id,
        run.ordinal,
        run.status,
        run.requested_at,
        run.completed_at,
        COALESCE(
          json_extract(run.payload_json, '$.restartContinuationOfRunId'),
          json_extract(run.payload_json, '$.usageLimitContinuationOfRunId'),
          json_extract(run.payload_json, '$.manualContinuationOfRunId')
        ) IS NOT NULL AS continues,
        messages.message_id,
        ${text} AS instruction,
        json_extract(messages.payload_json, '$.createdBy') AS created_by,
        json_extract(messages.payload_json, '$.creationSource') AS creation_source,
        (${sql.literal(OWN_MESSAGE_CONDITION)}) AS is_own,
        (
          SELECT COUNT(*)
          FROM orchestration_v2_projection_messages AS further
          WHERE further.run_id = run.run_id
            AND further.role = 'user'
            AND further.message_id <> messages.message_id
            AND json_extract(further.payload_json, '$.createdBy') = 'user'
        ) AS further_messages,
        EXISTS (
          SELECT 1
          FROM orchestration_v2_projection_subagents AS helper
          WHERE helper.thread_id = run.thread_id
            AND helper.status IN ('pending', 'running', 'waiting')
            AND helper.run_id = run.run_id
        ) AS helpers_working,
        EXISTS (
          SELECT 1
          FROM orchestration_v2_projection_runtime_requests AS request
          WHERE request.thread_id = run.thread_id AND request.status = 'pending'
        ) AS asks_user,
        thread.title,
        thread.project_id
      FROM json_each(${spans}) AS span
      JOIN orchestration_v2_projection_runs AS run
        ON run.thread_id = json_extract(span.value, '$.threadId')
        AND run.ordinal >= json_extract(span.value, '$.ordinal')
      JOIN orchestration_v2_projection_threads AS thread ON thread.thread_id = run.thread_id
      LEFT JOIN orchestration_v2_projection_messages AS messages
        ON messages.message_id = json_extract(run.payload_json, '$.userMessageId')
      WHERE run.status <> 'rolled_back'
      ORDER BY run.thread_id, run.ordinal
    `;
    const wanted = new Set(shown.map((seed) => seed.run_id));
    const segments = segmentsOf(rows).filter((segment) => wanted.has(segment.first.run_id));
    // Newest first, so the first run with an answer holds the closing one. A run that woke by itself
    // may close with something else, so the answer to the user's own words is read as well.
    const runLists = yield* encodeRunLists(
      segments.map(({ runs }) => {
        const ownLast = runs.findLastIndex((run) => run.is_own === 1 || run.continues === 1);
        const all = runs.map((run) => run.run_id);
        return { all: all.toReversed(), own: all.slice(0, ownLast + 1).toReversed() };
      }),
    );
    const answerFrom = (runs: string) => sql`
      SELECT substr(json_extract(answer.payload_json, '$.text'), 1, ${ANSWER_READ_LENGTH})
      FROM json_each(segment.value, ${sql.literal(`'$.${runs}'`)}) AS run
      JOIN orchestration_v2_projection_messages AS answer ON answer.run_id = run.value
      WHERE answer.role = 'assistant'
        AND answer.streaming = 0
        AND trim(json_extract(answer.payload_json, '$.text')) <> ''
      ORDER BY run.key, answer.created_at DESC, answer.message_id DESC
      LIMIT 1
    `;
    const endings = yield* sql<{
      readonly position: number;
      readonly steps: string | null;
      readonly answer: string | null;
      readonly own_answer: string | null;
      readonly failure: string | null;
    }>`
      SELECT
        segment.key AS position,
        (
          SELECT json_extract(plan.payload_json, '$.steps')
          FROM json_each(segment.value, '$.all') AS run
          JOIN orchestration_v2_projection_plans AS plan ON plan.run_id = run.value
          WHERE plan.kind = 'todo_list' AND plan.status <> 'superseded'
          ORDER BY run.key, plan.rowid DESC
          LIMIT 1
        ) AS steps,
        (${answerFrom("all")}) AS answer,
        (${answerFrom("own")}) AS own_answer,
        (
          SELECT json_extract(item.payload_json, '$.failure.message')
          FROM orchestration_v2_projection_turn_items AS item
          WHERE item.run_id = json_extract(segment.value, '$.all[0]')
            AND item.type = 'error'
            AND item.status = 'failed'
          ORDER BY item.ordinal DESC
          LIMIT 1
        ) AS failure
      FROM json_each(${runLists}) AS segment
    `;
    const endingAt = new Map(endings.map((ending) => [ending.position, ending]));
    const entries = segments.map((segment, position): Entry => {
      const { first, followUps } = segment;
      const state = stateOfRuns(segment);
      const ending = endingAt.get(position);
      const steps = ending?.steps ? Option.getOrUndefined(readSteps(ending.steps)) : undefined;
      const item: WorkLogItem = {
        id: first.run_id,
        state,
        verified: false,
        instruction: cut(first.instruction ?? ""),
        ...(steps?.length ? { steps } : {}),
        summary:
          state === "failed"
            ? (ending?.failure ?? null)
            : state === "done" && ending?.answer != null
              ? closingWords(ending.answer)
              : null,
        followUps,
        source: {
          surface: "code",
          title: first.title,
          projectId: ProjectId.make(first.project_id),
          threadId: ThreadId.make(first.thread_id),
          messageId: first.message_id === null ? null : MessageId.make(first.message_id),
        },
        requestedAt: first.requested_at,
        finishedAt: isOver(state) ? segment.runs.at(-1)!.completed_at : null,
      };
      const answers = new Set([ending?.own_answer, ending?.answer].filter((text) => text != null));
      return { item, answers: [...answers] };
    });
    return { entries, hasMore: seeds.length > input.limit };
  });

  const readBots = Effect.fn("WorkLog.readBots")(function* (input: {
    readonly limit: number;
    readonly projectId: ProjectId | undefined;
    readonly needle: string | undefined;
  }) {
    const rows = yield* sql<TaskRow>`
      WITH RECURSIVE
        asked AS (
          SELECT task.task_id
          FROM bot_tasks AS task
          JOIN bots AS bot ON bot.bot_id = task.bot_id
          WHERE ${sql.literal(OWNER_TASK_CONDITION)}
            AND task.reply_to_task_id IS NULL
            AND bot.deleted_at IS NULL
            AND ${input.projectId === undefined ? sql`1` : sql`bot.project_id = ${input.projectId}`}
            AND ${matches(input.needle, "task.prompt", "bot.name")}
          ORDER BY task.created_at DESC, task.task_id DESC
          LIMIT ${input.limit + 1}
        ),
        -- What a task led to on the same bot: the owner's answers, and the reports of its parts.
        chain (root_id, task_id) AS (
          SELECT task_id, task_id FROM asked
          UNION
          SELECT chain.root_id, reply.task_id
          FROM chain
          JOIN bot_tasks AS reply ON reply.reply_to_task_id = chain.task_id
          UNION
          SELECT chain.root_id, report.task_id
          FROM chain
          JOIN bot_tasks AS part ON part.delegated_by_task_id = chain.task_id
          JOIN bot_tasks AS report ON report.report_for_task_id = part.task_id
        )
      SELECT
        chain.root_id,
        task.task_id,
        task.bot_id,
        task.prompt,
        task.status,
        task.kind,
        task.outcome,
        task.outcome_detail_json,
        task.reply_excerpt,
        task.failure_detail,
        task.thread_id,
        task.reply_to_task_id,
        task.created_at,
        task.started_at,
        task.completed_at,
        EXISTS (
          SELECT 1
          FROM bot_tasks AS part
          -- A part goes on in the answers to its questions, which are tasks of their own.
          LEFT JOIN bot_tasks AS answer ON answer.continues_task_id = part.task_id
          WHERE part.delegated_by_task_id = task.task_id
            AND (
              part.status NOT IN ('done', 'failed', 'cancelled')
              OR answer.status NOT IN ('done', 'failed', 'cancelled')
            )
        ) AS parts_working,
        bot.name AS title,
        bot.project_id
      FROM chain
      JOIN bot_tasks AS task ON task.task_id = chain.task_id
      JOIN bots AS bot ON bot.bot_id = task.bot_id
    `;
    const asked = rows
      .filter((row) => row.root_id === row.task_id)
      .toSorted((left, right) => right.created_at.localeCompare(left.created_at));
    const beyond = asked[input.limit]?.task_id;
    const entries = chainsOf(rows.filter((row) => row.root_id !== beyond)).map((chain): Entry => {
      const { first, followUps, tasks } = chain;
      const last = tasks.at(-1)!;
      const state = stateOfTasks(chain);
      const item: WorkLogItem = {
        id: first.task_id,
        state,
        verified: state === "done" && last.outcome === "verified",
        instruction: cut(first.prompt),
        summary: isOver(state) || state === "needs_you" ? summaryOfTask(last) : null,
        followUps,
        source: {
          surface: "bot",
          title: first.title,
          projectId: ProjectId.make(first.project_id),
          threadId: first.thread_id === null ? null : ThreadId.make(first.thread_id),
          messageId: null,
          botId: BotId.make(first.bot_id),
          botTaskId: BotTaskId.make(first.task_id),
        },
        requestedAt: first.created_at,
        finishedAt: isOver(state) ? last.completed_at : null,
      };
      return { item, answers: answersOfTask(last) };
    });
    return { entries, hasMore: beyond !== undefined };
  });

  /** Swarms the owner started themselves; one a bot began belongs to the task it came from. */
  const readSwarms = Effect.fn("WorkLog.readSwarms")(function* (input: {
    readonly projectId: ProjectId | undefined;
    readonly needle: string | undefined;
  }) {
    const names = new Map(
      (yield* sql<{ readonly bot_id: string; readonly name: string }>`
        SELECT bot_id, name FROM bots WHERE deleted_at IS NULL
      `).map((bot) => [bot.bot_id, bot.name]),
    );
    return (yield* swarms.list).flatMap((swarm): ReadonlyArray<Entry> => {
      const title = names.get(swarm.botId);
      if (
        swarm.byBot ||
        title === undefined ||
        (input.projectId !== undefined && swarm.projectId !== input.projectId) ||
        (input.needle !== undefined &&
          !`${swarm.goal}\n${title}`.toLowerCase().includes(input.needle))
      ) {
        return [];
      }
      const state: WorkLogState =
        swarm.status === "done" && swarm.outcome === "blocked"
          ? "failed"
          : swarm.status === "done" || swarm.status === "failed" || swarm.status === "stopped"
            ? swarm.status
            : swarm.status === "awaiting_approval" || swarm.needsOwnerCount > 0 || swarm.question
              ? "needs_you"
              : "working";
      const words = isOver(state) ? (swarm.report ?? swarm.summary) : swarm.question?.body;
      const item: WorkLogItem = {
        id: swarm.id,
        state,
        verified: false,
        instruction: cut(swarm.goal),
        summary: words == null ? null : closingWords(words),
        followUps: 0,
        source: {
          surface: "bot",
          title,
          projectId: swarm.projectId,
          threadId: null,
          messageId: null,
          botId: swarm.botId,
          swarmId: swarm.id,
        },
        requestedAt: swarm.createdAt,
        finishedAt: isOver(state) ? swarm.endedAt : null,
      };
      return [{ item, answers: isOver(state) && words != null ? [words] : [] }];
    });
  });

  const look = Effect.fn("WorkLog.look")(
    function* (input: WorkLogSubscribeInput) {
      const nothing = { entries: [], hasMore: false };
      const filter = {
        limit: input.limit,
        projectId: input.projectId,
        needle: input.search?.toLowerCase(),
      };
      const [sessions, bots, led] = yield* Effect.all([
        input.surface === "bot" ? Effect.succeed(nothing) : readSessions(filter),
        input.surface === "code" ? Effect.succeed(nothing) : readBots(filter),
        input.surface === "code" ? Effect.succeed([]) : readSwarms(filter),
      ]);
      const entries = [...sessions.entries, ...bots.entries, ...led].toSorted(
        ({ item: left }, { item: right }) =>
          right.requestedAt.localeCompare(left.requestedAt) || right.id.localeCompare(left.id),
      );
      const shown = entries.slice(0, input.limit);
      const kept = new Map(
        (yield* sql<NoteRow>`
          SELECT entry_id, basis, note_json
          FROM work_notes
          WHERE ${sql.in(
            "entry_id",
            shown.map(({ item }) => item.id),
          )}
        `).map((row) => [row.entry_id, row]),
      );
      return {
        snapshot: {
          items: shown.map(({ item }): WorkLogItem => {
            const note = Option.getOrUndefined(decodeNote(kept.get(item.id)?.note_json));
            return note === undefined ? item : { ...item, note };
          }),
          hasMore: sessions.hasMore || bots.hasMore || entries.length > input.limit,
        } satisfies WorkLogSnapshot,
        unwritten: shown.filter(({ item }) => {
          const note = kept.get(item.id);
          return note === undefined || (item.finishedAt !== null && note.basis !== item.finishedAt);
        }),
      };
    },
    NodeSqliteClient.readOnly,
    Effect.mapError(failed("Could not read what you asked for.")),
  );

  const read: WorkLog["Service"]["read"] = (input) =>
    Effect.map(look(input), ({ snapshot }) => snapshot);

  /** Conversations may go while their notes are written, and nothing is kept of those. */
  const keepNote = ({ item }: Entry, note: WorkNote | null) => sql`
    INSERT INTO work_notes (entry_id, thread_id, bot_id, swarm_id, basis, note_json)
    SELECT
      ${item.id},
      ${item.source.threadId},
      ${item.source.botId ?? null},
      ${item.source.swarmId ?? null},
      ${basisOf(item)},
      ${note === null ? null : encodeNote(note)}
    WHERE ${item.source.botId === undefined ? sql`1` : sql`EXISTS (SELECT 1 FROM bots WHERE bot_id = ${item.source.botId} AND deleted_at IS NULL)`}
      AND ${item.source.swarmId === undefined ? sql`1` : sql`EXISTS (SELECT 1 FROM live_swarms WHERE swarm_id = ${item.source.swarmId})`}
    ON CONFLICT (entry_id) DO UPDATE SET
      basis = excluded.basis,
      note_json = COALESCE(excluded.note_json, note_json)
  `;

  const lookAndNote = Effect.fnUntraced(function* (input: WorkLogSubscribeInput) {
    const { snapshot, unwritten } = yield* look(input);
    yield* notes.write({
      entries: unwritten.map((entry) => ({ ...entry, id: entry.item.id })),
      promptFor: (entries) =>
        workNotesPrompt(entries.map(({ answers, item }) => ({ asked: item.instruction, answers }))),
      keep: (entries, written) =>
        Effect.forEach(
          entries,
          (entry, index) => keepNote(entry, workNoteAt(written.notes, index)),
          { discard: true },
        ).pipe(sql.withTransaction),
    });
    return (yield* notes.isWriting) ? { ...snapshot, tidying: true } : snapshot;
  });

  const subscribe: WorkLog["Service"]["subscribe"] = (input) =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Taken before the first read, so nothing that moves on meanwhile is missed.
        const afterSequence = yield* eventSink.latestSequence();
        const bots = yield* botChanges.subscribe;
        const written = yield* notes.subscribe;
        const moved = (
          eventType:
            | "plan.updated"
            | "run.updated"
            | "runtime-request.updated"
            | "subagent.updated",
        ) => eventSink.stream({ afterSequence, eventType }).pipe(Stream.map(() => undefined));
        return Stream.mergeAll(
          [
            moved("plan.updated"),
            moved("run.updated"),
            moved("runtime-request.updated"),
            moved("subagent.updated"),
            bots,
            written,
          ],
          { concurrency: "unbounded" },
        ).pipe(
          Stream.buffer({ capacity: 1, strategy: "sliding" }),
          (moves) => Stream.concat(Stream.succeed(undefined), moves),
          Stream.flatMap(() =>
            Stream.concat(
              Stream.fromEffect(lookAndNote(input)),
              Stream.drain(Stream.fromEffect(Effect.sleep(REFRESH_INTERVAL))),
            ),
          ),
          Stream.changesWith((before, now) => Equal.equals(before, now)),
        );
      }),
    ).pipe(Stream.mapError(failed("Could not follow what you asked for.")));

  return WorkLog.of({ subscribe, read });
});

export const layer = Layer.effect(WorkLog, make);
