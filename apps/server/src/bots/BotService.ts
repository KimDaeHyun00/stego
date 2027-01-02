// Bots are durable agents a user names, binds to a project and feeds prompts. Enqueueing wakes the
// dispatcher synchronously so the mutation returns the task's dispatch state, while turn completion
// and later queue progress stay in the dispatcher.
import {
  Bot,
  BotError,
  BOT_CHARACTER_HUES,
  BOT_LOOK_AROUND_DEFAULT,
  BotId,
  type BotRoutine,
  type BotRoutineId,
  type BotSwarmRoute,
  BotSwarmRoutes,
  BotTask,
  BotTaskAttachments,
  BotTaskId,
  BotTaskStop,
  type BotHireMember,
  type BotSuggestion,
  BotSuggestionId,
  type BotSuggestionStartInput,
  BOT_SUGGESTION_TITLE_MAX_LENGTH,
  CompletionReceipt,
  OrchestrationV2ProviderFailure,
  DEFAULT_BOT_PURPOSE,
  type BotCreateInput,
  type BotDeleteInput,
  type BotDeleteResult,
  type BotFileReadInput,
  type BotFileReadResult,
  type BotFileWriteInput,
  type BotFileWriteResult,
  type BotListResult,
  BotSubscriptionSnapshot,
  type BotMutationResult,
  type BotStopInput,
  type BotStopResult,
  type BotTaskApproveInput,
  type BotTaskCancelInput,
  type BotTaskEnqueueInput,
  type BotTaskListInput,
  type BotUsageBoardInput,
  type BotUsageBoardResult,
  type BotUsageInput,
  type BotUsageResult,
  type BotTaskListResult,
  type BotTaskMutationResult,
  type BotTaskRejectInput,
  type BotUpdateInput,
  hireMembers,
  IntentCheck,
  ModelSelection,
  type ProjectId,
} from "@stego-dev/contracts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Digest from "effect/crypto/Digest";
import * as Exit from "effect/Exit";

import { isOver, jobOf, openWork, stopsFrom } from "@stego-dev/shared/botWork";
import * as NodeSqliteClient from "@stego-dev/shared/nodeSqliteClient";
import { stopWord } from "@stego-dev/shared/stopWord";
import { botFileName, botHomeDir, skillOfFile } from "./botHome.ts";
import * as BotKnowledge from "./BotKnowledge.ts";
import { scanLearned, skillDescription } from "./botLearning.ts";
import { foldSqlUsageRow, summarizeBotUsage } from "./botUsage.ts";
import { summarizeBotUsageBoard, type BoardTaskRow, type BoardTurnRow } from "./botUsageBoard.ts";
import { attributeTurnsToTasks, type TaskUsageTurnRow } from "./botTaskUsage.ts";
import type { RateTable } from "../usage/usagePricing.ts";
import {
  BOT_ROUTINE_COLUMNS,
  decodeBotRoutineRow,
  routineOfTask,
  routineTaskPrefix,
  type BotRoutineRow,
} from "./botRoutineRow.ts";
import {
  BOT_SUGGESTION_COLUMNS,
  BotHireJson,
  decodeBotSuggestionRow,
  type BotSuggestionRow,
} from "./botSuggestionRow.ts";
import { botProse } from "./botProse.ts";
import {
  encodeLookAroundSettingsJson,
  lookAroundSettingsFromJson,
  nextLookAroundRunAt,
  SUGGESTION_GONE,
} from "./botLookAround.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ServerConfig from "../config.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as AttachmentClaims from "../orchestration-v2/AttachmentClaims.ts";
import { mayStillRunRemotely } from "../orchestration-v2/ProjectionStore.ts";
import * as BotDispatcher from "./BotDispatcher.ts";
import { botReaches } from "./botReach.ts";
import * as BotChangeEvents from "./BotChangeEvents.ts";

/** The character that looks least like the bots already there. */
function newFace(taken: ReadonlyArray<number>): number {
  const free = BOT_CHARACTER_HUES.filter((hue) => !taken.includes(hue));
  const apart = (hue: number) =>
    Math.min(180, ...taken.map((other) => Math.abs(((other - hue + 540) % 360) - 180)));
  return (free.length === 0 ? BOT_CHARACTER_HUES : free).reduce((best, hue) =>
    apart(hue) > apart(best) ? hue : best,
  );
}

export class BotService extends Context.Service<
  BotService,
  {
    readonly list: () => Effect.Effect<BotListResult, BotError>;
    /**
     * The roster and every task, re-read after each committed write to the bots tables. With
     * `taskChanges`, later frames leave out what had ended before the last one.
     */
    readonly subscribe: (taskChanges?: boolean) => Stream.Stream<BotSubscriptionSnapshot, BotError>;
    readonly create: (input: BotCreateInput) => Effect.Effect<BotMutationResult, BotError>;
    readonly update: (input: BotUpdateInput) => Effect.Effect<BotMutationResult, BotError>;
    /**
     * Takes the bot out of every list, then ends its work and clears away its threads, tasks and
     * home. A live swarm refuses it; the finished ones it led are the caller's to remove, because
     * their service stands above this one.
     */
    readonly delete: (
      input: BotDeleteInput,
    ) => Effect.Effect<
      BotDeleteResult,
      BotError,
      FileSystem.FileSystem | Path.Path | ServerConfig.ServerConfig
    >;
    readonly listTasks: (input: BotTaskListInput) => Effect.Effect<BotTaskListResult, BotError>;
    /** Whether the task's turns used a tool, other than those for asking other bots. */
    readonly didWork: (id: BotTaskId) => Effect.Effect<boolean, BotError>;
    /**
     * Per-bot burn. The caller reads the pricing snapshot itself (the usage service sits outside
     * this layer graph) and passes it in; cost fields come out null when no table was loaded.
     */
    readonly usage: (
      input: BotUsageInput,
      pricing: { readonly table: RateTable; readonly overrides: RateTable },
    ) => Effect.Effect<BotUsageResult, BotError>;
    /**
     * Cross-bot burn for the home board. Same pricing hand-off as usage; the window is fixed at
     * 14 days so the chart and the ranking always read off the same timeline.
     */
    readonly usageBoard: (
      input: BotUsageBoardInput,
      pricing: { readonly table: RateTable; readonly overrides: RateTable },
    ) => Effect.Effect<BotUsageBoardResult, BotError>;
    /** What waits for the owner's word. */
    readonly listSuggestions: () => Effect.Effect<ReadonlyArray<BotSuggestion>, BotError>;
    /** The routines of every bot, the oldest first. */
    readonly listRoutines: () => Effect.Effect<ReadonlyArray<BotRoutine>, BotError>;
    /**
     * The owner's word on a suggestion. Starting an idea queues its ask, and starting a request for
     * new bots makes all of them or none. The bot that asked for them goes on with `message` either
     * way, unless `saidIn` is a turn of that same conversation. A change to what a bot keeps is
     * saved, or taken back by dismissing it later, and queues nothing.
     */
    readonly decideSuggestion: (
      decision: "started" | "dismissed",
      input: BotSuggestionStartInput,
      saidIn?: BotTask,
    ) => Effect.Effect<void, BotError>;
    /**
     * Asks the owner for new bots, `members` in the order they are to be made. It takes the place
     * of what the same conversation asked before; a retried call finds the request it already made.
     */
    readonly requestHire: (input: {
      readonly botId: BotId;
      readonly members: ReadonlyArray<BotHireMember>;
      readonly why: string;
      readonly forTask: BotTask;
    }) => Effect.Effect<
      { readonly id: BotSuggestionId; readonly replaced: string | null },
      BotError
    >;
    readonly learn: BotKnowledge.BotKnowledge["Service"]["propose"];
    /** `routineId` marks a routine's run, which is not something the owner just asked for. */
    readonly enqueueTask: (
      input: BotTaskEnqueueInput & { readonly routineId?: BotRoutineId },
    ) => Effect.Effect<
      BotTaskMutationResult,
      BotError,
      FileSystem.FileSystem | ServerConfig.ServerConfig | DocumentText.DocumentText
    >;
    /**
     * One bot assigning work to another. The caller passes the delegating task for lineage so the
     * completion can report back; cycle and existence checks with agent-facing codes live in the
     * MCP layer above. A client request key makes the task id deterministic, so a retried call
     * returns the task it already queued instead of duplicating the work.
     */
    readonly delegateTask: (input: {
      readonly targetBotId: BotId;
      readonly prompt: string;
      readonly kind: "chat" | "task";
      readonly sourceBotId: BotId;
      readonly sourceTaskId: BotTaskId;
      readonly clientRequestId?: string | undefined;
    }) => Effect.Effect<{ readonly task: BotTask; readonly replayed: boolean }, BotError>;
    /**
     * Adds to work that one bot gave another and that is not over. What waits takes it into its
     * assignment, what runs reads it at its next step, and work that is all with others has a turn
     * for it. Returns false when the work was over, and then adds nothing.
     */
    readonly addToTask: (input: {
      /** The turn that adds it. */
      readonly source: BotTask;
      readonly sourceName: string;
      readonly assignmentId: BotTaskId;
      readonly prompt: string;
    }) => Effect.Effect<boolean, BotError>;
    /** Tells the bot that gave this work something from the middle of it. The result still comes. */
    readonly tellGiver: (input: {
      /** The turn that tells it. */
      readonly source: BotTask;
      /** The turn that had handed the work on. */
      readonly giver: BotTask;
      readonly prompt: string;
    }) => Effect.Effect<void, BotError>;
    readonly cancelTask: (
      input: BotTaskCancelInput,
    ) => Effect.Effect<BotTaskMutationResult, BotError>;
    /**
     * Stops all that is left of the named work, also what it handed on to other bots, and returns its
     * turns as they were, with those that were over. Nothing open returns none. `by` is the turn that
     * does it, which goes on itself; without one it is the owner, with a typed `message` or a button.
     */
    readonly stopWork: (input: {
      readonly isNamed: (task: BotTask) => boolean;
      readonly by?: BotTask;
      readonly reason?: string;
      readonly message?: BotTaskId;
    }) => Effect.Effect<ReadonlyArray<BotTask>, BotError>;
    /** The owner's way to `stopWork`: what one turn of a bot is about (`stopsFrom`), or all it has. */
    readonly stop: (input: BotStopInput) => Effect.Effect<BotStopResult, BotError>;
    readonly approveTask: (
      input: BotTaskApproveInput,
    ) => Effect.Effect<BotTaskMutationResult, BotError>;
    readonly rejectTask: (
      input: BotTaskRejectInput,
    ) => Effect.Effect<BotTaskMutationResult, BotError>;
    /**
     * What the bot keeps, as the owner approved it. Reading seeds the home first so a bot that
     * has never run still shows its starter SOUL.md instead of an error.
     */
    readonly readFile: (input: BotFileReadInput) => Effect.Effect<BotFileReadResult, BotError>;
    /**
     * Writes one file with optimistic concurrency: when `baseContent` is present and no longer
     * is the approved text the write is refused (`conflict: true`) rather than silently dropping
     * whichever side saved first. Omitting it forces the write.
     */
    readonly writeFile: (input: BotFileWriteInput) => Effect.Effect<BotFileWriteResult, BotError>;
  }
>()("stego/bots/BotService") {}

function botError(
  message: string,
  input?: { botId?: BotId; taskId?: BotTaskId; reason?: BotError["reason"]; cause?: unknown },
) {
  return new BotError({
    message,
    ...(input?.botId === undefined ? {} : { botId: input.botId }),
    ...(input?.taskId === undefined ? {} : { taskId: input.taskId }),
    ...(input?.reason === undefined ? {} : { reason: input.reason }),
    ...(input?.cause === undefined ? {} : { cause: input.cause }),
  });
}

interface BotRow {
  readonly bot_id: string;
  readonly name: string;
  readonly purpose: string;
  readonly avatar_seed: string;
  readonly avatar_hue: number;
  readonly project_id: string;
  readonly model_selection_json: string | null;
  readonly review_model_selection_json: string | null;
  readonly swarm_routes_json: string | null;
  readonly plan_gate: number;
  readonly review_gate: number;
  readonly runtime_mode: string;
  readonly role: string;
  readonly look_around_json: string | null;
  readonly look_around_next_run_at: string | null;
  readonly look_around_last_run_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
  readonly archived_at: string | null;
}

interface BotTaskRow {
  readonly task_id: string;
  readonly bot_id: string;
  readonly ordinal: number;
  readonly prompt: string;
  readonly status: string;
  readonly thread_id: string | null;
  readonly plan_text: string | null;
  readonly outcome: string | null;
  readonly outcome_detail_json: string | null;
  readonly kind: string;
  readonly reply_excerpt: string | null;
  readonly failure_detail: string | null;
  readonly attachments_json: string | null;
  readonly reply_to_task_id: string | null;
  readonly delegated_by_task_id: string | null;
  readonly report_for_task_id: string | null;
  readonly review_round: number;
  readonly review_for_task_id: string | null;
  readonly continues_task_id: string | null;
  readonly model_selection_json: string | null;
  // Only the reads of a task carry these: no row that changes here has them.
  readonly stop_json?: string | null;
  readonly interim?: number;
  readonly joined_task_id?: string | null;
  readonly created_at: string;
  readonly started_at: string | null;
  readonly completed_at: string | null;
}

const decodeBot = Schema.decodeUnknownEffect(Bot);
const decodeBotTask = Schema.decodeUnknownEffect(BotTask);
const ModelSelectionJson = Schema.fromJsonString(ModelSelection);
const CompletionReceiptJson = Schema.fromJsonString(CompletionReceipt);
const ProviderFailureJson = Schema.fromJsonString(OrchestrationV2ProviderFailure);
const decodeProviderFailureJson = Schema.decodeUnknownEffect(ProviderFailureJson);
const decodeTaskAttachments = Schema.decodeUnknownEffect(Schema.fromJsonString(BotTaskAttachments));
const decodeCompletionReceiptJson = Schema.decodeUnknownEffect(CompletionReceiptJson);
const decodeModelSelectionJson = Schema.decodeUnknownEffect(ModelSelectionJson);
const NullOrModelSelectionJson = Schema.fromJsonString(Schema.NullOr(ModelSelection));
const decodeNullOrModelSelectionJson = Schema.decodeUnknownEffect(NullOrModelSelectionJson);
// Encoding a decoded selection is total; the stringify inside cannot throw for one.
const encodeModelSelectionJson = Schema.encodeSync(ModelSelectionJson);
const encodeIntentCheckJson = Schema.encodeSync(Schema.fromJsonString(IntentCheck));
const decodeTaskStopJson = Schema.decodeUnknownEffect(Schema.fromJsonString(BotTaskStop));
const encodeTaskStopJson = Schema.encodeSync(
  Schema.fromJsonString(
    Schema.Struct({ ...BotTaskStop.fields, messageTaskId: Schema.optionalKey(BotTaskId) }),
  ),
);
const encodeTaskIds = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));
const encodeTaskCursors = Schema.encodeSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Number)),
);
const encodeOptionalModelSelectionJson = (selection: ModelSelection | null | undefined) =>
  selection === null || selection === undefined ? null : encodeModelSelectionJson(selection);
const BotSwarmRoutesJson = Schema.fromJsonString(BotSwarmRoutes);
const decodeSwarmRoutes = Schema.decodeUnknownEffect(BotSwarmRoutes);
const decodeSwarmRoutesJson = Schema.decodeUnknownEffect(BotSwarmRoutesJson);
const encodeSwarmRoutesJson = Schema.encodeSync(BotSwarmRoutesJson);
const encodeOptionalSwarmRoutesJson = (routes: ReadonlyArray<BotSwarmRoute> | undefined) =>
  routes === undefined || routes.length === 0 ? null : encodeSwarmRoutesJson(routes);

const dedupeSwarmRoutes = (routes: ReadonlyArray<BotSwarmRoute>): ReadonlyArray<BotSwarmRoute> => {
  const seen = new Set<string>();
  const unique: Array<BotSwarmRoute> = [];
  for (const route of routes) {
    if (seen.has(route.id)) continue;
    seen.add(route.id);
    unique.push(route);
  }
  return unique;
};

const validateSwarmRoutesInput = Effect.fn("BotService.validateSwarmRoutesInput")(function* (
  routes: ReadonlyArray<BotSwarmRoute> | undefined,
  botId?: BotId,
) {
  if (routes === undefined) return [];
  const decoded = yield* decodeSwarmRoutes(routes).pipe(
    Effect.mapError((cause) =>
      botError("Invalid swarm routes.", {
        ...(botId === undefined ? {} : { botId }),
        cause,
      }),
    ),
  );
  const seen = new Set<string>();
  for (const route of decoded) {
    if (seen.has(route.id)) {
      return yield* botError(
        `Duplicate swarm route id "${route.id}".`,
        botId === undefined ? undefined : { botId },
      );
    }
    seen.add(route.id);
  }
  return decoded;
});

const encodeHireJson = Schema.encodeSync(BotHireJson);

/** A bot waits for the owner on at most this many proposals, as many as Crewly's team leads get. */
const MAX_OPEN_HIRES = 2;

/** Every name if they fit in a title, or else the first and how many more: "Ada +11". */
function teamName(names: ReadonlyArray<string>): string {
  const all = names.join(", ");
  if (all.length <= BOT_SUGGESTION_TITLE_MAX_LENGTH) return all;
  return `${names[0]!.slice(0, BOT_SUGGESTION_TITLE_MAX_LENGTH - 5).trimEnd()} +${names.length - 1}`;
}

const withoutFaces = (members: ReadonlyArray<BotHireMember>) =>
  members.map(({ avatarHue: _, ...member }) => member);

/** The work another bot assigned that a turn belongs to, null for the owner's own. */
const assignmentOf = (task: BotTask): BotTaskId | null =>
  task.continuesTaskId ?? (task.delegatedByTaskId === undefined ? null : task.id);

/** Whether two turns of a bot share a thread and its work. The chief has one thread for all it says. */
const sameConversation = (bot: Bot, one: BotTask, other: BotTask): boolean =>
  assignmentOf(one) === assignmentOf(other) && (bot.role === "chief" || one.kind === other.kind);

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  const managedFolders = yield* ManagedProjectFolders.ManagedProjectFolders;
  const dispatcher = yield* BotDispatcher.BotDispatcher;
  const changeEvents = yield* BotChangeEvents.BotChangeEvents;
  const knowledge = yield* BotKnowledge.BotKnowledge;

  const isoNow = Effect.map(DateTime.now, (now) => DateTime.formatIso(DateTime.toUtc(now)));
  /** Wall-clock slots resolve in the server's zone, matching routines and scheduled tasks. */
  const zonedNow = DateTime.withCurrentZoneLocal(DateTime.nowInCurrentZone);

  const newUuid = (message: string) =>
    random.uuidV4().pipe(Effect.mapError((cause) => botError(message, { cause })));

  // Row decodes run per row inside list and lookup operations that already own the span.
  const decodeBotRow = Effect.fnUntraced(
    function* (row: BotRow) {
      const modelSelection =
        row.model_selection_json === null
          ? null
          : yield* decodeModelSelectionJson(row.model_selection_json);
      const reviewModelSelection =
        row.review_model_selection_json === null
          ? null
          : yield* decodeModelSelectionJson(row.review_model_selection_json);
      const swarmRoutes =
        row.swarm_routes_json === null
          ? []
          : dedupeSwarmRoutes(yield* decodeSwarmRoutesJson(row.swarm_routes_json));
      return yield* decodeBot({
        id: row.bot_id,
        name: row.name,
        purpose: row.purpose,
        avatarSeed: row.avatar_seed,
        avatarHue: row.avatar_hue,
        projectId: row.project_id,
        role: row.role,
        modelSelection,
        reviewModelSelection,
        swarmRoutes,
        planGate: row.plan_gate !== 0,
        reviewGate: row.review_gate !== 0,
        runtimeMode: row.runtime_mode,
        lookAround: {
          ...(lookAroundSettingsFromJson(row.look_around_json) ?? {
            enabled: false,
            every: "every-4h" as const,
            weekdaysOnly: true,
            focus: "",
          }),
          lastRunAt: row.look_around_last_run_at,
          nextRunAt: row.look_around_next_run_at,
        },
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        archivedAt: row.archived_at,
      });
    },
    (effect, row) =>
      effect.pipe(
        Effect.mapError((cause) =>
          botError("Could not decode bot row.", { botId: BotId.make(row.bot_id), cause }),
        ),
      ),
  );

  const decodeTaskRow = Effect.fnUntraced(
    function* (row: BotTaskRow) {
      const outcomeDetail =
        row.outcome_detail_json === null
          ? null
          : yield* decodeCompletionReceiptJson(row.outcome_detail_json);
      return yield* decodeBotTask({
        id: row.task_id,
        botId: row.bot_id,
        ordinal: row.ordinal,
        prompt: row.prompt,
        status: row.status,
        threadId: row.thread_id,
        plan: botProse(row.plan_text),
        outcome: row.outcome,
        outcomeDetail,
        kind: row.kind,
        replyExcerpt: botProse(row.reply_excerpt),
        failureDetail:
          row.failure_detail === null ? null : yield* decodeProviderFailureJson(row.failure_detail),
        ...(row.attachments_json === null
          ? {}
          : { attachments: yield* decodeTaskAttachments(row.attachments_json) }),
        ...(row.reply_to_task_id === null ? {} : { replyToTaskId: row.reply_to_task_id }),
        ...(row.delegated_by_task_id === null
          ? {}
          : { delegatedByTaskId: row.delegated_by_task_id }),
        ...(row.report_for_task_id === null ? {} : { reportForTaskId: row.report_for_task_id }),
        reviewRound: row.review_round,
        ...(row.review_for_task_id === null ? {} : { reviewForTaskId: row.review_for_task_id }),
        ...(row.continues_task_id === null ? {} : { continuesTaskId: row.continues_task_id }),
        ...routineOfTask(row.task_id),
        ...(row.model_selection_json === null
          ? {}
          : { modelSelection: yield* decodeNullOrModelSelectionJson(row.model_selection_json) }),
        ...(row.stop_json ? { stop: yield* decodeTaskStopJson(row.stop_json) } : {}),
        ...(row.interim ? { interim: true } : {}),
        ...(row.joined_task_id ? { joinedTaskId: row.joined_task_id } : {}),
        createdAt: row.created_at,
        startedAt: row.started_at,
        completedAt: row.completed_at,
      });
    },
    (effect, row) =>
      effect.pipe(
        Effect.mapError((cause) =>
          botError("Could not decode bot task row.", {
            taskId: BotTaskId.make(row.task_id),
            cause,
          }),
        ),
      ),
  );

  const findBotRow = Effect.fn("BotService.findBotRow")(function* (id: BotId) {
    const rows = yield* sql<BotRow>`
      SELECT
        bot_id,
        name,
        purpose,
        avatar_seed,
        avatar_hue,
        project_id,
        model_selection_json,
        review_model_selection_json,
        swarm_routes_json,
        plan_gate,
        review_gate,
        runtime_mode,
        role,
        look_around_json,
        look_around_next_run_at,
        look_around_last_run_at,
        created_at,
        updated_at,
        archived_at
      FROM bots
      WHERE bot_id = ${id}
        AND deleted_at IS NULL
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => botError("Could not load bot.", { botId: id, cause })),
    );
    return rows[0];
  });

  const loadBot = Effect.fn("BotService.loadBot")(function* (id: BotId) {
    const row = yield* findBotRow(id);
    if (row === undefined) {
      return yield* botError("Bot not found.", { botId: id });
    }
    return yield* decodeBotRow(row);
  });

  const list: BotService["Service"]["list"] = Effect.fn("BotService.list")(function* () {
    const rows = yield* sql<BotRow>`
      SELECT
        bot_id,
        name,
        purpose,
        avatar_seed,
        avatar_hue,
        project_id,
        model_selection_json,
        review_model_selection_json,
        swarm_routes_json,
        plan_gate,
        review_gate,
        runtime_mode,
        role,
        look_around_json,
        look_around_next_run_at,
        look_around_last_run_at,
        created_at,
        updated_at,
        archived_at
      FROM bots
      WHERE deleted_at IS NULL
      -- A roster reads as a team: first hired first, and the order never moves under the pointer.
      ORDER BY created_at ASC, bot_id ASC
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => botError("Could not list bots.", { cause })),
    );
    const bots = yield* Effect.forEach(rows, decodeBotRow, { concurrency: 1 });
    return { bots } satisfies BotListResult;
  });

  // The partial indexes allow one captain per project and one chief over them all. Whoever takes
  // the seat asks the sitting bot to step down in the same write, rather than failing on them.
  const clearSeat = (bot: Pick<Bot, "id" | "role" | "projectId">, now: string) =>
    bot.role === "teammate"
      ? Effect.succeed([])
      : sql<{ readonly bot_id: string }>`
          UPDATE bots
          SET role = 'teammate',
              updated_at = ${now}
          WHERE role = ${bot.role}
            AND (role = 'chief' OR project_id = ${bot.projectId})
            AND archived_at IS NULL
            AND bot_id <> ${bot.id}
          RETURNING bot_id
        `;

  // A captain that leaves its team hands it to whoever has been there longest, because the master
  // reaches a project only through its captain.
  const handSeatOver = (projectId: ProjectId, now: string) =>
    sql<{ readonly bot_id: string }>`
      UPDATE bots
      SET role = 'master', updated_at = ${now}
      WHERE bot_id = (
        SELECT bot_id
        FROM bots
        WHERE project_id = ${projectId}
          AND role = 'teammate'
          AND archived_at IS NULL
        ORDER BY created_at ASC, bot_id ASC
        LIMIT 1
      )
      RETURNING bot_id
    `;

  const scratchProjectId = managedFolders.ensureScratchProject.pipe(
    Effect.map(({ projectId }) => projectId),
    // Scratch errors are built for the user, so their messages carry through.
    Effect.mapError((cause) => botError(cause.message, { cause })),
  );

  /** Whether the bot in `bots b` leads a live swarm or works in one. */
  const inLiveSwarm = sql`
    EXISTS (
      SELECT 1
      FROM live_swarms swarm
      LEFT JOIN live_swarm_rows member
        ON member.swarm_id = swarm.swarm_id
        AND member.kind = 'member'
        AND json_extract(member.payload_json, '$.state') IS NOT 'retired'
      WHERE swarm.status IN ('planning', 'awaiting_approval', 'running')
        AND b.bot_id IN (swarm.bot_id, json_extract(member.payload_json, '$.botId'))
    )
  `;

  // What a bot has to finish belongs to the project it is in: its own turns, whatever it handed
  // on, however far down, a bot it asked the owner for, and a swarm it is part of.
  const findBusy = Effect.fn("BotService.findBusy")(function* (ids: ReadonlyArray<string>) {
    const rows = yield* sql<{ readonly bot_id: string; readonly name: string }>`
      WITH RECURSIVE unfinished(task_id) AS (
        SELECT t.task_id
        FROM bot_tasks t
        JOIN bots b ON b.bot_id = t.bot_id
        WHERE t.status IN ('planning', 'active')
          -- An archived bot starts none of these, so nobody waits for them.
          OR (t.status IN ('queued', 'awaiting_approval', 'reviewing') AND b.archived_at IS NULL)
        UNION
        SELECT json_extract(hire_json, '$.forTaskId')
        FROM bot_suggestions
        WHERE status = 'pending' AND hire_json IS NOT NULL
        UNION
        SELECT a.delegated_by_task_id
        FROM unfinished
        JOIN bot_tasks t ON t.task_id = unfinished.task_id
        JOIN bot_tasks a ON a.task_id = COALESCE(t.continues_task_id, t.task_id)
        WHERE a.delegated_by_task_id IS NOT NULL
      )
      SELECT b.bot_id, b.name
      FROM bots b
      WHERE ${sql.in("b.bot_id", ids)}
        AND (
          EXISTS (
            SELECT 1
            FROM unfinished
            JOIN bot_tasks t ON t.task_id = unfinished.task_id
            WHERE t.bot_id = b.bot_id
          )
          OR ${inLiveSwarm}
        )
      LIMIT 1
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => botError("Could not load the bots' work.", { cause })),
    );
    return rows[0];
  });

  const facesInUse = sql<{ readonly avatar_hue: number }>`
    SELECT avatar_hue FROM bots WHERE archived_at IS NULL
  `.pipe(Effect.map((rows) => rows.map((row) => row.avatar_hue)));

  const addBot = Effect.fn("BotService.addBot")(function* (input: BotCreateInput) {
    const projectId =
      // The chief stands over every project, so it lives in none of them.
      (input.role === "chief" ? undefined : input.projectId) ?? (yield* scratchProjectId);
    const id = BotId.make(`bot:${yield* newUuid("Could not generate bot id.")}`);
    const avatarSeedBytes = yield* random
      .randomBytes(8)
      .pipe(Effect.mapError((cause) => botError("Could not generate bot avatar.", { cause })));
    const now = yield* isoNow;
    const swarmRoutes = yield* validateSwarmRoutesInput(input.swarmRoutes, id);
    const bot = yield* sql
      .withTransaction(
        Effect.gen(function* () {
          // Without an explicit role the team hires its own coordinator: a project without an
          // active captain makes the next bot its captain, and later ones join as teammates. Read
          // inside the write, so bots that a master adds side by side get one captain between them.
          const captains = yield* sql`
            SELECT bot_id
            FROM bots
            WHERE project_id = ${projectId}
              AND role = 'master'
              AND archived_at IS NULL
          `;
          const avatarHue = input.avatarHue ?? newFace(yield* facesInUse);
          const bot: Bot = {
            id,
            name: input.name.trim(),
            purpose:
              input.purpose !== undefined && input.purpose.trim().length > 0
                ? input.purpose.trim()
                : DEFAULT_BOT_PURPOSE,
            avatarSeed: Buffer.from(avatarSeedBytes).toString("hex"),
            avatarHue,
            projectId,
            role: input.role ?? (captains.length === 0 ? "master" : "teammate"),
            modelSelection: input.modelSelection ?? null,
            reviewModelSelection: input.reviewModelSelection ?? null,
            swarmRoutes,
            planGate: input.planGate ?? false,
            reviewGate: input.reviewGate ?? false,
            runtimeMode: input.runtimeMode ?? "full-access",
            // New bots start with look-around off: scanning spends tokens on a schedule, so it is
            // the owner's explicit choice, never a default they did not ask for.
            lookAround: BOT_LOOK_AROUND_DEFAULT,
            createdAt: now,
            updatedAt: now,
            archivedAt: null,
          };
          yield* clearSeat(bot, now);
          yield* sql`
          INSERT INTO bots ${sql.insert({
            bot_id: bot.id,
            name: bot.name,
            purpose: bot.purpose,
            avatar_seed: bot.avatarSeed,
            avatar_hue: bot.avatarHue,
            project_id: bot.projectId,
            role: bot.role,
            model_selection_json:
              bot.modelSelection === null ? null : encodeModelSelectionJson(bot.modelSelection),
            review_model_selection_json: encodeOptionalModelSelectionJson(bot.reviewModelSelection),
            swarm_routes_json: encodeOptionalSwarmRoutesJson(bot.swarmRoutes),
            plan_gate: bot.planGate ? 1 : 0,
            review_gate: bot.reviewGate ? 1 : 0,
            runtime_mode: bot.runtimeMode,
            created_at: bot.createdAt,
            updated_at: bot.updatedAt,
            archived_at: null,
          })}
        `;
          return bot;
        }),
      )
      .pipe(Effect.mapError((cause) => botError("Could not save bot.", { botId: id, cause })));
    yield* changeEvents.notify;
    return bot;
  });

  const addCopy = Effect.fn("BotService.addCopy")(function* (copyOf: BotId, input: BotCreateInput) {
    // Before the transaction, which could take back a question, but not what became of the file.
    yield* knowledge.reconcile(yield* loadBot(copyOf));
    const bot = yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const original = yield* loadBot(copyOf);
          const { reviewGate, reviewModelSelection, runtimeMode } = original;
          const bot = yield* addBot({ reviewGate, reviewModelSelection, runtimeMode, ...input });
          yield* knowledge.copy(original, bot);
          return bot;
        }),
      )
      .pipe(
        Effect.catchTags({
          SqlError: (cause) => Effect.fail(botError("Could not save bot.", { cause })),
        }),
      );
    // Whoever read the bots on the signal of `addBot` did not find this one yet.
    yield* changeEvents.notify;
    return bot;
  });

  const create: BotService["Service"]["create"] = Effect.fn("BotService.create")(function* ({
    copyOf,
    ...input
  }) {
    const bot = yield* copyOf === undefined ? addBot(input) : addCopy(copyOf, input);
    // A card may ask for this very bot, and the owner made it by hand instead.
    const cards = yield* sql<{ readonly suggestion_id: string }>`
      SELECT s.suggestion_id
      FROM bot_suggestions s
      JOIN bots b ON b.bot_id = s.bot_id AND b.archived_at IS NULL
      WHERE s.status = 'pending'
        AND json_extract(s.hire_json, '$.projectId') = ${bot.projectId}
        AND json_extract(s.hire_json, '$.name') = ${bot.name}
    `.pipe(
      Effect.mapError((cause) =>
        botError("Could not load bot requests.", { botId: bot.id, cause }),
      ),
    );
    yield* Effect.forEach(
      cards,
      (card) => decideSuggestion("started", { id: BotSuggestionId.make(card.suggestion_id) }),
      { discard: true },
    );
    return { bot } satisfies BotMutationResult;
  });

  const update: BotService["Service"]["update"] = Effect.fn("BotService.update")(function* (input) {
    const existing = yield* loadBot(input.id);
    const now = yield* isoNow;
    const archivedAt =
      input.archived === undefined
        ? existing.archivedAt
        : input.archived
          ? (existing.archivedAt ?? now)
          : null;
    const projectId =
      input.role === "chief" ? yield* scratchProjectId : (input.projectId ?? existing.projectId);
    const moves = projectId !== existing.projectId;
    const returns = existing.archivedAt !== null && archivedAt === null;
    const seat = input.role ?? (moves ? "master" : existing.role);
    const sitting =
      (moves || returns) && seat !== "teammate"
        ? yield* sql<{ readonly bot_id: string }>`
            SELECT bot_id
            FROM bots
            WHERE role = ${seat}
              AND (role = 'chief' OR project_id = ${projectId})
              AND archived_at IS NULL
              AND bot_id <> ${existing.id}
          `.pipe(
            NodeSqliteClient.readOnly,
            Effect.mapError((cause) =>
              botError("Could not load project master.", { botId: existing.id, cause }),
            ),
          )
        : [];
    // Unarchiving a former master, or a former chief, while another bot already has the seat must
    // not dead-end: the returning bot steps down to teammate, and so does one that is only sent to
    // another project. Passing the role explicitly still takes the seat in this same write.
    const role = input.role === undefined && sitting.length > 0 ? "teammate" : seat;
    if (moves) {
      // Whoever has to leave the seat trades places, so it changes its project as well.
      const leaving = role === seat ? sitting.map((row) => row.bot_id) : [];
      const busy = yield* findBusy([existing.id, ...leaving]);
      if (busy !== undefined) {
        return yield* botError(
          `${busy.name} still has work to finish in its project. Move it when that is done.`,
          { botId: BotId.make(busy.bot_id), reason: "busy" },
        );
      }
    }
    // Rescheduling is wall-clock absolute, so recomputing on any settings write is idempotent:
    // enabling lands the next waking slot, disabling clears the due marker, and a focus-only
    // edit arrives at the same instant the existing bookkeeping already names.
    const lookAroundSettings = input.lookAround ?? {
      enabled: existing.lookAround.enabled,
      every: existing.lookAround.every,
      weekdaysOnly: existing.lookAround.weekdaysOnly,
      focus: existing.lookAround.focus,
    };
    const zoned = yield* zonedNow;
    const lookAroundNextRunAt =
      input.lookAround === undefined
        ? existing.lookAround.nextRunAt
        : (() => {
            const next = nextLookAroundRunAt(lookAroundSettings, zoned);
            return next === null ? null : DateTime.formatIso(DateTime.toUtc(next));
          })();
    const swarmRoutes =
      input.swarmRoutes === undefined
        ? (existing.swarmRoutes ?? [])
        : yield* validateSwarmRoutesInput(input.swarmRoutes, existing.id);
    const bot: Bot = {
      ...existing,
      lookAround: {
        ...lookAroundSettings,
        lastRunAt: existing.lookAround.lastRunAt,
        nextRunAt: lookAroundNextRunAt,
      },
      name: input.name ?? existing.name,
      purpose:
        input.purpose === undefined
          ? existing.purpose
          : input.purpose.trim().length > 0
            ? input.purpose.trim()
            : DEFAULT_BOT_PURPOSE,
      projectId,
      role,
      modelSelection:
        input.modelSelection === undefined ? existing.modelSelection : input.modelSelection,
      reviewModelSelection:
        input.reviewModelSelection === undefined
          ? (existing.reviewModelSelection ?? null)
          : input.reviewModelSelection,
      swarmRoutes,
      planGate: input.planGate ?? existing.planGate,
      reviewGate: input.reviewGate ?? existing.reviewGate,
      runtimeMode: input.runtimeMode ?? existing.runtimeMode,
      avatarHue: input.avatarHue ?? existing.avatarHue,
      updatedAt: now,
      archivedAt,
    };
    const alsoMoved = yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const [stoodUp] = bot.archivedAt === null ? yield* clearSeat(bot, now) : [];
          const rows = yield* sql`
          UPDATE bots
          SET name = ${bot.name},
              purpose = ${bot.purpose},
              avatar_hue = COALESCE(${input.avatarHue ?? null}, avatar_hue),
              project_id = ${bot.projectId},
              role = ${bot.role},
              model_selection_json = ${bot.modelSelection === null ? null : encodeModelSelectionJson(bot.modelSelection)},
              review_model_selection_json = ${encodeOptionalModelSelectionJson(bot.reviewModelSelection)},
              swarm_routes_json = ${encodeOptionalSwarmRoutesJson(bot.swarmRoutes)},
              plan_gate = ${bot.planGate ? 1 : 0},
              review_gate = ${bot.reviewGate ? 1 : 0},
              runtime_mode = ${bot.runtimeMode},
              look_around_json = ${encodeLookAroundSettingsJson(lookAroundSettings)},
              look_around_next_run_at = ${lookAroundNextRunAt},
              updated_at = ${bot.updatedAt},
              archived_at = ${bot.archivedAt}
          WHERE bot_id = ${bot.id}
            AND deleted_at IS NULL
          RETURNING bot_id
        `;
          // The bot was deleted between the read and the write, so nobody makes room for it.
          if (rows.length === 0) return yield* botError("Bot not found.", { botId: bot.id });
          // An archived bot had no place that somebody could take over.
          if (existing.archivedAt !== null) return stoodUp;
          if (stoodUp !== undefined) {
            yield* sql`
              UPDATE bots
              SET role = ${existing.role}, project_id = ${existing.projectId}
              WHERE bot_id = ${stoodUp.bot_id}
            `;
            return stoodUp;
          }
          const leaves = moves || role === "chief" || bot.archivedAt !== null;
          if (existing.role !== "master" || !leaves) return undefined;
          return (yield* handSeatOver(existing.projectId, now))[0];
        }).pipe(Effect.tap(() => knowledge.reseed(existing, bot))),
      )
      .pipe(
        Effect.mapError((cause) =>
          cause._tag === "BotError"
            ? cause
            : botError("Could not save bot.", { botId: bot.id, cause }),
        ),
      );
    // A restored bot has a queue to go on with. An archived one leaves work undone, and whoever
    // waits for it hears so now. Work that waits for an account need not wait on another model.
    if (
      (existing.archivedAt === null) !== (bot.archivedAt === null) ||
      input.modelSelection !== undefined ||
      input.reviewModelSelection !== undefined
    ) {
      yield* dispatcher.wake(bot.id);
    }
    yield* changeEvents.notify;
    return {
      bot,
      ...(alsoMoved === undefined
        ? {}
        : { alsoMoved: yield* loadBot(BotId.make(alsoMoved.bot_id)) }),
    } satisfies BotMutationResult;
  });

  const deleteBot: BotService["Service"]["delete"] = Effect.fn("BotService.delete")(function* ({
    id,
  }) {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { baseDir } = yield* ServerConfig.ServerConfig;
    const now = yield* isoNow;
    const alsoMoved = yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const bot = yield* loadBot(id);
          const busy =
            yield* sql`SELECT b.bot_id FROM bots b WHERE b.bot_id = ${id} AND ${inLiveSwarm}`;
          if (busy.length > 0) {
            return yield* botError("Stop the swarm first.", { botId: id, reason: "busy" });
          }
          // Only the thread that handed a task to another computer can stop it there.
          const away = yield* sql`
            SELECT helper.subagent_id
            FROM orchestration_v2_projection_subagents helper
            JOIN orchestration_v2_projection_threads thread ON thread.thread_id = helper.thread_id
            WHERE json_extract(thread.payload_json, '$.botId') = ${id}
              AND ${sql.literal(mayStillRunRemotely("helper.payload_json"))}
          `;
          if (away.length > 0) {
            return yield* botError(
              "Stop its work first: a part of it runs in a linked environment.",
              { botId: id, reason: "away" },
            );
          }
          yield* sql`
            UPDATE bots
            SET archived_at = COALESCE(archived_at, ${now}),
                deleted_at = ${now},
                look_around_next_run_at = NULL,
                updated_at = ${now}
            WHERE bot_id = ${id}
          `;
          yield* sql`
            UPDATE bot_tasks
            SET status = 'cancelled',
                outcome = 'cancelled',
                failure_detail = NULL,
                stop_json = ${encodeTaskStopJson({ byTaskId: null, reason: `The owner deleted ${bot.name}.` })},
                completed_at = ${now}
            WHERE bot_id = ${id}
              AND status NOT IN ('done', 'failed', 'cancelled')
          `;
          yield* sql`DELETE FROM bot_routines WHERE bot_id = ${id}`;
          yield* sql`DELETE FROM bot_suggestions WHERE bot_id = ${id}`;
          yield* sql`DELETE FROM bot_files WHERE bot_id = ${id}`;
          yield* sql`DELETE FROM work_link_sources WHERE bot_id = ${id}`;
          yield* sql`DELETE FROM work_notes WHERE bot_id = ${id}`;
          yield* sql`DELETE FROM work_rule_suggestions WHERE bot_id = ${id} AND status <> 'never'`;
          const [next] =
            bot.role === "master" && bot.archivedAt === null
              ? yield* handSeatOver(bot.projectId, now)
              : [];
          return next && (yield* loadBot(BotId.make(next.bot_id)));
        }),
      )
      .pipe(
        Effect.mapError((cause) =>
          cause._tag === "BotError"
            ? cause
            : botError("Could not delete bot.", { botId: id, cause }),
        ),
      );
    yield* changeEvents.notify;
    // The bot is gone from here on, so whatever cannot be cleared away is only logged.
    const clear = <E, R>(effect: Effect.Effect<unknown, E, R>) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("a deleted bot left something behind", { botId: id, cause }),
        ),
      );
    // Whoever waits for its work hears now that nothing comes of it.
    yield* clear(dispatcher.wake(id));
    yield* clear(dispatcher.deleteThreads(id));
    yield* clear(sql`
      DELETE FROM bot_task_inputs
      WHERE task_id IN (SELECT task_id FROM bot_tasks WHERE bot_id = ${id})
    `);
    // Work it was handed or handed on stays: other bots' reports and chats still refer to it.
    yield* clear(sql`
      DELETE FROM bot_tasks
      WHERE bot_id = ${id}
        AND delegated_by_task_id IS NULL
        AND continues_task_id IS NULL
        AND report_for_task_id IS NULL
        AND task_id NOT IN (
          SELECT delegated_by_task_id FROM bot_tasks WHERE delegated_by_task_id IS NOT NULL
        )
    `);
    yield* clear(
      fileSystem.remove(botHomeDir(baseDir, id, path), { recursive: true, force: true }),
    );
    yield* changeEvents.notifyHistory;
    return { id, ...(alsoMoved === undefined ? {} : { alsoMoved }) } satisfies BotDeleteResult;
  });

  const listTasks = Effect.fn("BotService.listTasks")(function* (
    input: BotTaskListInput,
    after?: ReadonlyMap<BotId, number>,
  ) {
    const where =
      after === undefined
        ? sql`${input.botId ?? null} IS NULL OR bot_id = ${input.botId ?? null}`
        : sql`rowid IN (
            SELECT t.rowid FROM json_each(${encodeTaskCursors(Object.fromEntries(after))}) AS cursor
            CROSS JOIN bot_tasks AS t ON t.bot_id = cursor.key AND t.ordinal > cursor.value
          )`;
    const rows = yield* sql<BotTaskRow>`
        SELECT
          task_id,
          bot_id,
          ordinal,
          prompt,
          status,
          thread_id,
          plan_text,
          outcome,
          outcome_detail_json,
          kind,
          reply_excerpt,
          failure_detail,
          attachments_json,
          reply_to_task_id,
          delegated_by_task_id,
          report_for_task_id,
          review_round,
          review_for_task_id,
          continues_task_id,
          model_selection_json,
          stop_json,
          interim,
          joined_task_id,
          created_at,
          started_at,
          completed_at
        FROM bot_tasks
        WHERE ${where}
        ORDER BY bot_id ASC, ordinal ASC
      `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) =>
        botError(
          "Could not list bot tasks.",
          input.botId === undefined ? { cause } : { botId: input.botId, cause },
        ),
      ),
    );
    const tasks = yield* Effect.forEach(rows, decodeTaskRow, { concurrency: 1 });
    return { tasks } satisfies BotTaskListResult;
  });

  // A bot works on one task at a time, so what its thread did in that time belongs to the task.
  const didWork: BotService["Service"]["didWork"] = Effect.fn("BotService.didWork")(function* (id) {
    const rows = yield* sql<{ readonly found: number }>`
      SELECT 1 AS found
      FROM bot_tasks task
      JOIN orchestration_v2_projection_runs run
        ON run.thread_id = task.thread_id
        AND run.requested_at >= task.started_at
        AND (task.completed_at IS NULL OR run.requested_at < task.completed_at)
      JOIN orchestration_v2_projection_turn_items item ON item.run_id = run.run_id
      WHERE task.task_id = ${id}
        AND (
          item.type IN ('command_execution', 'file_change', 'file_search', 'web_search', 'subagent')
          OR (
            item.type = 'dynamic_tool'
            AND COALESCE(json_extract(item.payload_json, '$.toolName'), '') NOT GLOB '*stego*bot_*'
          )
        )
      LIMIT 1
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) =>
        botError("Could not read what a bot task did.", { taskId: id, cause }),
      ),
    );
    return rows.length > 0;
  });

  const loadTask = Effect.fn("BotService.loadTask")(function* (id: BotTaskId) {
    const rows = yield* sql<BotTaskRow>`
      SELECT
        task_id,
        bot_id,
        ordinal,
        prompt,
        status,
        thread_id,
        plan_text,
        outcome,
        outcome_detail_json,
        kind,
        reply_excerpt,
        failure_detail,
        attachments_json,
        reply_to_task_id,
        delegated_by_task_id,
        report_for_task_id,
        review_round,
        review_for_task_id,
        continues_task_id,
        model_selection_json,
        stop_json,
        interim,
        joined_task_id,
        created_at,
        started_at,
        completed_at
      FROM bot_tasks
      WHERE task_id = ${id}
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => botError("Could not load bot task.", { taskId: id, cause })),
    );
    const row = rows[0];
    if (row === undefined) return yield* botError("Bot task not found.", { taskId: id });
    return yield* decodeTaskRow(row);
  });

  // The insert reads the next ordinal in the same statement, so two enqueues cannot share one.
  // User prompts and bot-to-bot delegations both queue through it; they differ only in lineage.
  const insertQueuedTaskRow = (params: {
    readonly id: BotTaskId;
    readonly botId: BotId;
    readonly prompt: string;
    readonly kind: "chat" | "task";
    readonly attachmentsJson: string | null;
    readonly replyToTaskId: BotTaskId | null;
    readonly delegatedByTaskId: BotTaskId | null;
    readonly reportForTaskId: BotTaskId | null;
    /** With `reportForTaskId`: word from the middle of that turn, and not its result. */
    readonly interim?: boolean;
    readonly continuesTaskId: BotTaskId | null;
    readonly modelSelectionJson: string | null;
    readonly routineId?: BotRoutineId | undefined;
    readonly intentCheck?: IntentCheck | undefined;
    readonly now: string;
  }) =>
    sql<BotTaskRow>`
      INSERT INTO bot_tasks (
        task_id,
        bot_id,
        ordinal,
        prompt,
        status,
        thread_id,
        plan_text,
        outcome,
        outcome_detail_json,
        kind,
        reply_excerpt,
        attachments_json,
        reply_to_task_id,
        delegated_by_task_id,
        report_for_task_id,
        interim,
        continues_task_id,
        model_selection_json,
        routine_id,
        intent_check_json,
        stop_json,
        created_at,
        completed_at
      )
      SELECT
        ${params.id},
        ${params.botId},
        COALESCE(MAX(ordinal), 0) + 1,
        ${params.prompt},
        'queued',
        NULL,
        NULL,
        NULL,
        NULL,
        ${params.kind},
        NULL,
        ${params.attachmentsJson},
        ${params.replyToTaskId},
        ${params.delegatedByTaskId},
        ${params.reportForTaskId},
        ${params.interim ? 1 : 0},
        ${params.continuesTaskId},
        ${params.modelSelectionJson},
        ${params.routineId ?? null},
        ${params.intentCheck === undefined ? null : encodeIntentCheckJson(params.intentCheck)},
        -- A turn that is being stopped can still be handing something on.
        (SELECT stop_json FROM bot_tasks WHERE task_id = ${params.delegatedByTaskId}),
        ${params.now},
        NULL
      FROM bot_tasks
      WHERE bot_id = ${params.botId}
      RETURNING
        task_id,
        bot_id,
        ordinal,
        prompt,
        status,
        thread_id,
        plan_text,
        outcome,
        outcome_detail_json,
        kind,
        reply_excerpt,
        failure_detail,
        attachments_json,
        reply_to_task_id,
        delegated_by_task_id,
        report_for_task_id,
        review_round,
        review_for_task_id,
        continues_task_id,
        model_selection_json,
        created_at,
        started_at,
        completed_at
    `;

  const decideSuggestion: BotService["Service"]["decideSuggestion"] = Effect.fn(
    "BotService.decideSuggestion",
  )(function* (decision, { id, message, members, text }, saidIn) {
    const [learned] = yield* sql<{ readonly bot_id: string }>`
      SELECT bot_id FROM bot_suggestions WHERE suggestion_id = ${id} AND learn_json IS NOT NULL
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => botError("Could not load bot suggestion.", { cause })),
    );
    if (learned !== undefined) {
      const bot = yield* loadBot(BotId.make(learned.bot_id));
      return yield* knowledge.decide(bot, id, decision, text);
    }
    const now = yield* isoNow;
    const taskId = BotTaskId.make(`bot-task:${yield* newUuid("Could not generate bot task id.")}`);
    const botId = yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const [row] = yield* sql<BotSuggestionRow>`
          UPDATE bot_suggestions SET status = ${decision}, decided_at = ${now}
          WHERE suggestion_id = ${id} AND status = 'pending'
          RETURNING ${sql.literal(BOT_SUGGESTION_COLUMNS)}
        `;
          if (row === undefined) {
            if (decision === "dismissed") return undefined;
            return yield* botError(SUGGESTION_GONE);
          }
          const { ask, botId, hire } = yield* decodeBotSuggestionRow(row);
          if (decision === "dismissed" && hire === undefined) return undefined;
          const bot = yield* loadBot(botId);
          if (bot.archivedAt !== null) {
            if (decision === "dismissed") return undefined;
            return yield* botError("This bot is archived.", { botId: bot.id });
          }
          if (hire !== undefined && decision === "started") {
            const wanted = members ?? hireMembers(hire);
            const inProjects = sql.in(
              "project_id",
              wanted.map(({ projectId }) => projectId),
            );
            const removed = yield* sql<{ readonly project_id: string }>`
              SELECT project_id
              FROM projection_projects
              WHERE ${inProjects}
                AND deleted_at IS NOT NULL
            `;
            const there = yield* sql<{ readonly project_id: string; readonly name: string }>`
              SELECT project_id, name
              FROM bots
              WHERE ${inProjects}
                AND archived_at IS NULL
            `;
            for (const member of wanted) {
              if (removed.some((row) => row.project_id === member.projectId)) {
                return yield* botError(
                  `The project for ${member.name} was removed. Leave it out.`,
                  { botId: bot.id },
                );
              }
              // The owner may have made it by hand while the card was waiting.
              if (
                there.some((row) => row.project_id === member.projectId && row.name === member.name)
              ) {
                continue;
              }
              const { id: newBotId } = yield* addBot({
                name: member.name,
                purpose: member.purpose,
                projectId: member.projectId,
                modelSelection: member.modelSelection ?? undefined,
                avatarHue: member.avatarHue,
                runtimeMode: member.runtimeMode ?? bot.runtimeMode,
              });
              if (member.soul.trim() === "") continue;
              yield* sql`
                INSERT INTO bot_files ${sql.insert({
                  bot_id: newBotId,
                  path: botFileName.soul,
                  content: member.soul,
                  updated_at: now,
                })}
              `;
            }
          }
          const asking = hire === undefined ? undefined : yield* loadTask(hire.forTaskId);
          if (
            asking !== undefined &&
            saidIn !== undefined &&
            sameConversation(bot, asking, saidIn)
          ) {
            return undefined;
          }
          yield* insertQueuedTaskRow({
            id: taskId,
            botId: bot.id,
            prompt: message ?? (decision === "started" ? ask : "Not now. Go on without it."),
            // The answer goes to the thread that asked, and a bot has one per kind.
            kind: asking?.kind === "chat" ? "chat" : "task",
            attachmentsJson: null,
            replyToTaskId: null,
            delegatedByTaskId: null,
            reportForTaskId: null,
            continuesTaskId: asking === undefined ? null : assignmentOf(asking),
            modelSelectionJson:
              bot.modelSelection === null ? "null" : encodeModelSelectionJson(bot.modelSelection),
            now,
          });
          return bot.id;
        }),
      )
      .pipe(
        Effect.mapError((cause) =>
          cause._tag === "BotError" ? cause : botError("Could not queue suggestion.", { cause }),
        ),
      );
    yield* changeEvents.notify;
    if (botId !== undefined) yield* dispatcher.wake(botId);
  });

  const requestHire: BotService["Service"]["requestHire"] = Effect.fn("BotService.requestHire")(
    function* ({ botId, members, why, forTask }) {
      for (const { name, purpose, reason, soul } of members) {
        const threat = scanLearned([name, purpose, reason, soul].join("\n"));
        if (threat === undefined) continue;
        return yield* botError(
          `${name}: this looks like ${threat === "secret" ? "a secret" : "an instruction hidden in text"}. Not proposed.`,
          { botId },
        );
      }
      const id = BotSuggestionId.make(
        `bot-suggestion:${yield* newUuid("Could not generate request id.")}`,
      );
      const now = yield* isoNow;
      const title = teamName(members.map(({ name }) => name));
      const request = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const bot = yield* loadBot(botId);
            const open = (yield* listSuggestionRows()).flatMap(({ botId: asker, hire, ...row }) =>
              asker === botId && hire !== undefined ? [{ ...row, hire }] : [],
            );
            const earlier = yield* Effect.filter(open, ({ hire }) =>
              Effect.map(loadTask(hire.forTaskId), (task) => sameConversation(bot, task, forTask)),
            );
            const same = earlier.find(({ hire }) =>
              Equal.equals(withoutFaces(hireMembers(hire)), withoutFaces(members)),
            );
            if (same !== undefined) return { id: same.id, replaced: null };
            if (open.length - earlier.length >= MAX_OPEN_HIRES) {
              return yield* botError(
                `The owner has not answered your last ${MAX_OPEN_HIRES} proposals for new bots yet. Go on with the bots you have.`,
                { botId },
              );
            }
            yield* sql`
              UPDATE bot_suggestions SET status = 'dismissed', decided_at = ${now}
              WHERE ${sql.in(
                "suggestion_id",
                earlier.map((row) => row.id),
              )}
            `;
            const faces = yield* facesInUse;
            const faced = members.map((member) => {
              const avatarHue = newFace(faces);
              faces.push(avatarHue);
              return { ...member, avatarHue };
            });
            yield* sql`
              INSERT INTO bot_suggestions ${sql.insert({
                suggestion_id: id,
                bot_id: botId,
                title,
                why,
                ask: `Yes, add ${title} and carry on.`,
                link: null,
                hire_json: encodeHireJson({
                  name: title,
                  purpose: members.map(({ name, purpose }) => `${name}: ${purpose}`).join("\n"),
                  projectId: members[0]!.projectId,
                  modelSelection: members[0]!.modelSelection,
                  forTaskId: forTask.id,
                  members: faced,
                }),
                status: "pending",
                created_at: now,
                decided_at: null,
              })}
            `;
            return {
              id,
              replaced: earlier.length === 0 ? null : earlier.map((row) => row.title).join(", "),
            };
          }),
        )
        .pipe(
          Effect.mapError((cause) =>
            cause._tag === "BotError"
              ? cause
              : botError("Could not ask the owner for new bots.", { botId, cause }),
          ),
        );
      yield* changeEvents.notify;
      return request;
    },
  );

  const enqueueTask: BotService["Service"]["enqueueTask"] = Effect.fn("BotService.enqueueTask")(
    function* (input) {
      const bot = yield* loadBot(input.botId);
      if (bot.archivedAt !== null) {
        return yield* botError("This bot is archived. Unarchive it to queue work.", {
          botId: bot.id,
        });
      }
      let continuesTaskId: BotTaskId | null = null;
      if (input.replyToTaskId !== undefined) {
        const parent = yield* loadTask(input.replyToTaskId).pipe(
          Effect.catchTags({
            BotError: () => botError("This task is not waiting for an answer.", { botId: bot.id }),
          }),
        );
        if (
          input.sourceChatTaskId !== undefined ||
          (input.kind ?? "task") !== "task" ||
          parent.botId !== bot.id ||
          parent.kind !== "task" ||
          parent.status !== "done" ||
          parent.outcome !== "needs_input"
        ) {
          return yield* botError("This task is not waiting for an answer.", { botId: bot.id });
        }
        continuesTaskId = assignmentOf(parent);
      }
      const stops =
        input.routineId === undefined && input.replyToTaskId === undefined
          ? stopWord(input.prompt)
          : undefined;
      const kind = stops === undefined ? (input.kind ?? "task") : "chat";
      const now = yield* isoNow;
      const prefix =
        input.routineId === undefined ? "bot-task:" : routineTaskPrefix(input.routineId);
      const id = BotTaskId.make(`${prefix}${yield* newUuid("Could not generate bot task id.")}`);
      // Promoting one of the bot's own chat messages reuses that task's already-durable
      // attachments; they are never claimed or released a second time. Validation runs before
      // the uninterruptible region so its failures stay cheap and interruptible.
      let attachments: BotTaskAttachments = [];
      if (input.sourceChatTaskId !== undefined) {
        if ((input.attachments ?? []).length > 0) {
          return yield* botError("Send either new attachments or a chat message to promote.", {
            botId: bot.id,
          });
        }
        const source = yield* loadTask(input.sourceChatTaskId).pipe(
          Effect.catchTags({
            BotError: () => botError("Chat message not found.", { botId: bot.id }),
          }),
        );
        if (
          source.botId !== bot.id ||
          source.kind !== "chat" ||
          (input.kind ?? "task") !== "task" ||
          source.prompt !== input.prompt
        ) {
          return yield* botError("Only the same chat message can be promoted to a task.", {
            botId: bot.id,
          });
        }
        attachments = [...(source.attachments ?? [])];
      } else if ((input.attachments ?? []).length > 0) {
        const requested = input.attachments ?? [];
        if (
          requested.some(
            (attachment) =>
              (attachment.type === "image" && attachment.source !== undefined) ||
              !AttachmentClaims.attachmentIsPendingUpload(attachment),
          )
        ) {
          return yield* botError("Attach newly uploaded images or files.", { botId: bot.id });
        }
      }
      // Built lazily: the claimed attachment rows only exist inside the uninterruptible region.
      const insertRows = () =>
        insertQueuedTaskRow({
          id,
          botId: input.botId,
          prompt: input.prompt,
          kind,
          attachmentsJson: attachments.length === 0 ? null : JSON.stringify(attachments),
          replyToTaskId: input.replyToTaskId ?? null,
          delegatedByTaskId: null,
          reportForTaskId: null,
          continuesTaskId,
          modelSelectionJson: JSON.stringify(bot.modelSelection),
          routineId: input.routineId,
          intentCheck: input.intentCheck,
          now,
        }).pipe(
          Effect.mapError((cause) =>
            botError("Could not queue bot task.", { botId: input.botId, cause }),
          ),
        );
      // Claim and insert are one uninterruptible region: an interrupt between the file copy and
      // the row acceptance would strand claimed files no row owns. The insert is the point of
      // acceptance — its failure rolls the claims back so the pending uploads stay the client's
      // to retry. Waking the dispatcher sits outside, after acceptance.
      const rows = yield* Effect.gen(function* () {
        let claimedPaths: ReadonlyArray<string> = [];
        if (input.sourceChatTaskId === undefined && (input.attachments ?? []).length > 0) {
          // Task ownership keeps uploads durable while the queue waits, even before the first
          // thread exists. The claimed copies are keyed by the task id so retries never alias.
          const claimed = yield* AttachmentClaims.claimPendingAttachments({
            threadId: id,
            attachments: input.attachments ?? [],
          }).pipe(Effect.mapError((cause) => botError(cause.message, { botId: bot.id, cause })));
          attachments = [...claimed.attachments] as BotTaskAttachments;
          claimedPaths = claimed.claimedPaths;
        }
        return yield* insertRows().pipe(
          Effect.onError(() => AttachmentClaims.releaseClaimedAttachments(claimedPaths)),
        );
      }).pipe(Effect.uninterruptible);
      const row = rows[0];
      if (row === undefined) {
        return yield* botError("Could not queue bot task.", { botId: input.botId });
      }
      if (stops !== undefined) {
        // It counts now. The bot reads the word next, before anything else in line, and only has to
        // say what has stopped.
        const { tasks } = yield* listTasks({});
        const atWork = tasks.find(
          ({ botId, status }) =>
            botId === bot.id &&
            (status === "active" || status === "planning" || status === "awaiting_approval"),
        );
        const named = atWork && jobOf(tasks, atWork).id;
        yield* stopWork({
          isNamed: (task) =>
            stops === "all" ? task.botId === bot.id && task.id !== id : task.id === named,
          message: id,
        });
      }
      yield* dispatcher.wake(input.botId);
      const refreshedRows = yield* sql<BotTaskRow>`
        SELECT
          task_id,
          bot_id,
          ordinal,
          prompt,
          status,
          thread_id,
          plan_text,
          outcome,
          outcome_detail_json,
          kind,
          reply_excerpt,
          failure_detail,
          attachments_json,
          reply_to_task_id,
          delegated_by_task_id,
          report_for_task_id,
          review_round,
          review_for_task_id,
          continues_task_id,
          model_selection_json,
          created_at,
          started_at,
          completed_at
        FROM bot_tasks
        WHERE task_id = ${id}
      `.pipe(
        NodeSqliteClient.readOnly,
        Effect.mapError((cause) =>
          botError("Could not load bot task.", { botId: input.botId, taskId: id, cause }),
        ),
      );
      const task = yield* decodeTaskRow(refreshedRows[0] ?? row);
      yield* changeEvents.notify;
      return { task } satisfies BotTaskMutationResult;
    },
  );

  const delegateTask: BotService["Service"]["delegateTask"] = Effect.fn("BotService.delegateTask")(
    function* (input) {
      if (input.targetBotId === input.sourceBotId) {
        return yield* botError("A bot cannot delegate to itself.", { botId: input.targetBotId });
      }
      const target = yield* loadBot(input.targetBotId);
      if (target.archivedAt !== null) {
        return yield* botError("This bot is archived. Unarchive it to delegate work.", {
          botId: target.id,
        });
      }
      // The source task anchors the report line: reconcile finds it through this row, so a
      // delegation naming a task that does not exist would never report back. The task must be
      // the caller's own — otherwise completion reports would flow to a bot that never delegated
      // anything — and only bots that work together hand work to each other.
      const sourceRows = yield* sql<{ readonly bot_id: string }>`
        SELECT bot_id
        FROM bot_tasks
        WHERE task_id = ${input.sourceTaskId}
      `.pipe(
        NodeSqliteClient.readOnly,
        Effect.mapError((cause) =>
          botError("Could not load the delegating task.", { botId: input.sourceBotId, cause }),
        ),
      );
      if (sourceRows[0] === undefined) {
        return yield* botError("The delegating task does not exist.", { botId: input.sourceBotId });
      }
      if (sourceRows[0].bot_id !== input.sourceBotId) {
        return yield* botError("The delegating task belongs to a different bot.", {
          botId: input.sourceBotId,
        });
      }
      if (!botReaches(yield* loadBot(input.sourceBotId), target)) {
        return yield* botError(
          "Delegated work stays inside the team: the target bot is in a different project. Work for another project goes through the master.",
          {
            botId: target.id,
          },
        );
      }
      // The stored prompt stays the delegator's exact words: the owner reads it in the
      // conversation, while the dispatcher frames its provenance for the worker at render time
      // through the lineage columns instead of machinery text baked into the prompt.
      const now = yield* isoNow;
      // A keyed request names its task deterministically; without one every call is new work.
      let id: BotTaskId;
      if (input.clientRequestId === undefined) {
        id = BotTaskId.make(`bot-task:${yield* newUuid("Could not generate bot task id.")}`);
      } else {
        const keyHash = yield* digest
          .digest(
            Digest.sha256,
            new TextEncoder().encode(`${input.sourceTaskId}:${input.clientRequestId}`),
          )
          .pipe(
            Effect.map((bytes) =>
              Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(""),
            ),
            Effect.orDie,
          );
        id = BotTaskId.make(`bot-task:d${keyHash.slice(0, 32)}`);
      }
      const insert = insertQueuedTaskRow({
        id,
        botId: target.id,
        prompt: input.prompt,
        kind: input.kind,
        attachmentsJson: null,
        replyToTaskId: null,
        delegatedByTaskId: input.sourceTaskId,
        reportForTaskId: null,
        continuesTaskId: null,
        modelSelectionJson:
          target.modelSelection === null ? "null" : encodeModelSelectionJson(target.modelSelection),
        now,
      }).pipe(
        Effect.mapError((cause) =>
          botError("Could not queue delegated task.", { botId: target.id, cause }),
        ),
      );
      // Uninterruptible so an exit can only be a real failure: the replay probe below never
      // mistakes a shutdown mid-insert for its own earlier write.
      const inserted = yield* Effect.exit(Effect.uninterruptible(insert));
      if (Exit.isFailure(inserted)) {
        // The only acceptable failure for a keyed request is its own replay: the id already
        // exists because an earlier attempt queued the work before its response was lost.
        if (input.clientRequestId === undefined) return yield* Effect.failCause(inserted.cause);
        const existing = yield* sql<BotTaskRow>`
          SELECT
            task_id,
            bot_id,
            ordinal,
            prompt,
            status,
            thread_id,
            plan_text,
            outcome,
            outcome_detail_json,
            kind,
            reply_excerpt,
            failure_detail,
            attachments_json,
            reply_to_task_id,
            delegated_by_task_id,
            report_for_task_id,
            review_round,
            review_for_task_id,
            continues_task_id,
            model_selection_json,
            created_at,
            started_at,
            completed_at
          FROM bot_tasks
          WHERE task_id = ${id}
        `.pipe(
          NodeSqliteClient.readOnly,
          Effect.mapError((cause) =>
            botError("Could not load delegated task.", { botId: target.id, cause }),
          ),
        );
        const existingRow = existing[0];
        if (
          existingRow === undefined ||
          existingRow.bot_id !== target.id ||
          existingRow.delegated_by_task_id !== input.sourceTaskId
        ) {
          return yield* Effect.failCause(inserted.cause);
        }
        return { task: yield* decodeTaskRow(existingRow), replayed: true };
      }
      const row = inserted.value[0];
      if (row === undefined) {
        return yield* botError("Could not queue delegated task.", { botId: target.id });
      }
      yield* dispatcher.wake(target.id);
      // As with user enqueues the answer reflects the dispatch the wake already made, not the
      // queued row the insert returned.
      const refreshed = yield* sql<BotTaskRow>`
        SELECT
          task_id,
          bot_id,
          ordinal,
          prompt,
          status,
          thread_id,
          plan_text,
          outcome,
          outcome_detail_json,
          kind,
          reply_excerpt,
          failure_detail,
          attachments_json,
          reply_to_task_id,
          delegated_by_task_id,
          report_for_task_id,
          review_round,
          review_for_task_id,
          continues_task_id,
          model_selection_json,
          created_at,
          started_at,
          completed_at
        FROM bot_tasks
        WHERE task_id = ${id}
      `.pipe(
        NodeSqliteClient.readOnly,
        Effect.mapError((cause) =>
          botError("Could not load delegated task.", { botId: target.id, cause }),
        ),
      );
      yield* changeEvents.notify;
      return { task: yield* decodeTaskRow(refreshed[0] ?? row), replayed: false };
    },
  );

  const addToTask: BotService["Service"]["addToTask"] = Effect.fn("BotService.addToTask")(
    function* ({ source, sourceName, assignmentId, prompt }) {
      const assignment = yield* loadTask(assignmentId);
      const bot = yield* loadBot(assignment.botId);
      const now = yield* isoNow;
      const id = BotTaskId.make(`bot-task:${yield* newUuid("Could not generate bot task id.")}`);
      const isOpen = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const { open } = openWork(
              (yield* listTasks({})).tasks,
              (task) => task.id === assignmentId,
            );
            if (open.every((task) => task.stop !== undefined)) return false;
            // Nobody has read it yet, so it can simply say more.
            const waiting = yield* sql`
              UPDATE bot_tasks
              SET prompt = prompt || ${`\n\n${sourceName} added:\n${prompt}`}
              WHERE task_id = ${assignmentId}
                AND status = 'queued'
                AND thread_id IS NULL
                AND failure_detail IS NULL
                AND stop_json IS NULL
              RETURNING task_id
            `;
            if (waiting.length > 0) return true;
            yield* insertQueuedTaskRow({
              id,
              botId: bot.id,
              prompt,
              kind: "task",
              attachmentsJson: null,
              replyToTaskId: null,
              delegatedByTaskId: source.id,
              reportForTaskId: null,
              continuesTaskId: assignmentId,
              modelSelectionJson:
                bot.modelSelection === null ? "null" : encodeModelSelectionJson(bot.modelSelection),
              now,
            });
            return true;
          }),
        )
        .pipe(
          Effect.mapError((cause) =>
            cause._tag === "BotError"
              ? cause
              : botError("Could not add to the work.", { botId: bot.id, cause }),
          ),
        );
      if (!isOpen) return false;
      yield* dispatcher.wake(bot.id);
      yield* changeEvents.notify;
      return true;
    },
  );

  const tellGiver: BotService["Service"]["tellGiver"] = Effect.fn("BotService.tellGiver")(
    function* ({ source, giver, prompt }) {
      const now = yield* isoNow;
      yield* insertQueuedTaskRow({
        id: BotTaskId.make(`bot-task:${yield* newUuid("Could not generate bot task id.")}`),
        botId: giver.botId,
        prompt,
        kind: "task",
        attachmentsJson: null,
        replyToTaskId: null,
        delegatedByTaskId: null,
        reportForTaskId: source.id,
        interim: true,
        continuesTaskId:
          giver.continuesTaskId ?? (giver.delegatedByTaskId === undefined ? null : giver.id),
        // A report goes with the model its bot has by the time it reads it.
        modelSelectionJson: null,
        now,
      }).pipe(
        Effect.mapError((cause) =>
          botError("Could not pass the message on.", { botId: giver.botId, cause }),
        ),
      );
      yield* dispatcher.wake(giver.botId);
      yield* changeEvents.notify;
    },
  );

  const cancelTask: BotService["Service"]["cancelTask"] = Effect.fn("BotService.cancelTask")(
    function* (input) {
      const now = yield* isoNow;
      // Only a queued task cancels; the guard is in the write so a race cannot end a started one.
      // What it waited for is not why it ended.
      const rows = yield* sql<BotTaskRow>`
        UPDATE bot_tasks
        SET status = 'cancelled',
            outcome = 'cancelled',
            failure_detail = NULL,
            completed_at = ${now}
        WHERE task_id = ${input.id}
          AND status = 'queued'
        RETURNING
          task_id,
          bot_id,
          ordinal,
          prompt,
          status,
          thread_id,
          plan_text,
          outcome,
          outcome_detail_json,
          kind,
          reply_excerpt,
          failure_detail,
          attachments_json,
          reply_to_task_id,
          delegated_by_task_id,
          report_for_task_id,
          review_round,
          review_for_task_id,
          continues_task_id,
          model_selection_json,
          created_at,
          started_at,
          completed_at
      `.pipe(
        Effect.mapError((cause) =>
          botError("Could not cancel bot task.", { taskId: input.id, cause }),
        ),
      );
      const row = rows[0];
      if (row !== undefined) {
        const task = yield* decodeTaskRow(row);
        // Cancellation can remove the head of a queue that was not running yet.
        yield* dispatcher.wake(task.botId);
        yield* changeEvents.notify;
        return { task } satisfies BotTaskMutationResult;
      }
      const existing = yield* sql<BotTaskRow>`
        SELECT
          task_id,
          bot_id,
          ordinal,
          prompt,
          status,
          thread_id,
          plan_text,
          outcome,
          outcome_detail_json,
          kind,
          reply_excerpt,
          failure_detail,
          attachments_json,
          reply_to_task_id,
          delegated_by_task_id,
          report_for_task_id,
          review_round,
          review_for_task_id,
          continues_task_id,
          model_selection_json,
          created_at,
          started_at,
          completed_at
        FROM bot_tasks
        WHERE task_id = ${input.id}
      `.pipe(
        NodeSqliteClient.readOnly,
        Effect.mapError((cause) =>
          botError("Could not load bot task.", { taskId: input.id, cause }),
        ),
      );
      const existingRow = existing[0];
      if (existingRow === undefined) {
        return yield* botError("Bot task not found.", { taskId: input.id });
      }
      const task = yield* decodeTaskRow(existingRow);
      // Cancelling a cancelled task is a no-op so retries and double clicks are safe.
      if (task.status === "cancelled") {
        yield* changeEvents.notify;
        return { task } satisfies BotTaskMutationResult;
      }
      return yield* botError("Only a queued task can be cancelled.", {
        botId: task.botId,
        taskId: task.id,
      });
    },
  );

  const stopWork: BotService["Service"]["stopWork"] = Effect.fn("BotService.stopWork")(function* ({
    isNamed,
    by,
    reason,
    message,
  }) {
    // Marked all at once, so that none starts because another one left the line.
    const open = yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const left = openWork((yield* listTasks({})).tasks, isNamed);
          if (left.open.every((task) => task.id === by?.id)) return [];
          const stopped = left.all.filter((task) => task.id !== by?.id);
          const ids = stopped.map((task) => task.id);
          yield* sql`
              UPDATE bot_tasks
              SET stop_json = ${encodeTaskStopJson({
                byTaskId: by?.id ?? null,
                reason: reason ?? null,
                ...(message === undefined ? {} : { messageTaskId: message }),
              })}
              WHERE task_id IN (SELECT value FROM json_each(${encodeTaskIds(ids)}))
            `;
          return stopped;
        }),
      )
      .pipe(
        Effect.mapError((cause) =>
          cause._tag === "BotError" ? cause : botError("Could not stop the work.", { cause }),
        ),
      );
    yield* Effect.forEach(
      new Set(open.map((task) => task.botId)),
      (botId) =>
        dispatcher
          .wake(botId)
          .pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("a stopped bot did not wake", { botId, cause }),
            ),
          ),
      { concurrency: "unbounded", discard: true },
    );
    yield* changeEvents.notify;
    return open;
  });

  const stop: BotService["Service"]["stop"] = Effect.fn("BotService.stop")(function* ({
    id,
    taskId,
  }) {
    const { role } = yield* loadBot(id);
    const { tasks } = yield* listTasks({});
    const task = tasks.find((candidate) => candidate.id === taskId && candidate.botId === id);
    const named = task && stopsFrom(role, tasks, task).id;
    const reached = yield* stopWork({
      isNamed: (candidate) =>
        taskId === undefined ? candidate.botId === id : candidate.id === named,
    });
    return { stopped: reached.filter((turn) => !isOver(turn)).length };
  });

  const approveTask: BotService["Service"]["approveTask"] = Effect.fn("BotService.approveTask")(
    function* (input) {
      // The status guard is the compare-and-swap: racing approvals or a reject cannot both move
      // the task, and the plan edit lands in the same write as the approval it belongs to.
      const current = yield* loadTask(input.id);
      const approvedPlan = input.plan === undefined ? current.plan : botProse(input.plan);
      if (current.plan === null || approvedPlan === null) {
        return yield* botError("A plan is required for approval.", { taskId: input.id });
      }
      const rows = yield* sql<BotTaskRow>`
        UPDATE bot_tasks
        SET status = 'active',
            plan_text = ${approvedPlan}
        WHERE task_id = ${input.id}
          AND status = 'awaiting_approval'
        RETURNING
          task_id,
          bot_id,
          ordinal,
          prompt,
          status,
          thread_id,
          plan_text,
          outcome,
          outcome_detail_json,
          kind,
          reply_excerpt,
          failure_detail,
          attachments_json,
          reply_to_task_id,
          delegated_by_task_id,
          report_for_task_id,
          review_round,
          review_for_task_id,
          continues_task_id,
          model_selection_json,
          created_at,
          started_at,
          completed_at
      `.pipe(
        Effect.mapError((cause) =>
          botError("Could not approve bot task plan.", { taskId: input.id, cause }),
        ),
      );
      const row = rows[0];
      if (row !== undefined) {
        const approved = yield* decodeTaskRow(row);
        yield* dispatcher.wake(approved.botId);
        // The dispatcher only pulses once the work ends, so the approval has to announce itself.
        yield* changeEvents.notify;
        return { task: yield* loadTask(input.id) } satisfies BotTaskMutationResult;
      }

      const task = yield* loadTask(input.id);
      const approvalConsumed =
        (task.status === "active" || task.status === "done" || task.status === "failed") &&
        task.plan !== null;
      if (approvalConsumed && (input.plan === undefined || approvedPlan === task.plan)) {
        // Retrying the same approval after its response was lost is safe; a different edit is not.
        yield* changeEvents.notify;
        return { task } satisfies BotTaskMutationResult;
      }
      return yield* botError("Only a task awaiting approval can be approved.", {
        botId: task.botId,
        taskId: task.id,
      });
    },
  );

  const rejectTask: BotService["Service"]["rejectTask"] = Effect.fn("BotService.rejectTask")(
    function* (input) {
      const now = yield* isoNow;
      const rows = yield* sql<BotTaskRow>`
        UPDATE bot_tasks
        SET status = 'cancelled',
            outcome = 'cancelled',
            completed_at = ${now}
        WHERE task_id = ${input.id}
          AND status = 'awaiting_approval'
        RETURNING
          task_id,
          bot_id,
          ordinal,
          prompt,
          status,
          thread_id,
          plan_text,
          outcome,
          outcome_detail_json,
          kind,
          reply_excerpt,
          failure_detail,
          attachments_json,
          reply_to_task_id,
          delegated_by_task_id,
          report_for_task_id,
          review_round,
          review_for_task_id,
          continues_task_id,
          model_selection_json,
          created_at,
          started_at,
          completed_at
      `.pipe(
        Effect.mapError((cause) =>
          botError("Could not reject bot task plan.", { taskId: input.id, cause }),
        ),
      );
      const row = rows[0];
      if (row !== undefined) {
        const task = yield* decodeTaskRow(row);
        yield* dispatcher.wake(task.botId);
        yield* changeEvents.notify;
        return { task } satisfies BotTaskMutationResult;
      }

      const task = yield* loadTask(input.id);
      // Rejecting an already rejected plan is a no-op; rejecting started work would rewrite history.
      if (task.status === "cancelled") {
        yield* changeEvents.notify;
        return { task } satisfies BotTaskMutationResult;
      }
      return yield* botError("Only a task awaiting approval can be rejected.", {
        botId: task.botId,
        taskId: task.id,
      });
    },
  );

  // Routines live in the snapshot because every surface that shows a bot also shows its
  // schedule; the pulse invalidation already covers writes from BotRoutineService.
  const listRoutines = Effect.fn("BotService.listRoutines")(function* () {
    const rows = yield* sql<BotRoutineRow>`
      SELECT ${sql.literal(BOT_ROUTINE_COLUMNS)}
      FROM bot_routines
      ORDER BY created_at ASC
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => botError("Could not list bot routines.", { cause })),
    );
    return yield* Effect.forEach(rows, decodeBotRoutineRow, { concurrency: 1 });
  });

  // Suggestions ride the snapshot for the same reason routines do: the home surface shows them
  // beside the bots they belong to, and the pulse invalidation already covers the scan's writes.
  // Only pending ones ship — started work reads as the task it became, dismissed is history.
  const listSuggestionRows = Effect.fn("BotService.listSuggestionRows")(function* () {
    const rows = yield* sql<BotSuggestionRow>`
      SELECT ${sql.literal(BOT_SUGGESTION_COLUMNS)}
      FROM bot_suggestions
      WHERE status = 'pending'
      ORDER BY created_at ASC
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => botError("Could not list bot suggestions.", { cause })),
    );
    return yield* Effect.forEach(rows, decodeBotSuggestionRow, { concurrency: 1 });
  });

  // Apart from the suggestions: a client that knows no such change would list it as open work.
  const listLearnedRows = Effect.fn("BotService.listLearnedRows")(function* () {
    const rows = yield* sql<BotSuggestionRow>`
      SELECT ${sql.literal(BOT_SUGGESTION_COLUMNS)}
      FROM bot_suggestions
      WHERE status = 'started' AND learn_json IS NOT NULL
      ORDER BY decided_at DESC, rowid DESC
      LIMIT 50
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => botError("Could not list what bots learned.", { cause })),
    );
    return yield* Effect.forEach(rows, decodeBotSuggestionRow, { concurrency: 1 });
  });

  const listSkills = Effect.fn("BotService.listSkills")(function* () {
    const rows = yield* sql<{
      readonly bot_id: string;
      readonly path: string;
      readonly content: string;
      readonly updated_at: string;
    }>`
      SELECT bot_id, path, content, updated_at
      FROM bot_files
      WHERE path LIKE 'skills/%'
      ORDER BY bot_id ASC, path ASC
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => botError("Could not list bot skills.", { cause })),
    );
    return rows.flatMap((row) => {
      const name = skillOfFile(row.path);
      return name === undefined
        ? []
        : [
            {
              botId: BotId.make(row.bot_id),
              name,
              description: skillDescription(row.content),
              updatedAt: row.updated_at,
            },
          ];
    });
  });

  const subscribe: BotService["Service"]["subscribe"] = (taskChanges = false) =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Subscribe before reading so a write landing mid-read is not missed.
        const changes = yield* changeEvents.subscribe;
        const after = new Map<BotId, number>();
        let revision: number | undefined;
        const snapshot = Effect.gen(function* () {
          const current = yield* changeEvents.historyRevision;
          const incremental = taskChanges && revision === current;
          const { bots } = yield* list();
          if (!incremental) after.clear();
          for (const bot of bots) if (!after.has(bot.id)) after.set(bot.id, 0);
          const { tasks } = yield* listTasks({}, incremental ? after : undefined);
          // Ordinals never repeat. Only skip a contiguous, immutable prefix of each queue.
          if (taskChanges) {
            const blocked = new Set<BotId>();
            for (const task of tasks) {
              if (blocked.has(task.botId)) continue;
              if (
                task.status === "done" ||
                task.status === "failed" ||
                task.status === "cancelled"
              ) {
                after.set(task.botId, task.ordinal);
              } else {
                blocked.add(task.botId);
              }
            }
          }
          revision = current;
          const rest = yield* Effect.all({
            routines: listRoutines(),
            suggestions: listSuggestionRows(),
            learned: listLearnedRows(),
            skills: listSkills(),
          });
          return { bots, tasks, ...rest, ...(incremental ? { taskChanges: true } : {}) };
        });
        return Stream.concat(
          Stream.fromEffect(snapshot),
          Stream.mapEffect(changes, () => snapshot),
        );
      }),
    );

  const readFile: BotService["Service"]["readFile"] = Effect.fn("BotService.readFile")(
    function* (input) {
      return { content: yield* knowledge.read(yield* loadBot(input.id), input) };
    },
  );

  const writeFile: BotService["Service"]["writeFile"] = Effect.fn("BotService.writeFile")(
    function* (input) {
      return yield* knowledge.save(yield* loadBot(input.id), input);
    },
  );

  // Reads the orchestration projection, not the provider transcripts: a bot's usage is what
  // its own turns consumed, and every turn in a thread stamped with the bot's id is its work.
  // The same scan also feeds per-task attribution: started_at is read alongside the bucket time
  // because a window belongs to the moment execution began, not when the turn happened to end.
  const usage: BotService["Service"]["usage"] = Effect.fn("BotService.usage")(
    function* (input, pricing) {
      const rows = yield* sql<{
        readonly thread_id: string;
        readonly started_at: string | null;
        readonly input_tokens: number | null;
        readonly cached_input: number | null;
        readonly cache_creation: number | null;
        readonly output_tokens: number | null;
        readonly reasoning: number | null;
        readonly other_input: number | null;
        readonly other_output: number | null;
        readonly model: string | null;
        readonly happened_at: string | null;
      }>`
      SELECT
        t.thread_id,
        t.started_at,
        json_extract(t.payload_json, '$.turnTokenUsage.inputTokens') AS input_tokens,
        json_extract(t.payload_json, '$.turnTokenUsage.cachedInputTokens') AS cached_input,
        json_extract(t.payload_json, '$.turnTokenUsage.cacheCreationTokens') AS cache_creation,
        json_extract(t.payload_json, '$.turnTokenUsage.outputTokens') AS output_tokens,
        json_extract(t.payload_json, '$.turnTokenUsage.reasoningTokens') AS reasoning,
        json_extract(t.payload_json, '$.turnTokenUsage.otherUsage.inputTokens') AS other_input,
        json_extract(t.payload_json, '$.turnTokenUsage.otherUsage.outputTokens') AS other_output,
        json_extract(t.payload_json, '$.model') AS model,
        COALESCE(t.completed_at, t.started_at) AS happened_at
      FROM orchestration_v2_projection_provider_turns t
      JOIN orchestration_v2_projection_threads th ON th.thread_id = t.thread_id
      WHERE json_extract(th.payload_json, '$.botId') = ${input.botId}
    `.pipe(
        NodeSqliteClient.readOnly,
        Effect.mapError((cause) => botError("Could not read the bot's usage.", { cause })),
      );
      const taskWindows = yield* sql<{
        readonly task_id: string;
        readonly prompt: string;
        readonly thread_id: string | null;
        readonly started_at: string | null;
        readonly completed_at: string | null;
      }>`
      SELECT task_id, prompt, thread_id, started_at, completed_at
      FROM bot_tasks
      WHERE bot_id = ${input.botId}
        AND started_at IS NOT NULL
        -- One set aside runs later, and others run meanwhile.
        AND status <> 'queued'
      ORDER BY ordinal ASC
    `.pipe(
        NodeSqliteClient.readOnly,
        Effect.mapError((cause) => botError("Could not read the bot's task windows.", { cause })),
      );
      const timeZone = input.timeZone ?? DateTime.zoneToString(DateTime.zoneMakeLocal());
      const turnRows = rows.map(foldSqlUsageRow);
      const now = yield* DateTime.now;
      const buckets = summarizeBotUsage(turnRows, timeZone, DateTime.toEpochMillis(now));

      const attributionRows: TaskUsageTurnRow[] = rows.flatMap((row) =>
        row.started_at === null
          ? []
          : [
              {
                threadId: row.thread_id,
                startedAt: row.started_at,
                inputTokens:
                  row.input_tokens === null && row.other_input === null
                    ? null
                    : (row.input_tokens ?? 0) + (row.other_input ?? 0),
                cachedInputTokens: row.cached_input,
                cacheCreationTokens: row.cache_creation,
                outputTokens:
                  row.output_tokens === null && row.other_output === null
                    ? null
                    : (row.output_tokens ?? 0) + (row.other_output ?? 0),
                reasoningTokens: row.reasoning,
                model: row.model,
              },
            ],
      );
      const tasks = attributeTurnsToTasks(
        taskWindows.map((window) => ({
          taskId: window.task_id,
          prompt: window.prompt,
          threadId: window.thread_id,
          startedAt: window.started_at,
          completedAt: window.completed_at,
        })),
        attributionRows,
        pricing.table,
        pricing.overrides,
      ).reverse();

      return {
        usage: {
          botId: input.botId,
          timeZone,
          ...buckets,
        },
        tasks,
      };
    },
  );

  const usageBoard: BotService["Service"]["usageBoard"] = Effect.fn("BotService.usageBoard")(
    function* (input, pricing) {
      const rows = yield* sql<{
        readonly bot_id: string | null;
        readonly input_tokens: number | null;
        readonly cached_input: number | null;
        readonly cache_creation: number | null;
        readonly output_tokens: number | null;
        readonly reasoning: number | null;
        readonly other_input: number | null;
        readonly other_output: number | null;
        readonly model: string | null;
        readonly happened_at: string | null;
      }>`
      SELECT
        json_extract(th.payload_json, '$.botId') AS bot_id,
        json_extract(t.payload_json, '$.turnTokenUsage.inputTokens') AS input_tokens,
        json_extract(t.payload_json, '$.turnTokenUsage.cachedInputTokens') AS cached_input,
        json_extract(t.payload_json, '$.turnTokenUsage.cacheCreationTokens') AS cache_creation,
        json_extract(t.payload_json, '$.turnTokenUsage.outputTokens') AS output_tokens,
        json_extract(t.payload_json, '$.turnTokenUsage.reasoningTokens') AS reasoning,
        json_extract(t.payload_json, '$.turnTokenUsage.otherUsage.inputTokens') AS other_input,
        json_extract(t.payload_json, '$.turnTokenUsage.otherUsage.outputTokens') AS other_output,
        json_extract(t.payload_json, '$.model') AS model,
        COALESCE(t.completed_at, t.started_at) AS happened_at
      FROM orchestration_v2_projection_provider_turns t
      JOIN orchestration_v2_projection_threads th ON th.thread_id = t.thread_id
      WHERE json_extract(th.payload_json, '$.botId') IS NOT NULL
    `.pipe(
        NodeSqliteClient.readOnly,
        Effect.mapError((cause) => botError("Could not read the bots' usage.", { cause })),
      );
      const taskRows = yield* sql<{
        readonly bot_id: string;
        readonly started_at: string;
        readonly completed_at: string | null;
      }>`
      SELECT bot_id, started_at, completed_at
      FROM bot_tasks
      WHERE started_at IS NOT NULL
        AND status <> 'queued'
    `.pipe(
        NodeSqliteClient.readOnly,
        Effect.mapError((cause) => botError("Could not read the bots' task windows.", { cause })),
      );

      const timeZone = input.timeZone ?? DateTime.zoneToString(DateTime.zoneMakeLocal());
      const now = yield* DateTime.now;
      const turns: BoardTurnRow[] = rows.flatMap((row) =>
        row.bot_id === null
          ? []
          : [
              {
                botId: BotId.make(row.bot_id),
                happenedAt: row.happened_at,
                inputTokens:
                  row.input_tokens === null && row.other_input === null
                    ? null
                    : (row.input_tokens ?? 0) + (row.other_input ?? 0),
                cachedInputTokens: row.cached_input,
                cacheCreationTokens: row.cache_creation,
                outputTokens:
                  row.output_tokens === null && row.other_output === null
                    ? null
                    : (row.output_tokens ?? 0) + (row.other_output ?? 0),
                reasoningTokens: row.reasoning,
                model: row.model,
              },
            ],
      );
      const tasks: BoardTaskRow[] = taskRows.map((row) => ({
        botId: BotId.make(row.bot_id),
        startedAt: row.started_at,
        completedAt: row.completed_at,
      }));
      const board = summarizeBotUsageBoard(
        turns,
        tasks,
        pricing.table,
        pricing.overrides,
        timeZone,
        DateTime.toEpochMillis(now),
        input.days ?? 14,
      );
      return { timeZone, ...board };
    },
  );

  return BotService.of({
    list,
    subscribe,
    usage,
    usageBoard,
    create,
    update,
    delete: deleteBot,
    listTasks,
    didWork,
    enqueueTask,
    listSuggestions: listSuggestionRows,
    listRoutines,
    decideSuggestion,
    requestHire,
    learn: knowledge.propose,
    delegateTask,
    addToTask,
    tellGiver,
    cancelTask,
    stopWork,
    stop,
    approveTask,
    rejectTask,
    readFile,
    writeFile,
  });
});

export const layer = Layer.effect(BotService, make);
