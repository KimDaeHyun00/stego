// The dispatcher owns queue progress. A task is claimed and sent in one wake pass; completion is
// observed from the run projection by a watcher fiber, which marks the task and wakes the bot again.
import {
  Bot,
  BotError,
  BotId,
  BotTask,
  BotTaskAttachments,
  BotTaskId,
  CommandId,
  CompletionOutcome,
  CompletionReceipt,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  IntentCheck,
  MessageId,
  ModelSelection,
  ProjectId,
  OrchestrationV2ProviderFailure,
  type OrchestrationV2Run,
  type RunId,
  ThreadId,
  WorkRulesError,
  clampManagedRuntimeMode,
  isOrchestrationV2WorkActive,
} from "@stego-dev/contracts";
import {
  SUBAGENT_RESULT_TURN_ITEM_TYPES,
  subagentResultForRun,
} from "@stego-dev/provider-core/server/subagentProjection";
import { resolveBotModelSelection } from "./botModelSelection.ts";
import { botProse } from "./botProse.ts";
import { botReaches } from "./botReach.ts";
import * as HostProcess from "@stego-dev/shared/HostProcess";
import { runRanAfter, usageLimitBlockedRun } from "@stego-dev/shared/orchestrationV2ThreadError";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";

import * as NodeSqliteClient from "@stego-dev/shared/nodeSqliteClient";
import { isNativeBotCommand, opensWithCommand } from "@stego-dev/shared/stegoCommands";
import { replyWithSentMessages, sentMessageFromToolItem } from "@stego-dev/shared/toolOutput";
import * as CompletionReceipts from "../harness/CompletionReceipts.ts";
import * as PlanArtifacts from "../harness/PlanArtifacts.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AppliedWorkRules from "../workRules/AppliedWorkRules.ts";
import { quoteSlashCommands } from "../orchestration-v2/ContextHandoffDelivery.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as UsageLimitRecoveryWorker from "../orchestration-v2/UsageLimitRecoveryWorker.ts";
import {
  renderBotPreamble,
  type BotPreambleGuardrailNote,
  type BotPreambleReviewFeedback,
  type BotPreambleTeammate,
  type BotTaskProvenance,
} from "./botPreamble.ts";
import { routineOfTask } from "./botRoutineRow.ts";
import { BotGuardrailService, makeBotGuardrailService } from "./BotGuardrailService.ts";
import * as BotKnowledge from "./BotKnowledge.ts";
import * as BotTaskInputs from "./BotTaskInputs.ts";
import * as LiveSwarmStore from "../swarm/LiveSwarmStore.ts";
import { masterSwarmNote } from "../swarm/liveSwarmWords.ts";
import * as BotChangeEvents from "./BotChangeEvents.ts";
import { OWNER_TASK_CONDITION } from "./ownerTask.ts";

// A helper's result queued behind a turn that stopped at a usage limit never arrives by itself, so
// each slice ends with a look at whether the turn can go on elsewhere.
const WATCH_SLICE_MS = 60_000;
// A reviewer and its writer disagree at most this many times before the task closes as it is:
// beyond that the loop burns tokens on taste, and the owner reads the open question instead.
const MAX_REVIEW_ROUNDS = 2;
export const BOT_MEMORY_L0_MAX_LINES = 60;
export const BOT_MEMORY_L0_MAX_BYTES = 1_536;
const BOT_GUARDRAIL_MAX_BYTES = 1_024;
const BOT_MEMORY_L0_TRUNCATED_MARKER =
  "... [L0 memory index truncated; inspect MEMORY.md in bot home for full notes]";

function sliceUtf8ToBytes(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (Buffer.byteLength(text.slice(0, mid), "utf8") <= maxBytes) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  let end = low;
  const lastCode = end > 0 ? text.charCodeAt(end - 1) : 0;
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    end -= 1;
  }
  return text.slice(0, Math.max(0, end));
}

function trimLineToBytes(line: string, maxBytes: number): string {
  if (Buffer.byteLength(line, "utf8") <= maxBytes) return line;
  if (maxBytes <= 3) return sliceUtf8ToBytes(line, maxBytes);
  return `${sliceUtf8ToBytes(line, maxBytes - 3).trimEnd()}...`;
}

/** Compresses MEMORY.md into a normalized L0 index bounded to <= 60 lines and <= 1.5KB. */
export function compactBotMemoryIndex(rawMemory: string): string {
  const normalizedLines: Array<string> = [];
  let previousBlank = false;
  for (const rawLine of rawMemory.replace(/\r\n?/g, "\n").split("\n")) {
    const line = rawLine.trimEnd();
    if (line.trim().length === 0) {
      if (normalizedLines.length > 0 && !previousBlank) {
        normalizedLines.push("");
        previousBlank = true;
      }
      continue;
    }
    normalizedLines.push(line);
    previousBlank = false;
  }
  while (normalizedLines.length > 0 && normalizedLines.at(-1) === "") {
    normalizedLines.pop();
  }
  if (normalizedLines.length === 0) return "";

  const normalized = normalizedLines.join("\n");
  if (
    normalizedLines.length <= BOT_MEMORY_L0_MAX_LINES &&
    Buffer.byteLength(normalized, "utf8") <= BOT_MEMORY_L0_MAX_BYTES
  ) {
    return normalized;
  }

  // Prefer markdown headings and concise bullets while dropping trailing prose overflow.
  const compactedLines = normalizedLines
    .filter((line) => line.length > 0 && line !== "[memory truncated]")
    .map((line) => {
      const compact = line.replace(/\s+/g, " ").trim();
      return trimLineToBytes(compact, compact.startsWith("#") ? 120 : 180);
    });

  const markerBytes = Buffer.byteLength(BOT_MEMORY_L0_TRUNCATED_MARKER, "utf8");
  const maxBodyLines = Math.max(1, BOT_MEMORY_L0_MAX_LINES - 1);
  const maxBodyBytes = Math.max(0, BOT_MEMORY_L0_MAX_BYTES - markerBytes - 1);
  const selected: Array<string> = [];
  let usedBytes = 0;

  for (const line of compactedLines) {
    if (selected.length >= maxBodyLines) break;
    const sepBytes = selected.length === 0 ? 0 : 1;
    const remaining = maxBodyBytes - usedBytes - sepBytes;
    if (remaining <= 0) break;
    const fitted =
      Buffer.byteLength(line, "utf8") <= remaining ? line : trimLineToBytes(line, remaining);
    if (fitted.length === 0) break;
    selected.push(fitted);
    usedBytes += sepBytes + Buffer.byteLength(fitted, "utf8");
  }

  selected.push(BOT_MEMORY_L0_TRUNCATED_MARKER);
  return selected.join("\n");
}

function boundGuardrailNotesBytes(
  notes: ReadonlyArray<BotPreambleGuardrailNote>,
  maxBytes = BOT_GUARDRAIL_MAX_BYTES,
): ReadonlyArray<BotPreambleGuardrailNote> {
  if (notes.length === 0) return notes;
  const bounded: Array<BotPreambleGuardrailNote> = [];
  let usedBytes = 0;
  for (const note of notes) {
    const remaining = maxBytes - usedBytes;
    if (remaining < 24 && bounded.length > 0) break;
    const summary = trimLineToBytes(note.summary, remaining);
    const bytes = Buffer.byteLength(summary, "utf8");
    if (bytes === 0 || usedBytes + bytes > maxBytes) break;
    bounded.push({ ...note, summary });
    usedBytes += bytes;
  }
  return bounded;
}

export class BotDispatcher extends Context.Service<
  BotDispatcher,
  {
    /** Claims or resumes at most one active task for this bot, then returns before the turn ends. */
    readonly wake: (botId: BotId) => Effect.Effect<void, BotError>;
    /** Deletes every thread of a bot that is gone, which also ends the turn it is in. */
    readonly deleteThreads: (botId: BotId) => Effect.Effect<void, BotError>;
    /** Test and shutdown hook: wait for every watcher this dispatcher started. */
    readonly drain: Effect.Effect<void>;
  }
>()("stego/bots/BotDispatcher") {}

function botError(message: string, input?: { botId?: BotId; taskId?: BotTaskId; cause?: unknown }) {
  return new BotError({
    message,
    ...(input?.botId === undefined ? {} : { botId: input.botId }),
    ...(input?.taskId === undefined ? {} : { taskId: input.taskId }),
    ...(input?.cause === undefined ? {} : { cause: input.cause }),
  });
}

const isBotError = Schema.is(BotError);
const isWorkRulesError = Schema.is(WorkRulesError);

/** What the owner has to settle before a task can start: a work rule names a missing model. */
function unmetRule(cause: Cause.Cause<unknown>): OrchestrationV2ProviderFailure | null {
  const error = Option.getOrUndefined(Cause.findErrorOption(cause));
  return isBotError(error) && isWorkRulesError(error.cause)
    ? {
        class: "validation_error",
        code: "work_rule_model_missing",
        message: error.message,
        retryable: true,
      }
    : null;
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
  readonly plan_gate: number;
  readonly review_gate: number;
  readonly runtime_mode: string;
  readonly role: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly archived_at: string | null;
}

interface TaskCompletion {
  /** Null for chat turns: conversation has no verified-or-not outcome ceremony. */
  readonly outcome: CompletionOutcome | null;
  readonly outcomeDetail: CompletionReceipt | null;
  /** The turn's closing text, captured for chat so the conversation renders without the thread. */
  readonly replyExcerpt: string | null;
  /** The provider's structured failure when the turn itself failed; null for every other ending. */
  readonly failureDetail: OrchestrationV2ProviderFailure | null;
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
  readonly attachments_json: string | null;
  readonly reply_to_task_id: string | null;
  readonly delegated_by_task_id: string | null;
  readonly report_for_task_id: string | null;
  readonly review_round: number;
  readonly review_for_task_id: string | null;
  readonly continues_task_id: string | null;
  readonly model_selection_json: string | null;
  readonly created_at: string;
  readonly started_at: string | null;
  readonly completed_at: string | null;
}

const decodeBot = Schema.decodeUnknownEffect(Bot);
const decodeBotTask = Schema.decodeUnknownEffect(BotTask);
const ModelSelectionJson = Schema.fromJsonString(ModelSelection);
const CompletionReceiptJson = Schema.fromJsonString(CompletionReceipt);
const decodeCompletionReceiptJson = Schema.decodeUnknownEffect(CompletionReceiptJson);
// Encoding a validated receipt is total; the stringify inside cannot throw for one.
const encodeCompletionReceiptJson = Schema.encodeSync(CompletionReceiptJson);
const ProviderFailureJson = Schema.fromJsonString(OrchestrationV2ProviderFailure);
// Encoding a validated failure is total for the same reason.
const encodeProviderFailureJson = Schema.encodeSync(ProviderFailureJson);
const decodeProviderFailureJson = Schema.decodeUnknownEffect(ProviderFailureJson);
const decodeModelSelectionJson = Schema.decodeUnknownEffect(ModelSelectionJson);
const decodeTaskAttachments = Schema.decodeUnknownEffect(Schema.fromJsonString(BotTaskAttachments));
const NullOrModelSelectionJson = Schema.fromJsonString(Schema.NullOr(ModelSelection));
const decodeNullOrModelSelectionJson = Schema.decodeUnknownEffect(NullOrModelSelectionJson);
const encodeNullOrModelSelectionJson = Schema.encodeSync(NullOrModelSelectionJson);
const encodeUnknownJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeToolItemJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      toolName: Schema.NullOr(Schema.String),
      output: Schema.optional(Schema.Unknown),
    }),
  ),
);
const decodeIntentCheckJson = Schema.decodeUnknownOption(Schema.fromJsonString(IntentCheck));

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const threadLaunch = yield* ThreadLaunchService.ThreadLaunchService;
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;
  const usageLimitRecovery = yield* UsageLimitRecoveryWorker.UsageLimitRecovery;
  const completionReceipts = yield* CompletionReceipts.CompletionReceipts;
  const botTaskInputs = yield* BotTaskInputs.BotTaskInputStore;
  const swarms = yield* LiveSwarmStore.LiveSwarmStore;
  const changeEvents = yield* BotChangeEvents.BotChangeEvents;
  const planArtifacts = yield* PlanArtifacts.PlanArtifacts;
  const projects = yield* ProjectService.ProjectService;
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const knowledge = yield* BotKnowledge.BotKnowledge;
  const workRules = yield* AppliedWorkRules.AppliedWorkRules;
  const platform = yield* HostProcess.Platform;
  const providedGuardrails = yield* Effect.serviceOption(BotGuardrailService);
  const guardrails = Option.getOrElse(providedGuardrails, () => makeBotGuardrailService(sql));
  const watcherFibers = yield* FiberSet.make<void>();
  const watchedTasks = yield* Ref.make(new Set<BotTaskId>());

  const isoNow = Effect.map(DateTime.now, (now) => DateTime.formatIso(DateTime.toUtc(now)));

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
        planGate: row.plan_gate !== 0,
        reviewGate: row.review_gate !== 0,
        runtimeMode: row.runtime_mode,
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

  const loadBot = Effect.fn("BotDispatcher.loadBot")(function* (botId: BotId) {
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
        plan_gate,
        review_gate,
        runtime_mode,
        role,
        created_at,
        updated_at,
        archived_at
      FROM bots
      WHERE bot_id = ${botId}
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => botError("Could not load bot.", { botId, cause })),
    );
    const row = rows[0];
    if (row === undefined) return yield* botError("Bot not found.", { botId });
    return yield* decodeBotRow(row);
  });

  const findOccupyingTask = Effect.fn("BotDispatcher.findOccupyingTask")(function* (botId: BotId) {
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
      WHERE bot_id = ${botId}
        AND status IN ('planning', 'active', 'awaiting_approval')
      ORDER BY ordinal ASC
      LIMIT 1
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => botError("Could not load occupying bot task.", { botId, cause })),
    );
    const row = rows[0];
    return row === undefined ? undefined : yield* decodeTaskRow(row);
  });

  const claimNextQueuedTask = Effect.fn("BotDispatcher.claimNextQueuedTask")(function* (bot: Bot) {
    // The claim, the active-task guard and the ordinal choice are one SQLite statement, so two
    // wakes cannot both claim a task even when they race before the in-process gate is observed.
    const now = yield* isoNow;
    const rows = yield* sql<BotTaskRow>`
      UPDATE bot_tasks
      SET status = CASE
        WHEN kind = 'chat' THEN 'active'
        WHEN kind = 'review' THEN 'active'
        WHEN review_round > 0 THEN 'active'
        WHEN report_for_task_id IS NOT NULL THEN 'active'
        ELSE ${bot.planGate ? "planning" : "active"}
      END,
      started_at = ${now}
      WHERE task_id = (
        SELECT task_id
        FROM bot_tasks
        WHERE bot_id = ${bot.id}
          AND status = 'queued'
        ORDER BY ordinal ASC
        LIMIT 1
      )
      AND NOT EXISTS (
        SELECT 1
        FROM bot_tasks
        WHERE bot_id = ${bot.id}
          AND status IN ('planning', 'active', 'awaiting_approval')
      )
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
      Effect.mapError((cause) => botError("Could not claim bot task.", { botId: bot.id, cause })),
    );
    const row = rows[0];
    if (row === undefined) return undefined;
    yield* changeEvents.notify;
    return yield* decodeTaskRow(row);
  });

  const completeTask = Effect.fn("BotDispatcher.completeTask")(function* (
    taskId: BotTaskId,
    status: "done" | "failed" | "cancelled",
    completion: TaskCompletion,
    projectId: ProjectId,
  ) {
    const now = yield* isoNow;
    yield* sql`
      UPDATE bot_tasks
      SET status = ${status},
          outcome = ${completion.outcome},
          outcome_detail_json = ${completion.outcomeDetail === null ? null : encodeCompletionReceiptJson(completion.outcomeDetail)},
          reply_excerpt = ${completion.replyExcerpt},
          failure_detail = ${completion.failureDetail === null ? null : encodeProviderFailureJson(completion.failureDetail)},
          completed_at = ${now}
      WHERE task_id = ${taskId}
        AND status IN ('planning', 'active')
    `.pipe(Effect.mapError((cause) => botError("Could not finish bot task.", { taskId, cause })));
    const hasGuardrailSignal =
      status === "failed" ||
      (completion.outcome !== null &&
        completion.outcome !== "verified" &&
        completion.outcome !== "cancelled") ||
      (completion.outcomeDetail?.remainingRisks !== null &&
        completion.outcomeDetail?.remainingRisks !== undefined);
    if (hasGuardrailSignal) {
      yield* guardrails.invalidateProject(projectId);
    }
    yield* changeEvents.notify;
  });

  const parkTaskForApproval = Effect.fn("BotDispatcher.parkTaskForApproval")(function* (
    taskId: BotTaskId,
    plan: string,
  ) {
    yield* sql`
      UPDATE bot_tasks
      SET status = 'awaiting_approval',
          plan_text = ${plan}
      WHERE task_id = ${taskId}
        AND status = 'planning'
    `.pipe(
      Effect.mapError((cause) =>
        botError("Could not park bot task for approval.", { taskId, cause }),
      ),
    );
    yield* changeEvents.notify;
  });

  const parkTaskForReview = Effect.fn("BotDispatcher.parkTaskForReview")(function* (
    task: BotTask,
    completion: TaskCompletion,
  ) {
    const receipt = completion.outcomeDetail;
    // The review is a fresh enqueue, so it freezes the reviewer setting as it stands when the
    // verdict is owed. Null copies the writer task's freeze; a configured selection is copied
    // verbatim. Neither path substitutes another account when the chosen target is unavailable.
    const reviewBot = yield* loadBot(task.botId);
    const reviewModelSelection = reviewBot.reviewModelSelection ?? task.modelSelection;

    // Outcome lands with the park, not with the verdict: the writer's claims are part of what
    // the reviewer judges, and a crash before the verdict never erases them.
    yield* sql`
      UPDATE bot_tasks
      SET status = 'reviewing',
          outcome = ${completion.outcome},
          outcome_detail_json = ${completion.outcomeDetail === null ? null : encodeCompletionReceiptJson(completion.outcomeDetail)},
          reply_excerpt = ${completion.replyExcerpt},
          failure_detail = ${completion.failureDetail === null ? null : encodeProviderFailureJson(completion.failureDetail)}
      WHERE task_id = ${task.id}
        AND status IN ('planning', 'active')
    `.pipe(
      Effect.mapError((cause) =>
        botError("Could not park bot task for review.", { taskId: task.id, cause }),
      ),
    );

    const reviewId = BotTaskId.make(`bot-task:${yield* random.uuidV4().pipe(Effect.orDie)}`);
    const now = yield* isoNow;
    yield* sql`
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
        review_round,
        review_for_task_id,
        model_selection_json,
        created_at,
        completed_at
      )
      SELECT
        ${reviewId},
        ${task.botId},
        COALESCE(MAX(ordinal), 0) + 1,
        ${renderReviewPrompt(task, receipt)},
        'queued',
        NULL,
        NULL,
        NULL,
        NULL,
        'review',
        NULL,
        NULL,
        NULL,
        NULL,
        NULL,
        ${task.reviewRound},
        ${task.id},
        ${reviewModelSelection === undefined ? null : encodeNullOrModelSelectionJson(reviewModelSelection)},
        ${now},
        NULL
      FROM bot_tasks
      WHERE bot_id = ${task.botId}
    `.pipe(
      Effect.mapError((cause) =>
        botError("Could not queue the bot review task.", { taskId: task.id, cause }),
      ),
    );
    yield* changeEvents.notify;
  });

  const assignThread = Effect.fn("BotDispatcher.assignThread")(function* (
    task: BotTask,
    threadId: ThreadId,
  ) {
    const rows = yield* sql<{ readonly task_id: string }>`
      UPDATE bot_tasks
      SET thread_id = ${threadId}
      WHERE task_id = ${task.id}
        AND status IN ('planning', 'active')
      RETURNING task_id
    `.pipe(
      Effect.mapError((cause) =>
        botError("Could not bind bot task thread.", {
          botId: task.botId,
          taskId: task.id,
          cause,
        }),
      ),
    );
    if (rows.length === 0) {
      return yield* botError("Could not bind bot task thread.", {
        botId: task.botId,
        taskId: task.id,
      });
    }
    yield* changeEvents.notify;
  });

  /** Whether a turn looks back: every tenth since the bot last kept something or asked to. */
  const looksBack = Effect.fnUntraced(function* (task: BotTask) {
    if (task.reportForTaskId !== undefined) return false;
    const asked = sql`
      FROM bot_suggestions
      WHERE bot_id = ${task.botId}
        AND learn_json IS NOT NULL
        AND json_extract(learn_json, '$.outside') IS NULL
    `;
    const [count] = yield* sql<{ readonly turns: number; readonly open: number }>`
      SELECT
        (
          SELECT COUNT(*)
          FROM bot_tasks
          WHERE bot_id = ${task.botId}
            AND kind <> 'review'
            AND report_for_task_id IS NULL
            AND ordinal <= ${task.ordinal}
            AND created_at > COALESCE((SELECT MAX(created_at) ${asked}), '')
        ) AS turns,
        (SELECT COUNT(*) ${asked} AND status = 'pending') AS open
    `.pipe(NodeSqliteClient.readOnly);
    return (
      count !== undefined &&
      count.turns > 0 &&
      count.turns % 10 === 0 &&
      count.open < BotKnowledge.MAX_OPEN_PROPOSALS
    );
  });

  // A bot keeps talk out of its working session. The chief only talks: what a report made it ask
  // or tell the owner is what the owner's next message is about, so both share one thread.
  const latestBotThreadId = Effect.fn("BotDispatcher.latestBotThreadId")(function* (
    { id: botId, role }: Bot,
    kind: "chat" | "task",
  ) {
    const rows = yield* sql<{ readonly thread_id: string }>`
      SELECT thread_id
      FROM bot_tasks
      WHERE bot_id = ${botId}
        AND ${role === "chief" ? sql`kind <> 'review'` : sql`kind = ${kind}`}
        AND thread_id IS NOT NULL
      ORDER BY ordinal DESC
      LIMIT 1
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => botError("Could not load bot thread.", { botId, cause })),
    );
    const threadId = rows[0]?.thread_id;
    return threadId === undefined ? undefined : ThreadId.make(threadId);
  });

  const usableShell = Effect.fnUntraced(function* (bot: Bot, threadId: ThreadId) {
    const shell = yield* threadManagement
      .getThreadShell(threadId)
      .pipe(Effect.mapError((cause) => botError("Could not load bot thread.", { cause })));
    if (
      shell === null ||
      shell.deletedAt !== null ||
      shell.archivedAt !== null ||
      shell.lineage.sideChat === true ||
      (shell.botId !== undefined && shell.botId !== bot.id)
    ) {
      return undefined;
    }
    return shell;
  });

  /** What the owner asked for, while they can still be asked what they mean by it. */
  const ownRequestOf = Effect.fn("BotDispatcher.ownRequestOf")(function* (
    task: BotTask,
    mode: "plan" | "execute",
  ) {
    // An approved plan and a review's verdict have settled what the work is.
    if ((mode === "execute" && task.plan !== null) || task.reviewRound > 0) return undefined;
    const rows = yield* sql<{ readonly intent_check_json: string | null }>`
      SELECT task.intent_check_json
      FROM bot_tasks AS task
      WHERE task.task_id = ${task.id} AND ${sql.literal(OWNER_TASK_CONDITION)}
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) =>
        botError("Could not read how to check a bot task.", {
          botId: task.botId,
          taskId: task.id,
          cause,
        }),
      ),
    );
    if (rows[0] === undefined) return undefined;
    return {
      // An answer closes a question, so it leaves nothing open of its own.
      text: task.replyToTaskId === undefined ? task.prompt : "",
      check: Option.getOrUndefined(decodeIntentCheckJson(rows[0].intent_check_json)),
    };
  });

  /** The routine that started a task, and whose words its instruction is. */
  const routineOf = Effect.fn("BotDispatcher.routineOf")(function* (task: BotTask) {
    if (task.routineId === undefined) return undefined;
    const [row] = yield* sql<{
      readonly name: string;
      readonly instruction: string;
      readonly written_by_bot: number;
    }>`
      SELECT name, instruction, written_by_bot
      FROM bot_routines
      WHERE routine_id = ${task.routineId}
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) =>
        botError("Could not load the routine of a bot task.", {
          botId: task.botId,
          taskId: task.id,
          cause,
        }),
      ),
    );
    // It may have been rewritten or removed while this run waited in the queue.
    const writer: "owner" | "bot" | null =
      row === undefined || row.instruction !== task.prompt
        ? null
        : row.written_by_bot === 0
          ? "owner"
          : "bot";
    return { id: task.routineId, name: row?.name ?? null, writer };
  });

  const dispatchTask = Effect.fn("BotDispatcher.dispatchTask")(function* (bot: Bot, task: BotTask) {
    const mode = task.status === "planning" ? ("plan" as const) : ("execute" as const);
    // The bot's configured mode governs every dispatch, conversation included, not just the first
    // launch: a reused thread otherwise keeps the mode it was born with. A conversation is held
    // back from changing files by its instructions, as a planning turn is.
    const targetRuntimeMode =
      clampManagedRuntimeMode(settingsService.managedPolicy, bot.runtimeMode) ?? bot.runtimeMode;
    // Gated tasks need per-phase deterministic ids: reusing the planning id would replay the
    // planning turn instead of accepting the owner-approved execution message. Revision rounds
    // salt the same way: a task sent back by review must not replay the turn the verdict rejected.
    const idSuffix =
      (mode === "plan" || task.plan !== null ? `:${mode}` : "") +
      (task.reviewRound > 0 ? `:r${task.reviewRound}` : "");
    const commandId = CommandId.make(`bot-task:${task.id}${idSuffix}`);
    const messageId = MessageId.make(`bot-task-message:${task.id}${idSuffix}`);
    const { declined, needsSoul, ...home } = yield* knowledge.open(bot);
    // The selection frozen at enqueue decides which account this task runs on, even when the
    // owner edits the bot while the task waits. Legacy rows without a freeze read the live bot.
    const selectionBot =
      task.modelSelection === undefined ? bot : { ...bot, modelSelection: task.modelSelection };
    const modelSelection = yield* resolveBotModelSelection(
      selectionBot,
      projects,
      settingsService,
      workRules,
      task.prompt,
    );
    const project = yield* projects.getById(bot.projectId).pipe(Effect.orElseSucceed(Option.none));
    const routine = yield* routineOf(task);
    // The owner's own provider command goes out bare: inside the operating input it is only text.
    const nativeCommand =
      mode === "execute" &&
      task.plan === null &&
      task.reviewRound === 0 &&
      task.kind !== "review" &&
      task.replyToTaskId === undefined &&
      task.delegatedByTaskId === undefined &&
      task.reportForTaskId === undefined &&
      task.continuesTaskId === undefined &&
      (routine === undefined || routine.writer === "owner") &&
      isNativeBotCommand(
        { text: task.prompt, attachments: task.attachments },
        yield* providerRegistry.getProviders,
        modelSelection.instanceId,
        Option.getOrUndefined(project)?.workspaceRoot,
      );
    // An answer carries the question it answers server-side: the model sees request, question and
    // answer together, while the stored user-visible message stays the owner's reply text alone.
    let inputTask = task;
    let replyThreadId: ThreadId | undefined;
    if (task.replyToTaskId !== undefined) {
      const parentRows = yield* sql<{
        readonly prompt: string;
        readonly outcome_detail_json: string | null;
        readonly thread_id: string | null;
      }>`
        SELECT prompt, outcome_detail_json, thread_id
        FROM bot_tasks
        WHERE task_id = ${task.replyToTaskId}
          AND bot_id = ${bot.id}
      `.pipe(
        NodeSqliteClient.readOnly,
        Effect.mapError((cause) =>
          botError("Could not load the answered bot task.", {
            botId: bot.id,
            taskId: task.id,
            cause,
          }),
        ),
      );
      const parent = parentRows[0];
      if (parent === undefined) {
        return yield* botError("The answered bot task is no longer available.", {
          botId: bot.id,
          taskId: task.id,
        });
      }
      const detail =
        parent.outcome_detail_json === null
          ? null
          : yield* decodeCompletionReceiptJson(parent.outcome_detail_json).pipe(
              Effect.mapError((cause) =>
                botError("Could not read the answered task's question.", {
                  botId: bot.id,
                  taskId: task.id,
                  cause,
                }),
              ),
            );
      if (parent.thread_id !== null) replyThreadId = ThreadId.make(parent.thread_id);
      inputTask = {
        ...task,
        prompt: encodeUnknownJson({
          request: parent.prompt,
          question: detail?.summary ?? null,
          answer: task.prompt,
        }) as BotTask["prompt"],
      };
    } else if (opensWithCommand(task.prompt, "logout")) {
      // Antigravity would find it inside the operating input too, and sign its account out.
      inputTask = { ...task, prompt: quoteSlashCommands(task.prompt) as BotTask["prompt"] };
    }
    // The visible message stays the owner's words; the operating input travels server-side,
    // keyed by this dispatch's deterministic message id. Written before acceptance so no turn
    // that needs it starts bare; first write wins, so retries replay byte-identical input.
    // The roster is guidance, not gate: a failed read only leaves the team section out.
    const teammates = yield* sql<{
      readonly bot_id: string;
      readonly name: string;
      readonly role: Bot["role"];
      readonly purpose: string;
      readonly project_id: ProjectId;
    }>`
      SELECT bot_id, name, role, purpose, project_id
      FROM bots
      WHERE archived_at IS NULL
      ORDER BY created_at ASC, bot_id ASC
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.map((rows) =>
        rows.filter((row) =>
          // The chief works through the captains; `bot_list` shows it who stands below them.
          bot.role === "chief"
            ? row.role !== "teammate"
            : botReaches(bot, { role: row.role, projectId: row.project_id }),
        ),
      ),
      Effect.flatMap((rows) =>
        Effect.forEach(rows, (row) =>
          Effect.map(
            bot.role !== "chief" || row.role === "chief"
              ? Effect.succeedNone
              : projects.getById(row.project_id),
            (project): BotPreambleTeammate => ({
              id: row.bot_id,
              name: row.name,
              role: row.role,
              purpose: row.purpose,
              ...(Option.isNone(project) ? {} : { project: project.value.title }),
            }),
          ),
        ),
      ),
      Effect.orElseSucceed((): ReadonlyArray<BotPreambleTeammate> => []),
    );
    // Provenance decides whose voice the frame speaks in. Unlike the roster it is not advisory:
    // a misframed first write is baked into the turn permanently, so a failed read fails the
    // dispatch — the retry then renders it properly. A missing parent row cannot happen through
    // the write path; owner framing there keeps the work moving.
    const lineageBot = Effect.fn("BotDispatcher.lineageBot")(function* (lineageTaskId: string) {
      const rows = yield* sql<{
        readonly name: string;
        readonly role: Bot["role"];
        readonly outcome: string | null;
        readonly delegated_by_task_id: string | null;
      }>`
        SELECT b.name, b.role, t.outcome, t.delegated_by_task_id
        FROM bot_tasks t
        JOIN bots b ON b.bot_id = t.bot_id
        WHERE t.task_id = ${lineageTaskId}
      `.pipe(
        NodeSqliteClient.readOnly,
        Effect.mapError((cause) =>
          botError("Could not read bot task lineage.", { botId: bot.id, taskId: task.id, cause }),
        ),
      );
      return rows[0];
    });
    const provenance: BotTaskProvenance =
      task.delegatedByTaskId !== undefined
        ? yield* Effect.map(lineageBot(task.delegatedByTaskId), (by) =>
            by === undefined ? ({ kind: "owner" } as const) : ({ kind: "delegated", by } as const),
          )
        : task.reportForTaskId !== undefined
          ? yield* Effect.map(lineageBot(task.reportForTaskId), (from) =>
              from === undefined
                ? ({ kind: "owner" } as const)
                : ({ kind: "report", from, asks: from.outcome === "needs_input" } as const),
            )
          : routine === undefined
            ? ({ kind: "owner" } as const)
            : ({ kind: "routine", ...routine } as const);
    const assignment =
      task.continuesTaskId === undefined ? undefined : yield* lineageBot(task.continuesTaskId);
    const answersTo =
      assignment === undefined || assignment.delegated_by_task_id === null
        ? undefined
        : yield* lineageBot(assignment.delegated_by_task_id);
    const reviewFeedbacks: ReadonlyArray<BotPreambleReviewFeedback> =
      task.reviewRound > 0
        ? yield* sql<{
            readonly review_round: number;
            readonly outcome: string | null;
            readonly outcome_detail_json: string | null;
          }>`
            SELECT review_round, outcome, outcome_detail_json
            FROM bot_tasks
            WHERE review_for_task_id = ${task.id}
              AND kind = 'review'
              AND status IN ('done', 'failed', 'cancelled')
            ORDER BY review_round ASC
          `.pipe(
            NodeSqliteClient.readOnly,
            Effect.mapError((cause) =>
              botError("Could not load prior review feedback.", {
                botId: bot.id,
                taskId: task.id,
                cause,
              }),
            ),
            Effect.flatMap((rows) =>
              Effect.forEach(rows, (row) =>
                Effect.gen(function* () {
                  const receipt =
                    row.outcome_detail_json === null
                      ? null
                      : yield* decodeCompletionReceiptJson(row.outcome_detail_json).pipe(
                          Effect.orElseSucceed(() => null),
                        );
                  return {
                    round: row.review_round + 1,
                    outcome: row.outcome,
                    summary:
                      receipt === null
                        ? "The review ended without a verdict receipt; treat the work as unverified and finish it properly."
                        : receipt.summary,
                  };
                }),
              ),
            ),
          )
        : [];
    const guardrailNotes =
      task.kind === "task"
        ? boundGuardrailNotesBytes(
            yield* guardrails
              .selectForTask({
                projectId: bot.projectId,
                prompt: task.prompt,
                excludeTaskId: task.id,
                maxTotalChars: BOT_GUARDRAIL_MAX_BYTES,
              })
              .pipe(Effect.orElseSucceed(() => [])),
          )
        : [];
    const swarmNote =
      bot.role === "master" && task.kind !== "review"
        ? masterSwarmNote(
            (yield* swarms.list.pipe(Effect.orElseSucceed(() => []))).filter(
              (swarm) => swarm.botId === bot.id,
            ),
            DateTime.toEpochMillis(yield* DateTime.now),
          )
        : undefined;
    const learning =
      task.kind === "review"
        ? undefined
        : {
            declined,
            needsSoul,
            // A reminder, not a gate: a failed count leaves it out.
            lookBack: yield* looksBack(task).pipe(Effect.orElseSucceed(() => false)),
          };
    const ownRequest = yield* ownRequestOf(task, mode);
    const workNote = yield* workRules.noteFor({
      surface: "bot",
      projectId: bot.projectId,
      instanceId: modelSelection.instanceId,
      cwd: Option.isNone(project) ? null : project.value.workspaceRoot,
      leadsSwarms: bot.role === "master",
      prompt: task.prompt,
      ...(ownRequest === undefined ? {} : { request: ownRequest }),
    });
    const renderedInput = renderBotPreamble({
      ...home,
      ...(yield* settingsService.getSettings.pipe(
        Effect.map(({ ponytail, playbook }) => ({ ponytail, playbook })),
        Effect.orElseSucceed(() => ({ ponytail: false, playbook: false })),
      )),
      bot,
      task: inputTask,
      memory: compactBotMemoryIndex(home.memory),
      platform,
      mode,
      approvedPlan: mode === "execute" ? task.plan : null,
      teammates,
      provenance,
      ...(answersTo === undefined ? {} : { answersTo }),
      ...(swarmNote === undefined ? {} : { swarmNote }),
      ...(learning === undefined ? {} : { learning }),
      ...(reviewFeedbacks.length > 0 ? { reviewFeedbacks } : {}),
      ...(guardrailNotes.length > 0 ? { guardrailNotes } : {}),
      ...(workNote === undefined ? {} : { workNote }),
    });
    if (!nativeCommand) {
      yield* botTaskInputs
        .put({
          messageId,
          taskId: task.id,
          phase: mode,
          renderedInput,
        })
        .pipe(
          Effect.mapError((cause) =>
            botError("Could not store bot task input.", {
              botId: bot.id,
              taskId: task.id,
              cause,
            }),
          ),
        );
    }
    const text = task.prompt;
    // An answer belongs to the thread its question ran in — never to whatever unrelated task
    // happened to run latest. Only without either pointer does the kind's latest thread apply.
    const inheritedThreadId = task.threadId ?? replyThreadId;
    // A review must start without the writer's context: reusing the latest thread would hand the
    // reviewer the same session that produced the work, and the verdict stops being fresh. Only a
    // crash-retried review keeps its own thread, which is recovery rather than inheritance.
    const candidateThreadId =
      inheritedThreadId ??
      (task.kind === "review" ? undefined : yield* latestBotThreadId(bot, task.kind));

    if (candidateThreadId !== undefined) {
      const shell = yield* usableShell(bot, candidateThreadId);
      // A bot that moved to another project starts afresh there, in that project's folder.
      if (
        shell !== undefined &&
        (inheritedThreadId !== undefined || shell.projectId === bot.projectId)
      ) {
        // Bind before dispatch: if the server exits after accepting the message, recovery can
        // resume the same thread instead of losing the only durable pointer to it.
        if (task.threadId === null) yield* assignThread(task, candidateThreadId);
        if (shell.runtimeMode !== targetRuntimeMode) {
          // Threads keep the mode they launched with, so a reused session would silently ignore
          // the bot's current setting. Failing the task beats running it at the wrong ceiling.
          yield* threadManagement
            .dispatch({
              type: "thread.runtime-mode.set",
              commandId: CommandId.make(`bot-task:${task.id}${idSuffix}:runtime-mode`),
              threadId: candidateThreadId,
              runtimeMode: targetRuntimeMode,
            })
            .pipe(
              Effect.mapError((cause) =>
                botError("Could not apply the bot's permission mode to its thread.", {
                  botId: bot.id,
                  taskId: task.id,
                  cause,
                }),
              ),
            );
        }
        const sent = yield* threadManagement
          .sendToThread({
            projectId: shell.projectId,
            commandId,
            threadId: candidateThreadId,
            messageId,
            text,
            attachments: task.attachments ?? [],
            modelSelection,
            mode: "queue",
            createdBy: "user",
            creationSource: "server",
          })
          .pipe(
            Effect.mapError((cause) =>
              botError("Could not send bot task to its thread.", {
                botId: bot.id,
                taskId: task.id,
                cause,
              }),
            ),
          );
        return { threadId: candidateThreadId, runId: sent.run.id };
      }
      if (inheritedThreadId !== undefined) {
        return yield* botError("The bot task's thread is no longer available.", {
          botId: bot.id,
          taskId: task.id,
        });
      }
    }

    const launched = yield* threadLaunch
      .launch({
        commandId,
        projectId: bot.projectId,
        title: bot.name,
        titleRenamed: true,
        modelSelection,
        runtimeMode: targetRuntimeMode,
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        workspaceStrategy: { type: "root" },
        initialMessage: {
          messageId,
          text,
          attachments: task.attachments ?? [],
        },
        createdBy: "user",
        creationSource: "server",
        botId: bot.id,
      })
      .pipe(
        Effect.mapError((cause) =>
          botError("Could not launch bot thread.", {
            botId: bot.id,
            taskId: task.id,
            cause,
          }),
        ),
      );
    const run = launched.projection.runs.find((candidate) => candidate.userMessageId === messageId);
    if (run === undefined) {
      return yield* botError("The launched bot run was not visible in the thread projection.", {
        botId: bot.id,
        taskId: task.id,
      });
    }
    yield* assignThread(task, launched.threadId);
    return { threadId: launched.threadId, runId: run.id };
  });

  /** The turn that goes on with a turn's work after it stopped at a usage limit. */
  const continuationOf = (task: BotTask, threadId: ThreadId, runId: RunId) =>
    threadManagement.getThreadRecords(threadId, ["runs"]).pipe(
      Effect.map(({ runs }) =>
        runs.findLast(
          (run) =>
            run.usageLimitContinuationOfRunId === runId &&
            // A restart cancels one that was not sent yet.
            (run.status !== "cancelled" || run.startedAt !== null),
        ),
      ),
      Effect.mapError((cause) =>
        botError("Could not read how the bot turn goes on.", {
          botId: task.botId,
          taskId: task.id,
          cause,
        }),
      ),
    );

  /** The turn that stopped the thread at a usage limit, once no helper is at work. */
  const limitedTurn = (task: BotTask, threadId: ThreadId) =>
    threadManagement
      .getThreadRecords(threadId, ["runs", "subagents", "turnItems"], { turnItemTypes: ["error"] })
      .pipe(
        Effect.map(({ runs, subagents, turnItems }) =>
          subagents.some((helper) => isOrchestrationV2WorkActive(helper.status))
            ? null
            : usageLimitBlockedRun(runs, turnItems, null),
        ),
        Effect.mapError((cause) =>
          botError("Could not read whether the bot turn stopped at a usage limit.", {
            botId: task.botId,
            taskId: task.id,
            cause,
          }),
        ),
      );

  const waitForTerminalRun = Effect.fn("BotDispatcher.waitForTerminalRun")(function* (
    task: BotTask,
    threadId: ThreadId,
    runId: RunId,
    projectId: ProjectId,
  ) {
    let targetRunId = runId;
    while (true) {
      const waited = yield* threadManagement
        .waitForThread({
          projectId,
          threadId,
          runId: targetRunId,
          timeoutMs: WATCH_SLICE_MS,
          // The turn that starts helpers only announces them; the answer follows their results.
          // shortcut: a helper that resumes hours later wakes the bot outside any task, give that
          // turn a task of its own if owners miss its answer.
          untilDelegatedWorkSettled: true,
        })
        .pipe(
          Effect.mapError((cause) =>
            botError("Could not watch bot run.", {
              botId: task.botId,
              taskId: task.id,
              cause,
            }),
          ),
        );
      if (waited.run === null) {
        return yield* botError("The bot run disappeared before it finished.", {
          botId: task.botId,
          taskId: task.id,
        });
      }
      if (waited.timedOut) {
        yield* usageLimitRecovery.moveOn({ threadId, taskId: task.id });
        // With no account to go on with, the helpers' results stay queued behind that turn, and the
        // task ends as it does without helpers.
        const limited = yield* limitedTurn(task, threadId);
        if (limited !== null && !runRanAfter(waited.run, limited)) return limited;
        continue;
      }
      // If this turn never began or was taken back, the thread's newest answer is an older one.
      const run =
        waited.resultRun !== undefined && waited.resultRun.ordinal > waited.run.ordinal
          ? waited.resultRun
          : waited.run;
      if (run.status !== "failed") return run;
      const continuation = continuationOf(task, threadId, run.id);
      const next =
        (yield* continuation) ??
        (yield* usageLimitRecovery
          .moveOn({ threadId, taskId: task.id })
          .pipe(Effect.andThen(continuation)));
      if (next === undefined) return run;
      targetRunId = next.id;
    }
  });

  const terminalTextForRun = Effect.fn("BotDispatcher.terminalTextForRun")(function* (
    task: BotTask,
    threadId: ThreadId,
    run: OrchestrationV2Run,
  ) {
    const records = yield* threadManagement
      .getThreadRecords(threadId, ["messages", "turnItems", "providerTurns"], {
        messageRoles: ["assistant"],
        messageRunIds: [run.id],
        turnItemRunId: run.id,
        turnItemTypes: SUBAGENT_RESULT_TURN_ITEM_TYPES,
        providerTurnAttemptIds: run.activeAttemptId === null ? [] : [run.activeAttemptId],
      })
      .pipe(
        Effect.mapError((cause) =>
          botError("Could not read the bot turn's final text.", {
            botId: task.botId,
            taskId: task.id,
            cause,
          }),
        ),
      );
    const result = subagentResultForRun(records, run);
    // A subagent fallback is diagnostic text, not a bot reply or an approvable plan.
    return result.messageId === null && result.turnItemId === null ? "" : result.text;
  });

  /**
   * The bot's answer as its owner reads it. Texts sent with `send_to_user` belong to it, also from
   * the runs before a restart, a usage limit or the helpers' results: the last words point at them.
   */
  const wholeReply = Effect.fn("BotDispatcher.wholeReply")(function* (
    task: BotTask,
    threadId: ThreadId,
    firstRunId: RunId,
    run: OrchestrationV2Run,
    lastWords: string,
  ) {
    const rows = yield* sql<{ readonly payload_json: string }>`
      SELECT item.payload_json
      FROM orchestration_v2_projection_runs first
      JOIN orchestration_v2_projection_runs run
        ON run.thread_id = first.thread_id AND run.ordinal BETWEEN first.ordinal AND ${run.ordinal}
      JOIN orchestration_v2_projection_turn_items item
        ON item.run_id = run.run_id
      WHERE first.run_id = ${firstRunId}
        AND first.thread_id = ${threadId}
        AND run.status <> 'rolled_back'
        AND item.type = 'dynamic_tool'
        AND item.inline_work_output = 1
      ORDER BY run.ordinal, item.ordinal
    `.pipe(
      Effect.mapError((cause) =>
        botError("Could not read what the bot sent.", {
          botId: task.botId,
          taskId: task.id,
          cause,
        }),
      ),
    );
    const sent = rows.flatMap(({ payload_json }) => {
      const item = Option.getOrUndefined(decodeToolItemJson(payload_json));
      return (item && sentMessageFromToolItem(item)) ?? [];
    });
    return botProse(replyWithSentMessages(sent, botProse(lastWords) ?? ""));
  });

  const terminalArtifactForRun = Effect.fn("BotDispatcher.terminalArtifactForRun")(function* (
    task: BotTask,
    threadId: ThreadId,
    firstRunId: RunId,
    run: OrchestrationV2Run,
  ) {
    // Stop while only the helpers still work leaves the turn completed. Its mark is on the
    // thread's newest turn, which can be a wake that never began.
    const { turnItems: stops } = yield* threadManagement
      .getThreadRecords(threadId, ["turnItems"], { turnItemTypes: ["run_interrupt_request"] })
      .pipe(
        Effect.mapError((cause) =>
          botError("Could not read whether the bot turn was stopped.", {
            botId: task.botId,
            taskId: task.id,
            cause,
          }),
        ),
      );
    const stopped = stops.some(
      (item) =>
        item.startedAt !== null &&
        DateTime.isGreaterThan(item.startedAt, run.startedAt ?? run.requestedAt),
    );
    if (run.status !== "completed" || stopped) {
      // Rolled-back, interrupted and cancelled turns are deliberate stops, not failed work: the
      // task reads cancelled unless the turn itself failed.
      const outcome: CompletionOutcome = run.status === "failed" ? "failed" : "cancelled";
      const { turnItems } = yield* threadManagement
        .getThreadRecords(threadId, ["turnItems"], {
          messageRoles: [],
          turnItemRunId: run.id,
          turnItemTypes: ["assistant_message", "error"],
        })
        .pipe(Effect.orElseSucceed(() => ({ messages: [], turnItems: [], providerTurns: [] })));
      let failureDetail: OrchestrationV2ProviderFailure | null = null;
      if (run.status === "failed") {
        // The turn's error items carry the provider's structured, already-redacted failure; the
        // last one is what stopped the run, and the owner reads it instead of a bare "failed".
        const lastError = turnItems.findLast(
          (item) => item.type === "error" && item.status !== "cancelled",
        );
        failureDetail = lastError?.type === "error" ? lastError.failure : null;
      }
      // The owner was reading these words when the turn ended, so they stay in the conversation.
      // Undone work takes its words with it, and part of a plan is no answer.
      const lastWords = turnItems.findLast(
        (item) => item.type === "assistant_message" && item.text.trim() !== "",
      );
      const replyExcerpt =
        run.status === "rolled_back" || task.status === "planning"
          ? null
          : yield* wholeReply(
              task,
              threadId,
              firstRunId,
              run,
              lastWords?.type === "assistant_message" ? lastWords.text : "",
            );
      return {
        type: "finish" as const,
        status: outcome === "failed" ? ("failed" as const) : ("cancelled" as const),
        completion: {
          outcome,
          outcomeDetail: null,
          replyExcerpt,
          failureDetail,
        },
      };
    }

    const text = yield* terminalTextForRun(task, threadId, run);
    if (task.kind === "chat") {
      return {
        type: "finish" as const,
        status: "done" as const,
        completion: {
          outcome: null,
          outcomeDetail: null,
          replyExcerpt: yield* wholeReply(task, threadId, firstRunId, run, text),
          failureDetail: null,
        },
      };
    }
    if (task.status === "planning") {
      const extraction = planArtifacts.extract(botProse(text) ?? "");
      if (extraction.type === "plan") {
        return { type: "park" as const, plan: extraction.plan };
      }
      yield* Effect.logWarning("bot planning turn produced no usable plan", {
        botId: task.botId,
        taskId: task.id,
        extraction: extraction.type,
      });
      return {
        type: "finish" as const,
        status: "failed" as const,
        completion: {
          outcome: "failed" as const,
          outcomeDetail: null,
          replyExcerpt: null,
          failureDetail: {
            class: "validation_error" as const,
            code: "bot_plan_missing",
            message: "The bot did not return a usable plan. No execution was started.",
            retryable: true,
          },
        },
      };
    }

    const extraction = completionReceipts.extract(text);
    // The receipt grades the work; the words around it are the bot's actual answer to the owner.
    const replyExcerpt = yield* wholeReply(task, threadId, firstRunId, run, text);
    const completion =
      extraction.type === "receipt"
        ? {
            outcome: extraction.receipt.outcome,
            outcomeDetail: extraction.receipt,
            replyExcerpt,
            failureDetail: null,
          }
        : {
            outcome:
              extraction.type === "missing"
                ? ("completed_unverified" as const)
                : ("malformed_completion" as const),
            outcomeDetail: null,
            replyExcerpt,
            failureDetail: null,
          };
    return { type: "finish" as const, status: "done" as const, completion };
  });

  const waitForTerminalCompletion = Effect.fn("BotDispatcher.waitForTerminalCompletion")(function* (
    task: BotTask,
    threadId: ThreadId,
    runId: RunId,
    projectId: ProjectId,
  ) {
    const run = yield* waitForTerminalRun(task, threadId, runId, projectId);
    const artifact = yield* terminalArtifactForRun(task, threadId, runId, run);
    return { run, artifact };
  });

  const logWatcherProblem = (cause: Cause.Cause<unknown>, task: BotTask) =>
    Effect.logWarning("bot task watcher failed", {
      botId: task.botId,
      taskId: task.id,
      cause,
    });

  const startWatcher = Effect.fnUntraced(function* (
    bot: Bot,
    task: BotTask,
    threadId: ThreadId,
    runId: RunId,
    projectId: ProjectId,
  ) {
    const shouldStart = yield* Ref.modify(watchedTasks, (current) => {
      if (current.has(task.id)) return [false, current] as const;
      const next = new Set(current);
      next.add(task.id);
      return [true, next] as const;
    });
    if (!shouldStart) return;

    const program = Effect.gen(function* () {
      const outcome = yield* Effect.exit(
        waitForTerminalCompletion(task, threadId, runId, projectId),
      );
      // Shutdown interrupts every watcher. That is not a failed turn: leave the task active so
      // startup recovery resumes it instead of rewriting history while the server exits.
      if (
        Exit.isFailure(outcome) &&
        (Cause.hasInterruptsOnly(outcome.cause) || outcome.cause.reasons.some(Cause.isDieReason))
      ) {
        return yield* Effect.failCause(outcome.cause);
      }
      // Only a terminal run decides the task. A projection/watch error is unknown, not a failed
      // turn, so keep the task active and retry; startup recovery covers a shutdown during the wait.
      const terminal = Exit.isSuccess(outcome) ? outcome.value : null;
      if (Exit.isFailure(outcome)) {
        yield* logWatcherProblem(outcome.cause, task);
      } else if (terminal !== null && terminal.run.status !== "completed") {
        yield* Effect.logWarning("bot task turn ended unsuccessfully", {
          botId: task.botId,
          taskId: task.id,
          runStatus: terminal.run.status,
        });
      }
      if (terminal !== null) {
        // The review gate intercepts a finishing task before its verdict: failed or cancelled work
        // has nothing to approve, chat and reviews themselves never recurse, and after the round
        // ceiling the task closes as it stands instead of looping on taste.
        const reviewable =
          terminal.artifact.type === "finish" &&
          terminal.artifact.status === "done" &&
          bot.reviewGate &&
          task.kind === "task" &&
          task.reviewRound < MAX_REVIEW_ROUNDS;
        const recordTerminal =
          terminal.artifact.type === "park"
            ? parkTaskForApproval(task.id, terminal.artifact.plan)
            : reviewable
              ? parkTaskForReview(task, terminal.artifact.completion)
              : completeTask(
                  task.id,
                  terminal.artifact.status,
                  terminal.artifact.completion,
                  bot.projectId,
                );
        const terminalWritten = yield* recordTerminal.pipe(
          Effect.as(true),
          Effect.catchCauseIf(
            (cause) => !Cause.hasInterruptsOnly(cause),
            (cause) => logWatcherProblem(cause, task).pipe(Effect.as(false)),
          ),
        );
        if (!terminalWritten) yield* Effect.sleep("5 seconds");
      } else {
        yield* Effect.sleep("5 seconds");
      }
      // Clear before waking: if the completion write failed, this wake is the retry that can
      // replay the same deterministic dispatch instead of seeing its own watcher and returning.
      yield* Ref.update(watchedTasks, (current) => {
        const next = new Set(current);
        next.delete(task.id);
        return next;
      });
      // What the turn wrote into the bot's own files waits for the owner from now on. An archived
      // bot may be on its way out, and its home with it.
      yield* loadBot(bot.id).pipe(
        Effect.flatMap((ended) =>
          ended.archivedAt === null ? knowledge.reconcile(ended) : Effect.void,
        ),
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterruptsOnly(cause),
          (cause) => logWatcherProblem(cause, task),
        ),
      );
      yield* wake(bot.id).pipe(
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterruptsOnly(cause),
          (cause) => logWatcherProblem(cause, task),
        ),
      );
    }).pipe(
      Effect.ensuring(
        Ref.update(watchedTasks, (current) => {
          const next = new Set(current);
          next.delete(task.id);
          return next;
        }),
      ),
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        (cause) => logWatcherProblem(cause, task),
      ),
    );
    yield* program.pipe(FiberSet.run(watcherFibers), Effect.asVoid);
  });

  // Completion of delegated work owes the delegating bot a report. Reconciliation scans for the
  // owe rather than the terminal write, so cancel, reject, completion and a crash mid-write all
  // converge on the same durable end state: exactly one report per delegated task, guaranteed by
  // the bot_one_report index when scans race.
  const REPORT_PROMPT_EXCERPT_LIMIT = 800;

  interface OwedReportRow {
    readonly task_id: string;
    readonly ordinal: number;
    readonly prompt: string;
    readonly status: string;
    readonly outcome: string | null;
    readonly outcome_detail_json: string | null;
    readonly failure_detail: string | null;
    readonly kind: string;
    readonly reply_excerpt: string | null;
    readonly target_bot_name: string;
    readonly delegating_bot_id: string;
    readonly continues_task_id: string | null;
  }

  // The reviewer reads the work, never the writing session: its prompt carries the assignment
  // and the writer's own completion claims, and the verdict it owes is a fresh completion receipt
  // rather than a conversation about one.
  const renderReviewPrompt = (task: BotTask, receipt: CompletionReceipt | null): string => {
    const excerpt =
      task.prompt.length <= REPORT_PROMPT_EXCERPT_LIMIT
        ? task.prompt
        : `${task.prompt.slice(0, REPORT_PROMPT_EXCERPT_LIMIT)}
[truncated]`;
    const lines: Array<string> = [
      "Review finished work you did not write. You have no memory of doing it; judge it as an outsider.",
      "",
      "What was assigned:",
      excerpt,
      "",
    ];
    if (receipt !== null) {
      lines.push(`The writer claims: ${receipt.summary}`);
      if (receipt.verification !== null) {
        lines.push(`Claimed verification: ${receipt.verification}`);
      }
      if (receipt.remainingRisks !== null) {
        lines.push(`Stated remaining risks: ${receipt.remainingRisks}`);
      }
    } else {
      lines.push(
        "The writer ended without a completion receipt, so nothing about the work is verified.",
      );
    }
    lines.push(
      "",
      "Verify the claims against reality rather than taking the summary at its word:",
      "- If the assignment asks for code or file changes, read the changed code, run the checks the task implies, and look for what the report does not mention.",
      "- For code changes, try an independent counterexample. For visible UI changes, check the affected flow in an allowed test client if available. Distinguish observed behavior from claims. For each defect, give the triggering input, expected and observed results, and a check the next revision must pass. Do not edit the writer's files.",
      "- If the assignment is a response-only, read-only, lookup, or analysis task (or forbids file edits or running commands), judge whether the requested output and constraints were satisfied and no unintended repository changes were introduced; do not reject it just because no commands were run.",
      "",
      "Write your summary and verification in the language of the assignment above, in short plain sentences.",
      "",
      "End with a completion receipt of your own:",
      "- outcome verified means the work truly finishes the assignment under the criteria above; your verification names what you checked yourself.",
      "- outcome failed means something is wrong or missing; your summary lists exactly what must change, concrete enough to act on without asking you.",
    );
    return lines.join("\n");
  };

  const renderReportPrompt = (
    row: OwedReportRow,
    receipt: CompletionReceipt | null,
    failure: OrchestrationV2ProviderFailure | null,
  ): string => {
    const excerpt =
      row.prompt.length <= REPORT_PROMPT_EXCERPT_LIMIT
        ? row.prompt
        : `${row.prompt.slice(0, REPORT_PROMPT_EXCERPT_LIMIT)}\n[truncated]`;
    // Plain prose, not markdown: the owner reads this verbatim in the master's conversation
    // bubble, where decoration renders as noise — and the model parses labels either way.
    const lines: Array<string> = [
      row.outcome === "needs_input"
        ? `Report: ${row.target_bot_name} has a question about the work you delegated.`
        : `Report: ${row.target_bot_name} is back on the work you delegated.`,
      `Task #${row.ordinal} ended ${row.status}${row.outcome === null ? "" : `, outcome: ${row.outcome}`}.`,
      "",
      "What you assigned:",
      excerpt,
      "",
    ];
    if (receipt !== null) {
      lines.push(`Summary: ${receipt.summary}`);
      if (receipt.verification !== null) {
        lines.push(`Verification: ${receipt.verification}`);
      }
      if (receipt.remainingRisks !== null) {
        lines.push(`Remaining risks: ${receipt.remainingRisks}`);
      }
    } else if (failure !== null) {
      lines.push(`Failure (${failure.code}): ${failure.message}`);
    } else if (row.kind === "chat" && row.status === "done" && row.reply_excerpt !== null) {
      lines.push(`Answer: ${row.reply_excerpt}`);
    } else if (row.status === "cancelled") {
      lines.push("Result: the task was cancelled before it finished.");
    } else {
      lines.push("Result: the task ended without a completion receipt, so its work is unverified.");
    }
    lines.push("");
    lines.push(
      "Use this result where it is needed: continue the work it belongs to, tell the owner, or delegate the next step. Do not answer with a bare acknowledgment.",
    );
    return lines.join("\n");
  };

  interface OwedReviewRow {
    readonly task_id: string;
    readonly bot_id: string;
    readonly project_id: string;
    readonly review_round: number;
    readonly review_task_id: string;
    readonly review_outcome: string | null;
  }

  // Reviews decide their task exactly once: the scan keys on the parked 'reviewing' state, so a
  // verdict already applied simply stops matching — no marker column to keep in sync.
  const reconcileReviews = Effect.fn("BotDispatcher.reconcileReviews")(function* () {
    const owed = yield* sql<OwedReviewRow>`
      SELECT
        t.task_id,
        t.bot_id,
        b.project_id,
        t.review_round,
        r.task_id AS review_task_id,
        r.outcome AS review_outcome
      FROM bot_tasks t
      JOIN bots b ON b.bot_id = t.bot_id
      JOIN bot_tasks r ON r.review_for_task_id = t.task_id
        AND r.review_round = t.review_round
      WHERE t.status = 'reviewing'
        AND r.status IN ('done', 'failed', 'cancelled')
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => botError("Could not scan for owed bot verdicts.", { cause })),
    );
    if (owed.length === 0) return;
    const now = yield* isoNow;
    const woken = new Set<BotId>();
    const invalidatedProjects = new Set<ProjectId>();
    for (const row of owed) {
      const botId = BotId.make(row.bot_id);
      const taskId = BotTaskId.make(row.task_id);
      const reviewProjectId = ProjectId.make(row.project_id);
      if (row.review_outcome === "verified") {
        yield* sql`
          UPDATE bot_tasks
          SET status = 'done',
              completed_at = ${now}
          WHERE task_id = ${taskId}
            AND status = 'reviewing'
        `.pipe(
          Effect.mapError((cause) =>
            botError("Could not close a reviewed bot task.", { taskId, cause }),
          ),
        );
        continue;
      }
      invalidatedProjects.add(reviewProjectId);
      const nextRound = row.review_round + 1;
      if (nextRound >= MAX_REVIEW_ROUNDS) {
        // The rounds are spent: closing unverified is honest about a verdict the work never
        // earned, and the owner reads the open disagreement instead of funding a third loop.
        yield* sql`
          UPDATE bot_tasks
          SET status = 'done',
              outcome = 'completed_unverified',
              completed_at = ${now}
          WHERE task_id = ${taskId}
            AND status = 'reviewing'
        `.pipe(
          Effect.mapError((cause) =>
            botError("Could not close a review-exhausted bot task.", { taskId, cause }),
          ),
        );
        continue;
      }
      yield* sql`
        UPDATE bot_tasks
        SET status = 'queued',
            review_round = ${nextRound},
            outcome = NULL,
            outcome_detail_json = NULL,
            reply_excerpt = NULL,
            started_at = NULL,
            completed_at = NULL
        WHERE task_id = ${taskId}
          AND status = 'reviewing'
      `.pipe(
        Effect.mapError((cause) =>
          botError("Could not send a bot task back for revision.", { taskId, cause }),
        ),
      );
      woken.add(botId);
    }
    for (const reviewProjectId of invalidatedProjects) {
      yield* guardrails.invalidateProject(reviewProjectId);
    }
    yield* changeEvents.notify;
    for (const reviewBotId of woken) {
      yield* wake(reviewBotId).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("bot revision wake failed", { botId: reviewBotId, cause }),
        ),
        FiberSet.run(watcherFibers),
      );
    }
  });

  // An assignment (`a`) ends with its last turn, not its first: a bot that hands parts of it
  // further down goes on when each part reports back. So only the turn (`t`) that nothing follows
  // and that waits for no other bot answers whoever assigned it. A question never waits, except
  // whether to add a bot: the owner reads that one as a request, and the answer goes on from there.
  const reconcileReports = Effect.fn("BotDispatcher.reconcileReports")(function* () {
    // An archived bot finishes the turn it is in and starts no other, so nobody waits for those.
    const comesBack = (bot: "tb" | "hb") =>
      sql.literal(
        `(${bot}.archived_at IS NULL OR y.status NOT IN ('queued', 'awaiting_approval', 'reviewing'))`,
      );
    const owed = yield* sql<OwedReportRow>`
      SELECT
        t.task_id,
        a.ordinal,
        a.prompt,
        t.status,
        t.outcome,
        t.outcome_detail_json,
        t.failure_detail,
        t.kind,
        t.reply_excerpt,
        tb.name AS target_bot_name,
        p.bot_id AS delegating_bot_id,
        COALESCE(
          p.continues_task_id,
          CASE WHEN p.delegated_by_task_id IS NOT NULL THEN p.task_id END
        ) AS continues_task_id
      FROM bot_tasks t
      JOIN bots tb ON tb.bot_id = t.bot_id
      JOIN bot_tasks a ON a.task_id = COALESCE(t.continues_task_id, t.task_id)
      JOIN bot_tasks p ON p.task_id = a.delegated_by_task_id
      WHERE t.status IN ('done', 'failed', 'cancelled')
        AND NOT EXISTS (
          SELECT 1
          FROM bot_tasks r
          WHERE r.report_for_task_id = t.task_id
        )
        AND (
          (
            t.outcome = 'needs_input'
            AND NOT EXISTS (
              SELECT 1
              FROM bot_suggestions s
              WHERE json_extract(s.hire_json, '$.forTaskId') = t.task_id
            )
          )
          OR (
            NOT EXISTS (
              SELECT 1
              FROM bot_tasks y
              WHERE y.continues_task_id = a.task_id
                AND y.ordinal > t.ordinal
                AND ${comesBack("tb")}
            )
            AND NOT EXISTS (
              SELECT 1
              FROM bot_suggestions s
              JOIN bots sb ON sb.bot_id = s.bot_id AND sb.archived_at IS NULL
              JOIN bot_tasks y ON y.task_id = json_extract(s.hire_json, '$.forTaskId')
              WHERE s.status = 'pending'
                AND (y.task_id = a.task_id OR y.continues_task_id = a.task_id)
            )
            AND NOT EXISTS (
              SELECT 1
              FROM bot_tasks g
              JOIN bot_tasks h ON h.delegated_by_task_id = g.task_id
              JOIN bots hb ON hb.bot_id = h.bot_id
              JOIN bot_tasks l ON l.task_id = (
                SELECT y.task_id
                FROM bot_tasks y
                WHERE (y.task_id = h.task_id OR y.continues_task_id = h.task_id)
                  AND ${comesBack("hb")}
                ORDER BY y.ordinal DESC
                LIMIT 1
              )
              WHERE (g.task_id = a.task_id OR g.continues_task_id = a.task_id)
                AND NOT EXISTS (
                  SELECT 1
                  FROM bot_tasks r
                  WHERE r.report_for_task_id = l.task_id
                )
            )
          )
        )
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => botError("Could not scan for owed bot reports.", { cause })),
    );
    if (owed.length === 0) return;
    const now = yield* isoNow;
    const woken = new Set<BotId>();
    for (const row of owed) {
      const delegatingBotId = BotId.make(row.delegating_bot_id);
      const receipt =
        row.outcome_detail_json === null
          ? null
          : yield* decodeCompletionReceiptJson(row.outcome_detail_json).pipe(
              Effect.orElseSucceed(() => null),
            );
      const failure =
        row.failure_detail === null
          ? null
          : yield* decodeProviderFailureJson(row.failure_detail).pipe(
              Effect.orElseSucceed(() => null),
            );
      const reportId = BotTaskId.make(`bot-task:${yield* random.uuidV4().pipe(Effect.orDie)}`);
      // OR IGNORE is the race answer: a scan that loses to the bot_one_report index simply has
      // nothing to insert, because the winner already owes the same report word for word.
      const inserted = yield* sql`
        INSERT OR IGNORE INTO bot_tasks (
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
          continues_task_id,
          model_selection_json,
          created_at,
          completed_at
        )
        SELECT
          ${reportId},
          ${delegatingBotId},
          COALESCE(MAX(ordinal), 0) + 1,
          ${renderReportPrompt(row, receipt, failure)},
          'queued',
          NULL,
          NULL,
          NULL,
          NULL,
          'task',
          NULL,
          NULL,
          NULL,
          NULL,
          ${row.task_id},
          ${row.continues_task_id},
          NULL,
          ${now},
          NULL
        FROM bot_tasks
        WHERE bot_id = ${delegatingBotId}
        RETURNING task_id
      `.pipe(
        Effect.mapError((cause) =>
          botError("Could not write bot delegation report.", { botId: delegatingBotId, cause }),
        ),
      );
      if (inserted.length > 0) woken.add(delegatingBotId);
    }
    if (woken.size === 0) return;
    yield* changeEvents.notify;
    // Forked, never inline: reconciling inside one bot's wake can owe a report to that same bot,
    // and a nested wake would wait on the queue gate the caller already holds.
    for (const reportBotId of woken) {
      yield* wake(reportBotId).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("bot report wake failed", { botId: reportBotId, cause }),
        ),
        FiberSet.run(watcherFibers),
      );
    }
  });

  const processBot = Effect.fn("BotDispatcher.processBot")(function* (botId: BotId) {
    yield* reconcileReports().pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("bot report reconciliation failed", { cause }),
      ),
    );
    yield* reconcileReviews().pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("bot review reconciliation failed", { cause }),
      ),
    );
    const bot = yield* loadBot(botId);
    while (true) {
      const active = yield* findOccupyingTask(botId);
      const task =
        active ?? (bot.archivedAt === null ? yield* claimNextQueuedTask(bot) : undefined);
      if (task === undefined) return;
      // Awaiting approval intentionally occupies the serial slot: the owner asked for a gate, so
      // later work must not slip around it while they are away. There is no timeout to invent one.
      if (task.status === "awaiting_approval") return;
      if (yield* Ref.get(watchedTasks).pipe(Effect.map((current) => current.has(task.id)))) {
        return;
      }
      const dispatched = yield* Effect.exit(dispatchTask(bot, task));
      if (Exit.isFailure(dispatched) && Cause.hasInterruptsOnly(dispatched.cause)) {
        return yield* Effect.failCause(dispatched.cause);
      }
      if (Exit.isFailure(dispatched)) {
        yield* Effect.logWarning("bot task dispatch failed", {
          botId,
          taskId: task.id,
          cause: dispatched.cause,
        });
        yield* completeTask(
          task.id,
          "failed",
          {
            outcome: "failed",
            outcomeDetail: null,
            replyExcerpt: null,
            failureDetail: unmetRule(dispatched.cause),
          },
          bot.projectId,
        );
        if (active !== undefined) continue;
        continue;
      }
      const shell = yield* threadManagement
        .getThreadShell(dispatched.value.threadId)
        .pipe(Effect.orElseSucceed(() => null));
      yield* Effect.uninterruptible(
        startWatcher(
          bot,
          task,
          dispatched.value.threadId,
          dispatched.value.runId,
          shell?.projectId ?? bot.projectId,
        ),
      );
      return;
    }
  });

  // One logical queue processor per bot. The map entry is removed only after every queued or
  // running wake for that bot has finished, which keeps the map bounded without weakening ordering.
  const botGates = new Map<BotId, { readonly semaphore: Semaphore.Semaphore; pending: number }>();
  const inBotOrder = <A, E, R>(botId: BotId, effect: Effect.Effect<A, E, R>) =>
    Effect.suspend(() => {
      let entry = botGates.get(botId);
      if (entry === undefined) {
        entry = { semaphore: Semaphore.makeUnsafe(1), pending: 0 };
        botGates.set(botId, entry);
      }
      entry.pending += 1;
      const current = entry;
      return current.semaphore
        .withPermits(1)(effect)
        .pipe(
          Effect.ensuring(
            Effect.sync(() => {
              current.pending -= 1;
              if (current.pending === 0 && botGates.get(botId) === current) botGates.delete(botId);
            }),
          ),
        );
    });

  const wake: BotDispatcher["Service"]["wake"] = Effect.fn("BotDispatcher.wake")(function* (
    botId: BotId,
  ) {
    return yield* inBotOrder(botId, processBot(botId));
  });

  const deleteThreads: BotDispatcher["Service"]["deleteThreads"] = Effect.fn(
    "BotDispatcher.deleteThreads",
  )(
    function* (botId) {
      const rows = yield* sql<{ readonly thread_id: string }>`
        SELECT thread_id
        FROM orchestration_v2_projection_threads
        WHERE json_extract(payload_json, '$.botId') = ${botId}
          AND deleted_at IS NULL
      `.pipe(
        NodeSqliteClient.readOnly,
        Effect.mapError((cause) => botError("Could not load the bot's threads.", { botId, cause })),
      );
      yield* Effect.forEach(
        rows,
        ({ thread_id: threadId }) =>
          random.uuidV4().pipe(
            Effect.flatMap((id) =>
              threadManagement.dispatch({
                type: "thread.delete",
                commandId: CommandId.make(`bot-delete:${id}`),
                threadId: ThreadId.make(threadId),
              }),
            ),
            Effect.catchCause((cause) =>
              Effect.logWarning("bot thread could not be deleted", { botId, threadId, cause }),
            ),
          ),
        { concurrency: 4, discard: true },
      );
    },
    // A turn that is just being launched has its thread once its place in the order is over.
    (effect, botId) => inBotOrder(botId, effect),
  );

  // Finished work once kept its receipt and dropped the answer around it. The run that did the
  // work still has those words, so a row without an answer takes them from there.
  const restoreAnswers = Effect.fn("BotDispatcher.restoreAnswers")(function* () {
    const restored = yield* sql<{ readonly task_id: string }>`
      UPDATE bot_tasks
      SET reply_excerpt = said.text
      FROM (
        SELECT
          task.task_id,
          json_extract(item.payload_json, '$.text') AS text,
          row_number() OVER (PARTITION BY task.task_id ORDER BY item.ordinal DESC) AS place
        FROM bot_tasks task
        JOIN orchestration_v2_projection_messages asked
          ON asked.message_id = 'bot-task-message:' || task.task_id
            || iif(task.plan_text IS NULL, '', ':execute')
            || iif(task.review_round = 0, '', ':r' || task.review_round)
        JOIN orchestration_v2_projection_runs run
          ON run.run_id = asked.run_id AND run.status = 'completed'
        JOIN orchestration_v2_projection_turn_items item
          ON item.run_id = run.run_id AND item.type = 'assistant_message'
        WHERE task.kind = 'task'
          AND task.status = 'done'
          AND task.reply_excerpt IS NULL
          AND trim(json_extract(item.payload_json, '$.text')) <> ''
          -- A turn that handed parts on only says who does what: the answer came in a later one.
          AND NOT EXISTS (
            SELECT 1
            FROM orchestration_v2_projection_subagents helper
            WHERE helper.run_id = run.run_id AND helper.origin = 'app_owned'
          )
      ) said
      WHERE said.place = 1
        AND said.task_id = bot_tasks.task_id
      RETURNING bot_tasks.task_id
    `;
    if (restored.length > 0) yield* changeEvents.notifyHistory;
  });

  // Restart recovery is just another wake: deterministic command and message ids replay already
  // accepted work, while an unaccepted dispatch sends it now.
  const recover = Effect.gen(function* () {
    yield* restoreAnswers().pipe(
      Effect.catchCause((cause) => Effect.logWarning("bot answer restore failed", { cause })),
    );
    yield* reconcileReports().pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("bot report reconciliation failed", { cause }),
      ),
    );
    const rows = yield* sql<{ readonly bot_id: string }>`
      SELECT DISTINCT bot_id
      FROM bot_tasks
      WHERE status IN ('planning', 'active', 'queued', 'reviewing')
    `.pipe(NodeSqliteClient.readOnly);
    yield* Effect.forEach(
      rows,
      (row) =>
        wake(BotId.make(row.bot_id)).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("bot queue recovery failed", { botId: row.bot_id, cause }),
          ),
        ),
      { concurrency: 4 },
    );
  }).pipe(
    Effect.catchCause((cause) => Effect.logWarning("bot queue recovery scan failed", { cause })),
  );
  yield* recover.pipe(FiberSet.run(watcherFibers), Effect.asVoid);

  return BotDispatcher.of({
    wake,
    deleteThreads,
    drain: FiberSet.awaitEmpty(watcherFibers),
  });
});

export const layer = Layer.effect(BotDispatcher, make);
