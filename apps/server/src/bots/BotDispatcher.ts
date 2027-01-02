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
  ModelSelection,
  ProjectId,
  OrchestrationV2ProviderFailure,
  type OrchestrationV2Run,
  RunId,
  ThreadId,
  clampManagedRuntimeMode,
  isOrchestrationV2WorkActive,
} from "@stego-dev/contracts";
import {
  SUBAGENT_RESULT_TURN_ITEM_TYPES,
  subagentResultForRun,
} from "@stego-dev/provider-core/server/subagentProjection";
import { resolveBotModelSelection } from "./botModelSelection.ts";
import { botProse } from "./botProse.ts";
import { botLeads, botReaches } from "./botReach.ts";
import { jobOf, openJobs, type TurnLinks } from "@stego-dev/shared/botWork";
import * as HostProcess from "@stego-dev/shared/HostProcess";
import { makeProviderFailure } from "@stego-dev/provider-core/server/failure";
import { modelSelectionsEqual } from "@stego-dev/shared/model";
import {
  latestRootProviderFailure,
  usageLimitBlockedRun,
} from "@stego-dev/shared/orchestrationV2ThreadError";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as NodeSqliteClient from "@stego-dev/shared/nodeSqliteClient";
import { isNativeBotCommand, opensWithCommand } from "@stego-dev/shared/stegoCommands";
import { stopWord } from "@stego-dev/shared/stopWord";
import { replyWithSentMessages, sentMessageFromToolItem } from "@stego-dev/shared/toolOutput";
import * as CompletionReceipts from "../harness/CompletionReceipts.ts";
import * as PlanArtifacts from "../harness/PlanArtifacts.ts";
import * as PooldClient from "../pool/PooldClient.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AppliedWorkRules from "../workRules/AppliedWorkRules.ts";
import { quoteSlashCommands } from "../orchestration-v2/ContextHandoffDelivery.ts";
import { UNKNOWN_RESET_RETRY_MS } from "../orchestration-v2/ProjectionStore.ts";
import { CONTINUE_PROMPT } from "../orchestration-v2/RestartContinuation.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as UsageLimitRecoveryWorker from "../orchestration-v2/UsageLimitRecoveryWorker.ts";
import { userFacingDispatchErrorMessage } from "../orchestration-v2/UserFacingErrors.ts";
import {
  additionInTurn,
  joinedNews,
  OWNER_FIRST,
  renderBotPreamble,
  type BotPreambleGuardrailNote,
  type BotPreambleReviewFeedback,
  type BotPreambleTeammate,
  type BotTaskProvenance,
} from "./botPreamble.ts";
import {
  BotGuardrailService,
  isPassingFailure,
  makeBotGuardrailService,
} from "./BotGuardrailService.ts";
import { routineOfTask } from "./botRoutineRow.ts";
import * as BotKnowledge from "./BotKnowledge.ts";
import * as BotTaskInputs from "./BotTaskInputs.ts";
import * as LiveSwarmStore from "../swarm/LiveSwarmStore.ts";
import { masterSwarmNote } from "../swarm/liveSwarmWords.ts";
import * as BotChangeEvents from "./BotChangeEvents.ts";
import { OWNER_TASK_CONDITION } from "./ownerTask.ts";

// What waits in the thread's queue can need someone to move it on, such as a helper's result behind
// a turn that stopped at a usage limit. Each slice ends with a look at that.
const WATCH_SLICE_MS = 60_000;
// A start in trouble is tried again this long, each time after as long again. Then whoever waits for
// the work hears why. One that only waits for an account with room has no such end.
const START_TROUBLE_MS = 3 * 60_000;
const MIN_START_PAUSE_MS = 5_000;
// A turn cut off from outside, such as by a lost connection, is tried again in the same way. A bot
// that waits for the work hears of it after this long, because it may know another way. Where only
// the owner waits, it goes on for a day.
const AWAITED_TROUBLE_MS = 60 * 60_000;
const OWN_TROUBLE_MS = 24 * 60 * 60_000;
/** A turn that still got something done after this long had got past the trouble before it. */
const NEW_TROUBLE_MS = 15 * 60_000;
/** How soon the wait for the next try notices Stop or a new message. */
const TROUBLE_LOOK_MS = 5_000;
// A reviewer and its writer disagree at most this many times before the task closes as it is:
// beyond that the loop burns tokens on taste, and the owner reads the open question instead.
const MAX_REVIEW_ROUNDS = 2;
/** How much of it goes into one turn. The rest has the next one. */
const MAX_JOINED_NEWS_LENGTH = 60_000;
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

const isPoolExhausted = Schema.is(PooldClient.PoolExhausted);

/** What stops a task until somebody changes something: another try gets the same answer. */
const STANDING_REFUSALS: ReadonlySet<unknown> = new Set([
  "BotError",
  "WorkRulesError",
  // With no account that rests, none of the pool is switched on.
  "PoolExhausted",
  "ThreadManagementProviderInstanceDisabledError",
  "OrchestratorRuntimeModeAboveCeilingError",
  "OrchestratorCommandPreviouslyRejectedError",
]);

/** Why a task could not start. */
function whyNotStarted(cause: Cause.Cause<unknown>): {
  readonly failure: OrchestrationV2ProviderFailure;
  /** Whether it may start later without anybody doing something. */
  readonly passes: boolean;
  /** When an account has room again, where that is all it waits for. */
  readonly roomAtMs?: number;
} {
  const error = Cause.squash(cause);
  let root = error;
  for (let depth = 0; depth < 16 && Predicate.isObject(root); depth++) {
    if (!Predicate.isObject(root.cause)) break;
    root = root.cause;
  }
  if (isPoolExhausted(root) && root.nextAvailableAtMs !== null) {
    const roomAtMs = root.nextAvailableAtMs;
    return {
      passes: true,
      roomAtMs,
      failure: makeProviderFailure({
        class: "usage_limit",
        code: "pool_exhausted",
        message: "Every account this bot can use is out of usage.",
        retryable: true,
        resetAt: DateTime.formatIso(DateTime.makeUnsafe(roomAtMs)),
      }),
    };
  }
  const { _tag: tag, detail } = Predicate.isObject(root) ? root : {};
  const stays = STANDING_REFUSALS.has(tag);
  return {
    passes: !stays,
    failure: makeProviderFailure({
      class: stays ? "validation_error" : "unknown",
      code: tag === "WorkRulesError" ? "work_rule_model_missing" : "task_not_started",
      message: isPoolExhausted(root)
        ? "No account in this bot's pool is switched on."
        : typeof detail === "string"
          ? detail
          : userFacingDispatchErrorMessage(error),
      retryable: !stays,
    }),
  };
}

/** News about a job its bot has: what it handed on comes back, or whoever gave it adds to it. */
const isNews = (task: BotTask) =>
  task.reportForTaskId !== undefined ||
  (task.delegatedByTaskId !== undefined && task.continuesTaskId !== undefined);

/** When work goes on that its bot had set aside, from then until it ends or is set aside again. */
const continuesAt = (task: BotTask) => task.outcomeDetail?.continueAt ?? null;

/**
 * Tells the turns of one task apart: planned, carried out after approval, revised after a review,
 * gone on with at a time its bot had set. Reusing an earlier id would replay that turn instead.
 */
const turnSuffix = (task: BotTask): string =>
  (task.status === "planning" ? ":plan" : task.plan !== null ? ":execute" : "") +
  (task.reviewRound > 0 ? `:r${task.reviewRound}` : "") +
  (continuesAt(task) === null ? "" : `:at:${continuesAt(task)}`);

/** An addition that a running turn takes in. One with a turn of its own is a message like others. */
const joinedMessageId = (taskId: BotTaskId) => BotTaskInputs.botTaskMessageId(taskId, ":joined");

/** How a piece of work begins, to name it by. */
const shortly = (prompt: string): string =>
  prompt.length <= 120 ? prompt : `${prompt.slice(0, 120)}…`;

const NO_BARE_ACKNOWLEDGMENT = "Do not answer with a bare acknowledgment.";

/** A report without what it asks at its end, for where it stands among others. */
const withoutClosing = (report: string): string =>
  report.endsWith(NO_BARE_ACKNOWLEDGMENT) ? report.slice(0, report.lastIndexOf("\n\n")) : report;

/** All that the owner sees in the thread of a turn that only goes on. */
const GO_ON = "Continue where you left off.";

/** What the owner picked for this kind of work. Reviews have a setting of their own. */
const pickedModel = (bot: Bot, kind: BotTask["kind"]) =>
  (kind === "review" ? bot.reviewModelSelection : null) ?? bot.modelSelection;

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
  readonly interim: number;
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
  const scheduler = yield* Scheduler.Scheduler;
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
  /** Each bot's next task that could not start or was set aside, and when it is tried again. */
  const delayedStarts = new Map<
    BotId,
    {
      readonly taskId: BotTaskId;
      /** Since when something is wrong. Waiting for an account with room is not that. */
      readonly troubleSinceMs: number | undefined;
      readonly retryAtMs: number;
    }
  >();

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
        ...(row.interim === 0 ? {} : { interim: true }),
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
        interim,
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
    const rows = yield* sql<BotTaskRow & { readonly was_tried: number }>`
      UPDATE bot_tasks
      SET status = CASE
        WHEN kind = 'chat' THEN 'active'
        WHEN kind = 'review' THEN 'active'
        WHEN review_round > 0 THEN 'active'
        WHEN report_for_task_id IS NOT NULL THEN 'active'
        WHEN delegated_by_task_id IS NOT NULL AND continues_task_id IS NOT NULL THEN 'active'
        WHEN plan_text IS NOT NULL THEN 'active'
        -- Its bot had begun and set the rest aside.
        WHEN outcome_detail_json IS NOT NULL THEN 'active'
        ELSE ${bot.planGate ? "planning" : "active"}
      END,
      -- One that could not start goes with the model its owner may have picked since. A report comes
      -- without one, and only beside the model it got does another pick show.
      model_selection_json = CASE
        WHEN failure_detail IS NULL AND model_selection_json IS NOT NULL THEN model_selection_json
        WHEN kind = 'review' THEN ${encodeNullOrModelSelectionJson(pickedModel(bot, "review"))}
        ELSE ${encodeNullOrModelSelectionJson(pickedModel(bot, "task"))}
      END,
      started_at = ${now}
      WHERE task_id = (
        SELECT task_id
        FROM bot_tasks
        WHERE bot_id = ${bot.id}
          AND status = 'queued'
          AND stop_json IS NULL
          -- What waits for its time lets later work go first.
          AND COALESCE(json_extract(outcome_detail_json, '$.continueAt'), '') <= ${now}
        -- What the owner says goes before reports and assignments: a person waits for the answer.
        ORDER BY kind = 'chat' AND delegated_by_task_id IS NULL DESC, ordinal ASC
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
        failure_detail IS NOT NULL OR outcome_detail_json IS NOT NULL AS was_tried,
        kind,
        reply_excerpt,
        attachments_json,
        reply_to_task_id,
        delegated_by_task_id,
        report_for_task_id,
        interim,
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
    const task = yield* decodeTaskRow(row);
    // What a first try was told stays as it is, so nothing joins a later one.
    if (row.was_tried === 0) yield* joinNews(bot, task);
    yield* changeEvents.notify;
    return task;
  });

  /**
   * Takes along what else waits about the same job. Read one after the other, most of it is settled
   * by the time its turn comes, and whoever else waits for the bot stands behind all of it. The
   * leader also takes along what was stopped of other requests: that asks nothing more of it.
   */
  // As in OpenClaw (MIT), where results that came in while their parent was busy share one wake.
  const joinNews = Effect.fn("BotDispatcher.joinNews")(
    function* (bot: Bot, task: BotTask) {
      if (!isNews(task)) return;
      const turns = yield* sql<
        TurnLinks & {
          readonly length: number;
          readonly isNews: number;
          readonly isOnStopped: number;
          readonly ordinal: number;
        }
      >`
        SELECT
          task_id AS id,
          bot_id AS "botId",
          ordinal,
          continues_task_id AS "continuesTaskId",
          delegated_by_task_id AS "delegatedByTaskId",
          report_for_task_id AS "reportForTaskId",
          review_for_task_id AS "reviewForTaskId",
          length(prompt) AS length,
          bot_id = ${task.botId}
            AND status = 'queued'
            AND stop_json IS NULL
            AND failure_detail IS NULL
            AND outcome_detail_json IS NULL
            AND (
              report_for_task_id IS NOT NULL
              OR (delegated_by_task_id IS NOT NULL AND continues_task_id IS NOT NULL)
            ) AS "isNews",
          EXISTS (
            SELECT 1
            FROM bot_tasks part
            WHERE part.task_id = bot_tasks.report_for_task_id
              AND (part.status = 'cancelled' OR part.stop_json IS NOT NULL)
          ) AS "isOnStopped"
        FROM bot_tasks
        ORDER BY ordinal ASC
      `.pipe(NodeSqliteClient.readOnly);
      const waiting = turns.filter((turn) => turn.isNews === 1);
      if (waiting.length === 0) return;
      const job = jobOf(turns, turns.find(({ id }) => id === task.id) ?? task);
      let room = MAX_JOINED_NEWS_LENGTH - task.prompt.length;
      const joined = waiting
        .filter(
          (turn) =>
            jobOf(turns, turn).id === job.id || (bot.role === "chief" && turn.isOnStopped === 1),
        )
        .filter(({ length }) => (room -= length) >= 0);
      const now = yield* isoNow;
      yield* sql`
        UPDATE bot_tasks
        SET status = 'done',
            joined_task_id = ${task.id},
            started_at = ${now},
            completed_at = ${now}
        WHERE ${sql.in(
          "task_id",
          joined.map(({ id }) => id),
        )}
          AND status = 'queued'
          AND stop_json IS NULL
      `;
    },
    (effect, _bot, task) =>
      effect.pipe(
        Effect.mapError((cause) =>
          botError("Could not put a bot's news together.", {
            botId: task.botId,
            taskId: task.id,
            cause,
          }),
        ),
      ),
  );

  /** What the turn of a task reads along with it, oldest first. */
  const joinedWith = Effect.fn("BotDispatcher.joinedWith")(function* (task: BotTask) {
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
        interim,
        review_round,
        review_for_task_id,
        continues_task_id,
        model_selection_json,
        created_at,
        started_at,
        completed_at
      FROM bot_tasks
      WHERE joined_task_id = ${task.id}
      ORDER BY ordinal ASC
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) =>
        botError("Could not read what a bot's turn goes with.", {
          botId: task.botId,
          taskId: task.id,
          cause,
        }),
      ),
    );
    return yield* Effect.forEach(rows, decodeTaskRow, { concurrency: 1 });
  });

  /**
   * A task that could not start goes back in line with what it waits for, or ends with that. One
   * with a thread had begun before.
   */
  const endStart = Effect.fn("BotDispatcher.endStart")(function* (
    task: BotTask,
    failure: OrchestrationV2ProviderFailure,
    waits: boolean,
  ) {
    const now = yield* isoNow;
    yield* sql`
      UPDATE bot_tasks
      SET status = ${waits ? "queued" : "failed"},
          outcome = ${waits ? null : "failed"},
          thread_id = ${task.threadId},
          outcome_detail_json = ${waits ? sql`outcome_detail_json` : null},
          failure_detail = ${encodeProviderFailureJson(failure)},
          started_at = ${task.threadId === null ? null : task.startedAt},
          completed_at = ${waits ? null : now}
      WHERE task_id = ${task.id}
        AND status IN ('planning', 'active')
    `.pipe(
      Effect.mapError((cause) =>
        botError("Could not record why a bot task did not start.", { taskId: task.id, cause }),
      ),
    );
    yield* changeEvents.notify;
  });

  /**
   * Ends what was stopped for good (`BotService.stopWork`). Every wake does so before it starts
   * anything, so a stop holds even when a restart or a start that failed comes in between.
   */
  const endStopped = Effect.fn("BotDispatcher.endStopped")(function* (botId: BotId) {
    const marked = yield* sql<{
      readonly task_id: string;
      readonly status: string;
      readonly thread_id: string | null;
      readonly run_id: string | null;
      readonly by_name: string | null;
      readonly reason: string | null;
    }>`
      SELECT
        t.task_id,
        t.status,
        t.thread_id,
        (
          SELECT run_id
          FROM orchestration_v2_projection_runs
          WHERE thread_id = t.thread_id
          ORDER BY ordinal DESC
          LIMIT 1
        ) AS run_id,
        sb.name AS by_name,
        json_extract(t.stop_json, '$.reason') AS reason
      FROM bot_tasks t
      LEFT JOIN bot_tasks s ON s.task_id = json_extract(t.stop_json, '$.byTaskId')
      LEFT JOIN bots sb ON sb.bot_id = s.bot_id
      WHERE t.bot_id = ${botId}
        AND t.stop_json IS NOT NULL
        AND t.status IN ('queued', 'planning', 'awaiting_approval', 'active')
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => botError("Could not load stopped bot tasks.", { botId, cause })),
    );
    for (const { task_id, status, thread_id, run_id, by_name, reason } of marked) {
      const taskId = BotTaskId.make(task_id);
      if (thread_id === null || status === "queued" || status === "awaiting_approval") {
        yield* sql`
          UPDATE bot_tasks
          SET status = 'cancelled',
              outcome = 'cancelled',
              failure_detail = NULL,
              completed_at = ${yield* isoNow}
          WHERE task_id = ${taskId}
            AND status = ${status}
        `.pipe(
          Effect.mapError((cause) =>
            botError("Could not end a stopped bot task.", { botId, taskId, cause }),
          ),
        );
        continue;
      }
      // Its watcher ends the task with the turn. The id stops each turn once, also one that began
      // by itself after the first Stop.
      yield* threadManagement
        .dispatch({
          type: "thread.stop",
          commandId: CommandId.make(`bot-stop:${taskId}:${run_id}`),
          threadId: ThreadId.make(thread_id),
          ...(by_name === null
            ? {}
            : { reason: `Stopped by ${by_name}${reason === null ? "" : `: ${reason}`}` }),
        })
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("stopped bot work goes on", { botId, taskId, cause }),
          ),
        );
    }
    if (marked.length > 0) yield* changeEvents.notify;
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

  /** Puts a task back in line until the time its bot set for the rest of it. */
  const setTaskAside = Effect.fn("BotDispatcher.setTaskAside")(function* (
    taskId: BotTaskId,
    receipt: CompletionReceipt,
    replyExcerpt: string | null,
  ) {
    yield* sql`
      UPDATE bot_tasks
      SET status = 'queued',
          outcome_detail_json = ${encodeCompletionReceiptJson(receipt)},
          reply_excerpt = ${replyExcerpt ?? receipt.summary},
          failure_detail = ${encodeProviderFailureJson({
            class: "unknown",
            code: "waits_until",
            message: receipt.summary,
            retryable: true,
            resetAt: receipt.continueAt,
          })}
      WHERE task_id = ${taskId}
        AND status = 'active'
    `.pipe(
      Effect.mapError((cause) => botError("Could not set a bot task aside.", { taskId, cause })),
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
        stop_json,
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
        -- What comes of stopped work was stopped with it, however late it gets here.
        (SELECT stop_json FROM bot_tasks WHERE task_id = ${task.id}),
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
      -- By its last turn: what the owner says starts ahead of work with a lower number.
      ORDER BY COALESCE(started_at, created_at) DESC, ordinal DESC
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
    // An approved plan, a review's verdict and work already begun have settled what the work is.
    if (
      (mode === "execute" && task.plan !== null) ||
      task.reviewRound > 0 ||
      continuesAt(task) !== null
    )
      return undefined;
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

  /**
   * What of its bot a typed "stop" has ended before that reads it, also where others were on it, and
   * what bots below it are on that somebody else gave them.
   */
  const haltedBy = Effect.fn("BotDispatcher.haltedBy")(function* (bot: Bot, task: BotTask) {
    const rows = yield* sql<{ readonly prompt: string; readonly begins: number }>`
      SELECT
        prompt,
        report_for_task_id IS NULL AND continues_task_id IS NULL AS begins
      FROM bot_tasks
      WHERE bot_id = ${task.botId}
        AND json_extract(stop_json, '$.messageTaskId') = ${task.id}
      ORDER BY ordinal ASC
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) =>
        botError("Could not read what the owner stopped.", { botId: task.botId, cause }),
      ),
    );
    const turns = yield* sql<
      TurnLinks &
        Pick<BotTask, "ordinal" | "status" | "prompt"> &
        Pick<Bot, "name" | "role" | "projectId">
    >`
      SELECT
        t.task_id AS id,
        t.bot_id AS "botId",
        t.ordinal,
        -- A turn that is being stopped can still be at it.
        CASE WHEN t.stop_json IS NULL THEN t.status ELSE 'cancelled' END AS status,
        t.prompt,
        t.continues_task_id AS "continuesTaskId",
        t.delegated_by_task_id AS "delegatedByTaskId",
        t.report_for_task_id AS "reportForTaskId",
        t.review_for_task_id AS "reviewForTaskId",
        b.name,
        b.role,
        b.project_id AS "projectId"
      FROM bot_tasks t
      JOIN bots b ON b.bot_id = t.bot_id
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) =>
        botError("Could not read what other bots are on.", { botId: task.botId, cause }),
      ),
    );
    const jobs = rows.filter(({ begins }) => begins === 1);
    return {
      stopped: (jobs.length === 0 ? rows : jobs).map(({ prompt }) => shortly(prompt)),
      elsewhere: openJobs(turns).flatMap(({ task: job }) =>
        job.delegatedByTaskId == null && job.botId !== bot.id && botLeads(bot, job)
          ? [{ botId: job.botId, name: job.name, about: shortly(job.prompt) }]
          : [],
      ),
    };
  });

  const dispatchTask = Effect.fn("BotDispatcher.dispatchTask")(function* (bot: Bot, task: BotTask) {
    const mode = task.status === "planning" ? ("plan" as const) : ("execute" as const);
    // The bot's configured mode governs every dispatch, conversation included, not just the first
    // launch: a reused thread otherwise keeps the mode it was born with. A conversation is held
    // back from changing files by its instructions, as a planning turn is.
    const targetRuntimeMode =
      clampManagedRuntimeMode(settingsService.managedPolicy, bot.runtimeMode) ?? bot.runtimeMode;
    const commandId = CommandId.make(`bot-task:${task.id}${turnSuffix(task)}`);
    const messageId = BotTaskInputs.botTaskMessageId(task.id, turnSuffix(task));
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
    const joined = yield* joinedWith(task);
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
        readonly task_id: string;
        readonly name: string;
        readonly role: Bot["role"];
        readonly prompt: string;
        readonly status: string;
        readonly stop_json: string | null;
        readonly outcome: string | null;
        readonly thread_id: string | null;
        readonly started_at: string | null;
        readonly delegated_by_task_id: string | null;
        readonly continues_task_id: string | null;
      }>`
        SELECT
          t.task_id,
          b.name,
          b.role,
          t.prompt,
          t.status,
          t.stop_json,
          t.outcome,
          t.thread_id,
          t.started_at,
          t.delegated_by_task_id,
          t.continues_task_id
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
    const newsOf = Effect.fn("BotDispatcher.newsOf")(function* (part: BotTask) {
      if (part.reportForTaskId === undefined) {
        const by =
          part.delegatedByTaskId === undefined
            ? undefined
            : yield* lineageBot(part.delegatedByTaskId);
        const about =
          part.continuesTaskId === undefined ? undefined : yield* lineageBot(part.continuesTaskId);
        return by && ({ kind: "added", by, about: shortly(about?.prompt ?? "") } as const);
      }
      const from = yield* lineageBot(part.reportForTaskId);
      if (from === undefined) return undefined;
      if (part.interim) {
        const assigned =
          from.continues_task_id === null
            ? from
            : ((yield* lineageBot(from.continues_task_id)) ?? from);
        return {
          kind: "interim",
          from,
          taskId: assigned.task_id,
          about: shortly(assigned.prompt),
        } as const;
      }
      if (from.status === "cancelled" || from.stop_json !== null) {
        return { kind: "report", from, asks: false, stopped: true } as const;
      }
      return {
        kind: "report",
        from,
        asks: from.outcome === "needs_input",
        ...(from.outcome === "failed"
          ? { failed: { threadId: from.started_at === null ? null : from.thread_id } }
          : {}),
      } as const;
    });
    const news =
      joined.length === 0
        ? []
        : yield* Effect.forEach([task, ...joined], (part) =>
            Effect.map(newsOf(part), (news) =>
              news === undefined ? [] : [{ news, text: withoutClosing(part.prompt) }],
            ),
          ).pipe(Effect.map((parts) => parts.flat()));
    const provenance: BotTaskProvenance =
      news.length > 0
        ? { kind: "news", parts: news.map((part) => part.news) }
        : isNews(task)
          ? yield* Effect.map(newsOf(task), (news) => news ?? ({ kind: "owner" } as const))
          : task.delegatedByTaskId !== undefined
            ? yield* Effect.map(lineageBot(task.delegatedByTaskId), (by) =>
                by === undefined
                  ? ({ kind: "owner" } as const)
                  : ({ kind: "delegated", by } as const),
              )
            : routine === undefined
              ? {
                  kind: "owner",
                  ...(stopWord(task.prompt) === undefined
                    ? {}
                    : { halted: yield* haltedBy(bot, task) }),
                }
              : ({ kind: "routine", ...routine } as const);
    if (news.length > 0) inputTask = { ...task, prompt: joinedNews(news) as BotTask["prompt"] };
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
    const text =
      continuesAt(task) !== null ? GO_ON : news.length > 0 ? inputTask.prompt : task.prompt;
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
              // A new id each time: a known one is answered without setting anything, also when the
              // owner changed the mode while the task waited to start.
              commandId: CommandId.make(
                `bot-task:${task.id}:runtime-mode:${yield* random.uuidV4().pipe(Effect.orDie)}`,
              ),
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
      // Work set aside can outlive its thread. What it has to know is in its instructions.
      if (inheritedThreadId !== undefined && continuesAt(task) === null) {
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

  /** Says on a task under way what it waits for, or that it goes on. */
  const noteTrouble = Effect.fn("BotDispatcher.noteTrouble")(function* (
    task: BotTask,
    failure: OrchestrationV2ProviderFailure | null,
  ) {
    const detail = failure === null ? null : encodeProviderFailureJson(failure);
    const changed = yield* sql`
      UPDATE bot_tasks
      SET failure_detail = ${detail}
      WHERE task_id = ${task.id}
        AND status IN ('planning', 'active')
        AND failure_detail IS NOT ${detail}
      RETURNING task_id
    `.pipe(
      Effect.mapError((cause) =>
        botError("Could not record what a bot task waits for.", { taskId: task.id, cause }),
      ),
    );
    if (changed.length > 0) yield* changeEvents.notify;
  });

  /** The task's bot with the model its owner picked, if that is another one than the task was given. */
  const withOtherModel = Effect.fn("BotDispatcher.withOtherModel")(function* (task: BotTask) {
    const [row] = yield* sql<{ readonly given: string }>`
      SELECT model_selection_json AS given
      FROM bot_tasks
      WHERE task_id = ${task.id}
        AND model_selection_json IS NOT NULL
    `.pipe(NodeSqliteClient.readOnly);
    if (row === undefined) return undefined;
    const given = yield* decodeNullOrModelSelectionJson(row.given);
    const bot = yield* loadBot(task.botId);
    const picked = pickedModel(bot, task.kind);
    return bot.archivedAt !== null ||
      given === picked ||
      (given !== null && picked !== null && modelSelectionsEqual(given, picked))
      ? undefined
      : { ...bot, modelSelection: picked };
  });

  /** What a task's turn was told besides its message. A provider's own command goes without. */
  const rulesFor = (task: BotTask) =>
    botTaskInputs.forMessage(BotTaskInputs.botTaskMessageId(task.id, turnSuffix(task)));

  /** Says what the task waits for, until its owner picks another model, which need not wait. */
  const waitForOtherModel = Effect.fn("BotDispatcher.waitForOtherModel")(
    function* (task: BotTask, failure: OrchestrationV2ProviderFailure | null) {
      const changes = yield* changeEvents.subscribe;
      yield* noteTrouble(task, failure);
      // `tryAgain` repeats no command of a provider, so that one is better off waiting.
      if ((yield* rulesFor(task)) === undefined) return yield* Effect.never;
      yield* Stream.make(undefined).pipe(
        Stream.concat(changes),
        Stream.mapEffect(() => withOtherModel(task)),
        Stream.filter((bot) => bot !== undefined),
        Stream.runHead,
      );
    },
    Effect.scoped,
    Effect.catch(() => Effect.never),
  );

  /** The turn that goes on with one a usage limit ended, waited for while the work can go on. */
  const continuationOf = Effect.fn("BotDispatcher.continuationOf")(
    function* (task: BotTask, threadId: ThreadId, run: OrchestrationV2Run) {
      const { turnItems } = yield* threadManagement.getThreadRecords(threadId, ["turnItems"], {
        turnItemRunId: run.id,
        turnItemTypes: ["error"],
      });
      const next = yield* usageLimitRecovery.continuation({
        threadId,
        runId: run.id,
        taskId: task.id,
        whileWaiting: waitForOtherModel(task, latestRootProviderFailure(run, turnItems)),
      });
      yield* noteTrouble(task, null);
      return next;
    },
    (effect, task) =>
      effect.pipe(
        Effect.mapError((cause) =>
          botError("Could not read how the bot turn goes on.", {
            botId: task.botId,
            taskId: task.id,
            cause,
          }),
        ),
      ),
  );

  /** What a thread that still owes a task its answer is doing. */
  const threadAtWork = (task: BotTask, threadId: ThreadId) =>
    threadManagement
      .getThreadRecords(threadId, ["runs", "subagents", "turnItems"], { turnItemTypes: ["error"] })
      .pipe(
        Effect.map(({ runs, subagents, turnItems }) => ({
          helpersWork: subagents.some((helper) => isOrchestrationV2WorkActive(helper.status)),
          isIdle: !runs.some(ThreadManagementService.isActiveRun),
          /** The turn the thread stopped on at a usage limit. */
          limited: usageLimitBlockedRun(runs, turnItems, null),
        })),
        Effect.mapError((cause) =>
          botError("Could not read what the bot's thread waits for.", {
            botId: task.botId,
            taskId: task.id,
            cause,
          }),
        ),
      );

  /** Sends or drops the message a task waits on. A refusal leaves it to the next look. */
  const endQueueing = Effect.fn("BotDispatcher.endQueueing")(
    function* (
      type: "queued-run.start" | "queued-run.cancel",
      threadId: ThreadId,
      run: OrchestrationV2Run,
    ) {
      yield* threadManagement.dispatch({
        type,
        commandId: CommandId.make(`bot-task-queue:${run.id}:${yield* random.uuidV4()}`),
        threadId,
        runId: run.id,
      });
    },
    (effect, type, threadId, run) =>
      effect.pipe(
        Effect.catch((cause) =>
          Effect.logWarning("bot task message stays in the queue", {
            command: type,
            threadId,
            runId: run.id,
            cause,
          }),
        ),
      ),
  );

  /** Whether Stop reached the thread after this turn began. */
  const wasStopped = (task: BotTask, threadId: ThreadId, run: OrchestrationV2Run) =>
    threadManagement
      .getThreadRecords(threadId, ["turnItems"], { turnItemTypes: ["run_interrupt_request"] })
      .pipe(
        Effect.map(({ turnItems }) =>
          turnItems.some(
            (item) =>
              item.startedAt !== null &&
              DateTime.isGreaterThan(item.startedAt, run.startedAt ?? run.requestedAt),
          ),
        ),
        Effect.mapError((cause) =>
          botError("Could not read whether the bot turn was stopped.", {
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
        yield* endStopped(task.botId);
        // A turn that only just begins takes no words yet, and nobody else tries again.
        yield* joinRunning({ ...task, threadId });
        const { helpersWork, isIdle, limited } = yield* threadAtWork(task, threadId);
        const isQueued = waited.run.status === "queued";
        if (limited !== null) {
          // The message, or a helper's result, waits behind that turn. If the turn does not go on,
          // the task ends as it does without helpers.
          const next = yield* continuationOf(task, threadId, limited);
          if (next !== undefined || helpersWork) continue;
          if (isQueued) yield* endQueueing("queued-run.cancel", threadId, waited.run);
          return limited;
        }
        // A restart or a failed turn holds the queue for a person to look at, and nobody does here.
        if (isIdle && isQueued) {
          // Before v0.20.0 Stop only held what had not begun. It was meant to end it.
          const stopped = yield* wasStopped(task, threadId, waited.run);
          yield* endQueueing(
            stopped ? "queued-run.cancel" : "queued-run.start",
            threadId,
            waited.run,
          );
        }
        continue;
      }
      // If this turn never began or was taken back, the thread's newest answer is an older one.
      const run =
        waited.resultRun !== undefined && waited.resultRun.ordinal > waited.run.ordinal
          ? waited.resultRun
          : waited.run;
      if (run.status !== "failed") return run;
      const next = yield* continuationOf(task, threadId, run);
      if (next === undefined) return run;
      targetRunId = next;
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

  /** Whether `answerOwnerFirst` broke this turn off, and nobody stopped it for good since. */
  const brokeOff = Effect.fn("BotDispatcher.brokeOff")(function* (task: BotTask) {
    const rows = yield* sql`
      SELECT task_id
      FROM bot_tasks
      WHERE task_id = ${task.id}
        AND stop_json IS NULL
        AND json_extract(failure_detail, '$.code') = 'waits_until'
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) =>
        botError("Could not read why a bot's turn ended.", {
          botId: task.botId,
          taskId: task.id,
          cause,
        }),
      ),
    );
    return rows.length > 0;
  });

  const terminalArtifactForRun = Effect.fn("BotDispatcher.terminalArtifactForRun")(function* (
    task: BotTask,
    threadId: ThreadId,
    firstRunId: RunId,
    run: OrchestrationV2Run,
  ) {
    // Stop while only the helpers still work leaves the turn completed. Its mark is on the
    // thread's newest turn, which can be a wake that never began.
    const broken = yield* brokeOff(task);
    const stopped = !broken && (yield* wasStopped(task, threadId, run));
    if (run.status !== "completed" || stopped) {
      // Rolled-back, interrupted and cancelled turns are deliberate stops, not failed work: the
      // task reads cancelled unless the turn itself failed. So does one stopped after a usage limit,
      // while it waited to go on.
      const hasFailed = run.status === "failed" && !stopped;
      const outcome: CompletionOutcome = hasFailed ? "failed" : "cancelled";
      const { turnItems } = yield* threadManagement
        .getThreadRecords(threadId, ["turnItems"], {
          messageRoles: [],
          turnItemRunId: run.id,
          turnItemTypes: ["assistant_message", "error"],
        })
        .pipe(Effect.orElseSucceed(() => ({ messages: [], turnItems: [], providerTurns: [] })));
      let failureDetail: OrchestrationV2ProviderFailure | null = null;
      if (hasFailed) {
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
      const words =
        run.status === "rolled_back" || task.status === "planning"
          ? null
          : yield* wholeReply(
              task,
              threadId,
              firstRunId,
              run,
              lastWords?.type === "assistant_message" ? lastWords.text : "",
            );
      // So does what it had said when it set the rest aside.
      const replyExcerpt = [task.replyExcerpt, words].filter(Boolean).join("\n\n") || null;
      if (broken && !hasFailed) {
        return {
          type: "set-aside" as const,
          receipt: {
            outcome: "completed_unverified" as const,
            summary: OWNER_FIRST,
            verification: null,
            remainingRisks: null,
            continueAt: yield* isoNow,
          },
          replyExcerpt: replyExcerpt ?? "",
        };
      }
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
    let receipt = extraction.type === "receipt" ? extraction.receipt : null;
    // A time without an offset is meant as this machine's.
    const at = DateTime.make(Date.parse(receipt?.continueAt ?? ""));
    if (
      receipt !== null &&
      Option.isSome(at) &&
      // The time it went on at, written once more, asks for no other wait.
      DateTime.toEpochMillis(at.value) > Date.parse(continuesAt(task) ?? "1970") &&
      // Whoever waits hears of a question at once.
      receipt.outcome !== "needs_input"
    ) {
      // Counted from the turn's end and not from now: read again after a restart, it says the same.
      const ended = run.completedAt ?? (yield* DateTime.now);
      if (DateTime.isLessThanOrEqualTo(at.value, DateTime.add(ended, { days: 1 }))) {
        // A time that is over already must not start one turn after the other.
        const continueAt = DateTime.max(at.value, DateTime.add(ended, { minutes: 5 }));
        return {
          type: "set-aside" as const,
          receipt: { ...receipt, continueAt: DateTime.formatIso(continueAt) },
          replyExcerpt,
        };
      }
      // Whoever waits hears of a longer wait too, and the rest is not done.
      receipt = { ...receipt, outcome: "failed" };
    }
    const completion =
      receipt !== null
        ? {
            outcome: receipt.outcome,
            outcomeDetail: receipt,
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

  /**
   * The run to follow after a failed turn: a new one, once it is time to try again or at once on
   * another model the owner picked. After Stop it is the same one, which then counts as stopped.
   * None leaves it failed.
   */
  const tryAgain = Effect.fn("BotDispatcher.tryAgain")(
    function* (
      task: BotTask,
      threadId: ThreadId,
      projectId: ProjectId,
      run: OrchestrationV2Run,
      failure: OrchestrationV2ProviderFailure | null,
      troubleMs: number,
    ) {
      const suffix = `:again:${run.id}${turnSuffix(task)}`;
      const commandId = CommandId.make(`bot-task:${task.id}${suffix}`);
      // After a restart the next try can be on its way already.
      const isSent = yield* threadManagement.hasReceipt(commandId);
      let picked = isSent ? undefined : yield* withOtherModel(task);
      if (!isSent && picked === undefined) {
        const isAwaited =
          task.kind === "review" ||
          task.delegatedByTaskId !== undefined ||
          task.continuesTaskId !== undefined;
        if (
          failure === null ||
          // Another wait moves those on.
          failure.class === "usage_limit" ||
          !isPassingFailure(failure) ||
          troubleMs >= (isAwaited ? AWAITED_TROUBLE_MS : OWN_TROUBLE_MS)
        )
          return undefined;
      }
      const rules = yield* rulesFor(task);
      // A provider's own command is not for repeating.
      if (rules === undefined) return undefined;
      if (!isSent && picked === undefined) {
        yield* noteTrouble(task, failure);
        const since = yield* DateTime.now;
        const retryAt = DateTime.add(since, {
          milliseconds: Math.min(Math.max(troubleMs, WATCH_SLICE_MS), UNKNOWN_RESET_RETRY_MS),
        });
        let isWanted = false;
        while (
          !isWanted &&
          picked === undefined &&
          DateTime.isLessThan(yield* DateTime.now, retryAt)
        ) {
          yield* Effect.sleep(TROUBLE_LOOK_MS);
          if (yield* wasStopped(task, threadId, run)) return run.id;
          const [bot] = yield* sql<{ readonly isArchived: number; readonly isWanted: number }>`
            SELECT
              archived_at IS NOT NULL AS "isArchived",
              EXISTS (
                SELECT 1
                FROM bot_tasks
                WHERE bot_id = ${task.botId}
                  AND status = 'queued'
                  AND created_at > ${DateTime.formatIso(since)}
              ) AS "isWanted"
            FROM bots
            WHERE bot_id = ${task.botId}
          `;
          if (bot === undefined || bot.isArchived === 1) return undefined;
          // Nobody who just wrote waits for the rest of the pause.
          isWanted = bot.isWanted === 1;
          picked = yield* withOtherModel(task);
        }
      }
      let modelSelection: ModelSelection | undefined;
      if (picked !== undefined) {
        // Taken before the send, so that one choice never makes two tries.
        yield* sql`
          UPDATE bot_tasks
          SET model_selection_json = ${encodeNullOrModelSelectionJson(picked.modelSelection)}
          WHERE task_id = ${task.id}
        `;
        modelSelection = yield* resolveBotModelSelection(
          picked,
          projects,
          settingsService,
          workRules,
          task.prompt,
        ).pipe(Effect.orElseSucceed(() => undefined));
      }
      const messageId = BotTaskInputs.botTaskMessageId(task.id, suffix);
      yield* botTaskInputs.put({
        messageId,
        taskId: task.id,
        phase: task.status === "planning" ? "plan" : "execute",
        renderedInput: `${rules}\n\n${CONTINUE_PROMPT}`,
      });
      const sent = yield* Effect.exit(
        threadManagement.sendToThread({
          projectId,
          commandId,
          threadId,
          messageId,
          text: GO_ON,
          attachments: task.attachments ?? [],
          ...(modelSelection === undefined ? {} : { modelSelection }),
          mode: "queue",
          createdBy: "agent",
          creationSource: "server",
        }),
      );
      if (Exit.isSuccess(sent)) {
        yield* noteTrouble(task, null);
        return sent.value.run.id;
      }
      if (Cause.hasInterruptsOnly(sent.cause)) return yield* Effect.failCause(sent.cause);
      return whyNotStarted(sent.cause).passes ? run.id : undefined;
    },
    (effect, task) =>
      effect.pipe(
        Effect.mapError((cause) =>
          botError("Could not try a bot turn again.", {
            botId: task.botId,
            taskId: task.id,
            cause,
          }),
        ),
      ),
  );

  /** Whether a turn got past the trouble before it. One whose connection hangs only takes long. */
  const gotFurther = Effect.fn("BotDispatcher.gotFurther")(
    function* (threadId: ThreadId, run: OrchestrationV2Run) {
      const since = DateTime.add(run.startedAt ?? run.requestedAt, {
        milliseconds: NEW_TROUBLE_MS,
      });
      if (DateTime.isLessThan(yield* DateTime.now, since)) return false;
      const { turnItems } = yield* threadManagement.getThreadRecords(threadId, ["turnItems"], {
        turnItemRunId: run.id,
        turnItemTypes: ["command_execution", "dynamic_tool", "file_change"],
      });
      return turnItems.some(
        ({ status, completedAt }) =>
          status === "completed" &&
          completedAt !== null &&
          DateTime.isGreaterThanOrEqualTo(completedAt, since),
      );
    },
    Effect.orElseSucceed(() => true),
  );

  const waitForTerminalCompletion = Effect.fn("BotDispatcher.waitForTerminalCompletion")(function* (
    task: BotTask,
    threadId: ThreadId,
    runId: RunId,
    projectId: ProjectId,
  ) {
    let followedId = runId;
    let brokenId: RunId | undefined;
    let troubleSinceMs = 0;
    while (true) {
      const run = yield* waitForTerminalRun(task, threadId, followedId, projectId);
      const artifact = yield* terminalArtifactForRun(task, threadId, runId, run);
      if (artifact.type !== "finish" || artifact.status !== "failed") return { run, artifact };
      const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
      if (
        brokenId === undefined ||
        // A try that could not be sent leaves the same turn behind.
        (run.id !== brokenId && (yield* gotFurther(threadId, run)))
      )
        troubleSinceMs = nowMs;
      brokenId = run.id;
      const next = yield* tryAgain(
        task,
        threadId,
        projectId,
        run,
        artifact.completion.failureDetail,
        nowMs - troubleSinceMs,
      );
      if (next === undefined) return { run, artifact };
      followedId = next;
    }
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
        yield* followLate(bot, { ...task, threadId }, projectId, terminal.run);
        // The review gate intercepts a finishing task before its verdict: failed or cancelled work
        // has nothing to approve, chat and reviews themselves never recurse, and after the round
        // ceiling the task closes as it stands instead of looping on taste.
        const reviewable =
          terminal.artifact.type === "finish" &&
          terminal.artifact.status === "done" &&
          terminal.artifact.completion.outcome !== "failed" &&
          terminal.artifact.completion.outcome !== "needs_input" &&
          bot.reviewGate &&
          task.kind === "task" &&
          task.reviewRound < MAX_REVIEW_ROUNDS;
        const recordTerminal =
          terminal.artifact.type === "park"
            ? parkTaskForApproval(task.id, terminal.artifact.plan)
            : terminal.artifact.type === "set-aside"
              ? setTaskAside(task.id, terminal.artifact.receipt, terminal.artifact.replyExcerpt)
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

  /**
   * Breaks off what the leader is on when its owner writes, such as the check of a report: they wait
   * for an answer, and that work goes on after it. What they asked for themselves is not cut short.
   */
  // OpenClaw gives a message that comes in during a turn to that turn (MIT). Here it has one of its
  // own, because what a turn hands on belongs to what the turn is about.
  const answerOwnerFirst = Effect.fn("BotDispatcher.answerOwnerFirst")(function* (
    bot: Bot,
    task: BotTask,
  ) {
    const { threadId } = task;
    if (bot.role !== "chief" || threadId === null) return;
    const broken = yield* sql`
      UPDATE bot_tasks AS task
      SET failure_detail = ${encodeProviderFailureJson({
        class: "unknown",
        code: "waits_until",
        message: OWNER_FIRST,
        retryable: true,
        resetAt: yield* isoNow,
      })}
      WHERE task.task_id = ${task.id}
        AND task.status = 'active'
        AND task.failure_detail IS NULL
        AND task.stop_json IS NULL
        AND NOT (${sql.literal(OWNER_TASK_CONDITION)})
        AND EXISTS (
          SELECT 1
          FROM bot_tasks message
          WHERE message.bot_id = task.bot_id
            AND message.status = 'queued'
            AND message.kind = 'chat'
            AND message.delegated_by_task_id IS NULL
            AND message.stop_json IS NULL
        )
      RETURNING task_id
    `.pipe(
      Effect.mapError((cause) =>
        botError("Could not make room for the owner's message.", {
          botId: bot.id,
          taskId: task.id,
          cause,
        }),
      ),
    );
    if (broken.length === 0) return;
    yield* changeEvents.notify;
    const shell = yield* threadManagement
      .getThreadShell(threadId)
      .pipe(Effect.orElseSucceed(() => null));
    yield* threadManagement
      .interruptThread({
        projectId: shell?.projectId ?? bot.projectId,
        threadId,
        commandId: CommandId.make(
          `bot-task:${task.id}:owner-first:${yield* random.uuidV4().pipe(Effect.orDie)}`,
        ),
        reason: OWNER_FIRST,
      })
      .pipe(
        Effect.flatMap(({ type }) =>
          type === "interrupt_requested" ? Effect.void : noteTrouble(task, null),
        ),
        Effect.catchCause((cause) =>
          // The message waits for the end of the turn then.
          Effect.logWarning("the owner's message waits behind a bot's turn", {
            botId: bot.id,
            taskId: task.id,
            cause,
          }).pipe(Effect.andThen(noteTrouble(task, null))),
        ),
      );
  });

  /**
   * Gives what was added to the work at hand to the turn that runs, which reads it at its next step.
   * What does not get through stays in line.
   */
  const joinRunning = Effect.fn("BotDispatcher.joinRunning")(
    function* (task: BotTask) {
      const { threadId } = task;
      if (task.status !== "active" || threadId === null) return;
      const added = yield* sql<{
        readonly task_id: string;
        readonly prompt: string;
        readonly name: string;
        readonly role: Bot["role"];
      }>`
        SELECT t.task_id, t.prompt, b.name, b.role
        FROM bot_tasks t
        JOIN bot_tasks p ON p.task_id = t.delegated_by_task_id
        JOIN bots b ON b.bot_id = p.bot_id
        WHERE t.bot_id = ${task.botId}
          AND t.status = 'queued'
          AND t.stop_json IS NULL
          AND t.failure_detail IS NULL
          AND t.continues_task_id = ${task.continuesTaskId ?? task.id}
        ORDER BY t.ordinal ASC
      `.pipe(NodeSqliteClient.readOnly);
      if (added.length === 0) return;
      const shell = yield* threadManagement.getThreadShell(threadId);
      if (shell === null) return;
      for (const { task_id, prompt, name, role } of added) {
        const messageId = joinedMessageId(BotTaskId.make(task_id));
        const sent = yield* threadManagement.sendToThread({
          projectId: shell.projectId,
          commandId: CommandId.make(messageId),
          threadId,
          messageId,
          text: additionInTurn({ name, role }, prompt),
          attachments: [],
          mode: "steer",
          createdBy: "user",
          creationSource: "server",
        });
        if (sent.delivery === "queued") {
          yield* endQueueing("queued-run.cancel", threadId, sent.run);
          return;
        }
        const now = yield* isoNow;
        yield* sql`
          UPDATE bot_tasks
          SET status = 'done',
              joined_task_id = ${task.id},
              thread_id = ${threadId},
              started_at = ${now},
              completed_at = ${now}
          WHERE task_id = ${task_id}
            AND status = 'queued'
        `;
        yield* changeEvents.notify;
      }
    },
    (effect, task) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logInfo("an addition waits for the next turn of its work", {
                botId: task.botId,
                taskId: task.id,
                cause,
              }),
        ),
      ),
  );

  /**
   * An addition that reached its turn when that was all but over gets a turn from the thread itself.
   * It is the addition's own then, so that what comes of it is not lost.
   */
  const followLate: (
    bot: Bot,
    task: BotTask,
    projectId: ProjectId,
    ended: OrchestrationV2Run,
  ) => Effect.Effect<void> = Effect.fn("BotDispatcher.followLate")(
    function* (bot, task, projectId, ended) {
      const { threadId } = task;
      if (threadId === null) return;
      const joined = yield* joinedWith(task);
      for (const addition of joined.filter((part) => part.threadId === threadId)) {
        const messageId = joinedMessageId(addition.id);
        const place = sql<{ readonly run_id: string | null; readonly is_unread: number }>`
          SELECT
            (
              SELECT run_id
              FROM orchestration_v2_projection_runs
              WHERE thread_id = ${threadId}
                -- An AI that cannot take words in the middle starts over with them in the same run.
                AND ordinal > ${ended.ordinal}
                AND json_extract(payload_json, '$.userMessageId') = ${messageId}
              LIMIT 1
            ) AS run_id,
            EXISTS (
              SELECT 1
              FROM orchestration_v2_projection_turn_items
              WHERE thread_id = ${threadId}
                AND type = 'user_message'
                AND status = 'pending'
                AND json_valid(payload_json)
                AND json_extract(payload_json, '$.messageId') = ${messageId}
            ) AS is_unread
        `.pipe(NodeSqliteClient.readOnly);
        let [found] = yield* place;
        for (let look = 0; found?.run_id === null && found.is_unread === 1 && look < 60; look++) {
          yield* Effect.sleep("2 seconds");
          [found] = yield* place;
        }
        if (found?.run_id == null) continue;
        yield* sql`
          UPDATE bot_tasks
          SET status = 'active',
              joined_task_id = NULL,
              completed_at = NULL
          WHERE task_id = ${addition.id}
        `;
        yield* startWatcher(
          bot,
          { ...addition, status: "active" },
          threadId,
          RunId.make(found.run_id),
          projectId,
        );
      }
    },
    (effect, _bot, task) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause) ? Effect.interrupt : logWatcherProblem(cause, task),
        ),
      ),
  );

  // Completion of delegated work owes the delegating bot a report. Reconciliation scans for the
  // owe rather than the terminal write, so cancel, reject, completion and a crash mid-write all
  // converge on the same durable end state: exactly one report per delegated task, guaranteed by
  // the bot_one_report index when scans race.
  const REPORT_PROMPT_EXCERPT_LIMIT = 800;
  const REPLY_IN_REPORT_LIMIT = 6_000;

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
    readonly started_at: string | null;
    /** What the last turn was about, where that is not the assignment itself. */
    readonly turn_prompt: string | null;
    readonly target_bot_name: string;
    readonly delegating_bot_id: string;
    readonly delegating_task_id: string;
    readonly continues_task_id: string | null;
    /** Set when it was stopped for good; without a bot its owner did it. */
    readonly stop_json: string | null;
    readonly stop_reason: string | null;
    readonly stopped_by_bot_id: string | null;
    readonly stopped_by_name: string | null;
  }

  const reportExcerpt = (text: string) =>
    text.length <= REPORT_PROMPT_EXCERPT_LIMIT
      ? text
      : `${text.slice(0, REPORT_PROMPT_EXCERPT_LIMIT)}\n[truncated]`;

  /** A long answer begins with its result, so that is what stays of it. */
  const keptReply = (reply: string) =>
    reply.length <= REPLY_IN_REPORT_LIMIT
      ? reply
      : `${reply.slice(0, REPLY_IN_REPORT_LIMIT)}\n[truncated]`;

  // The reviewer reads the work, never the writing session: its prompt carries the assignment
  // and the writer's own completion claims, and the verdict it owes is a fresh completion receipt
  // rather than a conversation about one.
  const renderReviewPrompt = (task: BotTask, receipt: CompletionReceipt | null): string => {
    const lines: Array<string> = [
      "Review finished work you did not write. You have no memory of doing it; judge it as an outsider.",
      "",
      "What was assigned:",
      reportExcerpt(task.prompt),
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
    const failed = row.outcome === "failed";
    const stopped = row.status === "cancelled" || row.stop_json !== null;
    // Plain prose, not markdown: the owner reads this verbatim in the master's conversation
    // bubble, where decoration renders as noise — and the model parses labels either way.
    const lines: Array<string> = [
      stopped
        ? `Report: the work you delegated to ${row.target_bot_name} was stopped.`
        : row.outcome === "needs_input"
          ? `Report: ${row.target_bot_name} has a question about the work you delegated.`
          : failed
            ? `Report: ${row.target_bot_name} could not ${row.started_at === null ? "start" : "finish"} the work you delegated.`
            : `Report: ${row.target_bot_name} is back on the work you delegated.`,
      `Task #${row.ordinal} ended ${row.status}${row.outcome === null ? "" : `, outcome: ${row.outcome}`}.`,
      "",
      "What you assigned:",
      reportExcerpt(row.prompt),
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
      // The turn had no last word of its own, so what it had in hand would be lost with it.
      if (row.turn_prompt !== null) {
        lines.push("It was working on this:", reportExcerpt(row.turn_prompt), "");
      }
      if (row.reply_excerpt !== null) {
        lines.push("It had said so far:", reportExcerpt(row.reply_excerpt), "");
      }
      lines.push(`Reason: ${failure.message}${failure.code === null ? "" : ` (${failure.code})`}`);
    } else if (row.kind === "chat" && row.status === "done" && row.reply_excerpt !== null) {
      lines.push(`Answer: ${row.reply_excerpt}`);
    } else if (!stopped) {
      lines.push("Result: the task ended without a completion receipt, so its work is unverified.");
      // Without these words the one above hears nothing of what was found.
      if (row.reply_excerpt !== null) {
        lines.push(`What ${row.target_bot_name} wrote at the end:`, keptReply(row.reply_excerpt));
      }
    }
    if (stopped) {
      const who =
        row.stop_json === null
          ? "Somebody"
          : row.stopped_by_name === null
            ? "The owner"
            : row.stopped_by_bot_id === row.delegating_bot_id
              ? "You"
              : row.stopped_by_name;
      lines.push(
        `${who} stopped ${row.status === "cancelled" ? "it before it was finished" : "what was left of it"}${row.stop_reason === null ? "." : `: ${row.stop_reason}`}`,
      );
    }
    lines.push("");
    lines.push(
      stopped
        ? "Do not hand it out again by yourself. Go on with what does not need it, and where somebody waits for it, say that it was stopped."
        : `${
            failed
              ? "Find out why, then decide how the work goes on."
              : "Use this result where it is needed: continue the work it belongs to, tell the owner, or delegate the next step."
          } ${NO_BARE_ACKNOWLEDGMENT}`,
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
      if (nextRound >= MAX_REVIEW_ROUNDS || row.review_outcome === "cancelled") {
        // The rounds are spent: closing unverified is honest about a verdict the work never
        // earned, and the owner reads the open disagreement instead of funding a third loop.
        // Whoever stopped the review did not ask for the work to be done again either.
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
    // One set aside goes on after later ones, and a verdict can close one long after its turn.
    const over = sql.literal(`y.status IN ('done', 'failed', 'cancelled')`);
    const at = (turn: "t" | "y") =>
      sql.literal(
        `COALESCE(CASE ${turn}.status WHEN 'done' THEN ${turn}.started_at END, ${turn}.completed_at)`,
      );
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
        t.started_at,
        CASE WHEN t.task_id <> a.task_id THEN t.prompt END AS turn_prompt,
        tb.name AS target_bot_name,
        p.bot_id AS delegating_bot_id,
        p.task_id AS delegating_task_id,
        COALESCE(
          p.continues_task_id,
          CASE WHEN p.delegated_by_task_id IS NOT NULL THEN p.task_id END
        ) AS continues_task_id,
        t.stop_json,
        json_extract(t.stop_json, '$.reason') AS stop_reason,
        sb.bot_id AS stopped_by_bot_id,
        sb.name AS stopped_by_name
      FROM bot_tasks t
      JOIN bots tb ON tb.bot_id = t.bot_id
      JOIN bot_tasks a ON a.task_id = COALESCE(t.continues_task_id, t.task_id)
      JOIN bot_tasks p ON p.task_id = a.delegated_by_task_id
      LEFT JOIN bot_tasks s ON s.task_id = json_extract(t.stop_json, '$.byTaskId')
      LEFT JOIN bots sb ON sb.bot_id = s.bot_id
      WHERE t.status IN ('done', 'failed', 'cancelled')
        -- What another turn read along with its own has no end of its own.
        AND t.joined_task_id IS NULL
        -- A report would start work again that was stopped with all its parts. Nor does the bot that
        -- stopped a part hear of it, except to close an assignment of its own.
        AND p.stop_json IS NULL
        AND (
          s.bot_id IS NULL
          OR s.bot_id <> p.bot_id
          OR COALESCE(p.delegated_by_task_id, p.continues_task_id) IS NOT NULL
        )
        AND NOT EXISTS (
          SELECT 1
          FROM bot_tasks r
          WHERE r.report_for_task_id = t.task_id
            AND r.interim = 0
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
              WHERE (y.task_id = a.task_id OR y.continues_task_id = a.task_id)
                AND y.joined_task_id IS NULL
                AND (NOT ${over} OR (${at("y")}, y.ordinal) > (${at("t")}, t.ordinal))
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
                -- What was only added to a part stands or falls with that part.
                AND h.continues_task_id IS NULL
              JOIN bots hb ON hb.bot_id = h.bot_id
              JOIN bot_tasks l ON l.task_id = (
                SELECT y.task_id
                FROM bot_tasks y
                WHERE (y.task_id = h.task_id OR y.continues_task_id = h.task_id)
                  AND y.joined_task_id IS NULL
                  AND ${comesBack("hb")}
                ORDER BY ${over}, ${at("y")} DESC, y.ordinal DESC
                LIMIT 1
              )
              WHERE (g.task_id = a.task_id OR g.continues_task_id = a.task_id)
                AND NOT EXISTS (
                  SELECT 1
                  FROM bot_tasks r
                  WHERE r.report_for_task_id = l.task_id
                    AND r.interim = 0
                )
                -- Stopped with the work it was part of, it reports nothing.
                AND (g.stop_json IS NULL OR l.status NOT IN ('done', 'failed', 'cancelled'))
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
          stop_json,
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
          (SELECT stop_json FROM bot_tasks WHERE task_id = ${row.delegating_task_id}),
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

  // Verdicts come first: work that one of them closes may owe a report.
  const settleOwed = Effect.suspend(reconcileReviews).pipe(
    Effect.catchCause((cause) => Effect.logWarning("bot review reconciliation failed", { cause })),
    Effect.andThen(Effect.suspend(reconcileReports)),
    Effect.catchCause((cause) => Effect.logWarning("bot report reconciliation failed", { cause })),
  );

  /** With nothing to start now, the bot comes back for what it set aside. */
  const waitForDue = Effect.fn("BotDispatcher.waitForDue")(function* ({
    id: botId,
    archivedAt,
  }: Bot) {
    if (archivedAt !== null) {
      delayedStarts.delete(botId);
      // An archived one does not, so whoever waits for the work hears how far it came.
      const ended = yield* sql`
        UPDATE bot_tasks
        SET status = 'done',
            outcome = 'failed',
            outcome_detail_json = json_set(outcome_detail_json, '$.outcome', 'failed'),
            failure_detail = NULL,
            completed_at = ${yield* isoNow}
        WHERE bot_id = ${botId}
          AND status = 'queued'
          AND outcome_detail_json IS NOT NULL
        RETURNING task_id
      `.pipe(
        Effect.mapError((cause) =>
          botError("Could not end what an archived bot had set aside.", { botId, cause }),
        ),
      );
      if (ended.length > 0) {
        yield* changeEvents.notify;
        yield* settleOwed;
      }
      return;
    }
    const [next] = yield* sql<{ readonly task_id: string; readonly due_at: string }>`
      SELECT task_id, json_extract(outcome_detail_json, '$.continueAt') AS due_at
      FROM bot_tasks
      WHERE bot_id = ${botId}
        AND status = 'queued'
        AND due_at IS NOT NULL
      ORDER BY due_at ASC
      LIMIT 1
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => botError("Could not load when a bot goes on.", { botId, cause })),
    );
    if (next === undefined) {
      delayedStarts.delete(botId);
      return;
    }
    delayedStarts.set(botId, {
      taskId: BotTaskId.make(next.task_id),
      troubleSinceMs: undefined,
      retryAtMs: Date.parse(next.due_at),
    });
  });

  const processBot = Effect.fn("BotDispatcher.processBot")(function* (botId: BotId) {
    yield* endStopped(botId);
    yield* settleOwed;
    while (true) {
      const bot = yield* loadBot(botId);
      const active = yield* findOccupyingTask(botId);
      const task =
        active ?? (bot.archivedAt === null ? yield* claimNextQueuedTask(bot) : undefined);
      if (task === undefined) {
        yield* waitForDue(bot);
        return;
      }
      // Awaiting approval intentionally occupies the serial slot: the owner asked for a gate, so
      // later work must not slip around it while they are away. There is no timeout to invent one.
      if (task.status === "awaiting_approval") return;
      if (yield* Ref.get(watchedTasks).pipe(Effect.map((current) => current.has(task.id)))) {
        yield* joinRunning(task);
        yield* answerOwnerFirst(bot, task);
        return;
      }
      const dispatched = yield* Effect.exit(
        // Until it has started it says what it waits for, so that no try looks like a new wait.
        dispatchTask(bot, task).pipe(Effect.tap(() => noteTrouble(task, null))),
      );
      if (Exit.isFailure(dispatched) && Cause.hasInterruptsOnly(dispatched.cause)) {
        return yield* Effect.failCause(dispatched.cause);
      }
      if (Exit.isFailure(dispatched)) {
        yield* Effect.logWarning("bot task dispatch failed", {
          botId,
          taskId: task.id,
          cause: dispatched.cause,
        });
        const { failure, passes, roomAtMs } = whyNotStarted(dispatched.cause);
        const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
        const delayed = delayedStarts.get(botId);
        const troubleSinceMs =
          (delayed?.taskId === task.id ? delayed.troubleSinceMs : undefined) ?? nowMs;
        const waits =
          passes &&
          bot.archivedAt === null &&
          (roomAtMs !== undefined || nowMs - troubleSinceMs < START_TROUBLE_MS);
        yield* endStart(task, failure, waits);
        if (!waits) {
          // No turn ends here that would tell who waits for the work.
          yield* settleOwed;
          continue;
        }
        // The next claim takes the model its owner picked since the work was given.
        const picked = yield* withOtherModel(task).pipe(Effect.orElseSucceed(() => undefined));
        if (picked !== undefined) continue;
        const pauseMs =
          roomAtMs === undefined
            ? nowMs - troubleSinceMs
            : Math.min(roomAtMs - nowMs, UNKNOWN_RESET_RETRY_MS);
        delayedStarts.set(botId, {
          taskId: task.id,
          troubleSinceMs: roomAtMs === undefined ? troubleSinceMs : undefined,
          retryAtMs: nowMs + Math.max(pauseMs, MIN_START_PAUSE_MS),
        });
        return;
      }
      delayedStarts.delete(botId);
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

  yield* scheduler.register(
    "bot-delayed-starts",
    Effect.gen(function* () {
      const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
      for (const [botId, delayed] of delayedStarts) {
        if (delayed.retryAtMs > nowMs) continue;
        // The wake says anew when to come back, unless it breaks off on the way there.
        delayedStarts.set(botId, { ...delayed, retryAtMs: nowMs + UNKNOWN_RESET_RETRY_MS });
        yield* wake(botId).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("bot start retry failed", { botId, cause }),
          ),
          FiberSet.run(watcherFibers),
        );
      }
    }),
  );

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
          -- Work that was set aside has its answer from a later turn.
          AND asked.created_at >= COALESCE(task.started_at, '')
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
    yield* settleOwed;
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
