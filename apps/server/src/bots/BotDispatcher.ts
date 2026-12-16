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
  MessageId,
  ModelSelection,
  type ProjectId,
  OrchestrationV2ProviderFailure,
  type OrchestrationV2Run,
  type RunId,
  resolveProviderInstanceEnabled,
  ThreadId,
} from "@stego-dev/contracts";
import {
  SUBAGENT_RESULT_TURN_ITEM_TYPES,
  subagentResultForRun,
} from "@stego-dev/provider-core/server/subagentProjection";
import { botFileName, ensureBotHomeFiles } from "./botHome.ts";
import { botProse } from "./botProse.ts";
import { resolveProjectSettings } from "@stego-dev/shared/projectSettings";
import { fallbackTextGenerationModelSelection } from "@stego-dev/shared/serverSettings";
import * as HostProcess from "@stego-dev/shared/HostProcess";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FiberSet from "effect/FiberSet";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";

import * as NodeSqliteClient from "@stego-dev/shared/nodeSqliteClient";
import * as ServerConfig from "../config.ts";
import * as CompletionReceipts from "../harness/CompletionReceipts.ts";
import * as PlanArtifacts from "../harness/PlanArtifacts.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { renderBotPreamble, type BotTaskProvenance } from "./botPreamble.ts";
import * as BotTaskInputs from "./BotTaskInputs.ts";
import * as BotChangeEvents from "./BotChangeEvents.ts";

const WATCH_SLICE_MS = 24 * 60 * 60 * 1000;
const MEMORY_PREAMBLE_LIMIT = 8_000;

export class BotDispatcher extends Context.Service<
  BotDispatcher,
  {
    /** Claims or resumes at most one active task for this bot, then returns before the turn ends. */
    readonly wake: (botId: BotId) => Effect.Effect<void, BotError>;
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

interface BotRow {
  readonly bot_id: string;
  readonly name: string;
  readonly purpose: string;
  readonly avatar_seed: string;
  readonly avatar_hue: number;
  readonly project_id: string;
  readonly model_selection_json: string | null;
  readonly plan_gate: number;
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
  readonly model_selection_json: string | null;
  readonly created_at: string;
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
const encodeUnknownJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const threadLaunch = yield* ThreadLaunchService.ThreadLaunchService;
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;
  const completionReceipts = yield* CompletionReceipts.CompletionReceipts;
  const botTaskInputs = yield* BotTaskInputs.BotTaskInputStore;
  const changeEvents = yield* BotChangeEvents.BotChangeEvents;
  const planArtifacts = yield* PlanArtifacts.PlanArtifacts;
  const projects = yield* ProjectService.ProjectService;
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const serverConfig = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const watcherFibers = yield* FiberSet.make<void>();
  const watchedTasks = yield* Ref.make(new Set<BotTaskId>());

  const isoNow = Effect.map(DateTime.now, (now) => DateTime.formatIso(DateTime.toUtc(now)));

  const decodeBotRow = Effect.fnUntraced(
    function* (row: BotRow) {
      const modelSelection =
        row.model_selection_json === null
          ? null
          : yield* decodeModelSelectionJson(row.model_selection_json);
      return yield* decodeBot({
        id: row.bot_id,
        name: row.name,
        purpose: row.purpose,
        avatarSeed: row.avatar_seed,
        avatarHue: row.avatar_hue,
        projectId: row.project_id,
        role: row.role,
        modelSelection,
        planGate: row.plan_gate !== 0,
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
        ...(row.model_selection_json === null
          ? {}
          : { modelSelection: yield* decodeNullOrModelSelectionJson(row.model_selection_json) }),
        createdAt: row.created_at,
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
        plan_gate,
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
        model_selection_json,
        created_at,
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
    const rows = yield* sql<BotTaskRow>`
      UPDATE bot_tasks
      SET status = CASE
        WHEN kind = 'chat' THEN 'active'
        WHEN report_for_task_id IS NOT NULL THEN 'active'
        ELSE ${bot.planGate ? "planning" : "active"}
      END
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
        model_selection_json,
        created_at,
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

  const prepareHome = Effect.fn("BotDispatcher.prepareHome")(function* (bot: Bot) {
    const mapHomeError = (cause: unknown) =>
      botError("Could not prepare bot home.", { botId: bot.id, cause });
    const homeDir = yield* ensureBotHomeFiles(serverConfig.baseDir, bot).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.mapError(mapHomeError),
    );
    const memoryPath = path.join(homeDir, botFileName.memory);
    const memory = yield* fileSystem.readFileString(memoryPath).pipe(Effect.mapError(mapHomeError));
    return {
      homeDir,
      memory:
        memory.length <= MEMORY_PREAMBLE_LIMIT
          ? memory
          : `${memory.slice(0, MEMORY_PREAMBLE_LIMIT)}\n\n[memory truncated]`,
    };
  });

  const resolveModelSelection = Effect.fn("BotDispatcher.resolveModelSelection")(function* (
    bot: Bot,
  ) {
    if (bot.modelSelection !== null) return bot.modelSelection;
    const project = yield* projects
      .getById(bot.projectId)
      .pipe(
        Effect.mapError((cause) =>
          botError("Could not load bot project.", { botId: bot.id, cause }),
        ),
      );
    if (Option.isNone(project)) {
      return yield* botError("Bot project not found.", { botId: bot.id });
    }
    const settings = yield* settingsService.getSettings.pipe(
      Effect.mapError((cause) =>
        botError("Could not load server settings.", { botId: bot.id, cause }),
      ),
    );
    const selection = resolveProjectSettings(settings, bot.projectId, project.value).settings
      .defaultModelSelection;
    if (selection !== null) {
      return selection;
    }
    const fallback = fallbackTextGenerationModelSelection(
      settings.providerInstances,
      (instanceId, driver) =>
        resolveProviderInstanceEnabled(
          settings.providerInstances[instanceId] ?? { driver, config: {} },
        ),
      { defaultModelSelection: settings.defaultModelSelection },
    );
    if (fallback === null) {
      return yield* botError(
        "This bot has no model override and no enabled provider has a default model.",
        { botId: bot.id },
      );
    }
    return fallback;
  });

  const latestBotThreadId = Effect.fn("BotDispatcher.latestBotThreadId")(function* (
    botId: BotId,
    kind: "chat" | "task",
  ) {
    const rows = yield* sql<{ readonly thread_id: string }>`
      SELECT thread_id
      FROM bot_tasks
      WHERE bot_id = ${botId}
        AND kind = ${kind}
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

  const dispatchTask = Effect.fn("BotDispatcher.dispatchTask")(function* (bot: Bot, task: BotTask) {
    const mode = task.status === "planning" ? ("plan" as const) : ("execute" as const);
    // The bot's configured ceiling governs every unattended dispatch, not just the first launch:
    // a reused thread otherwise keeps whatever mode it was born with and the owner's setting
    // silently stops applying after the first task. Chat stays supervised regardless — the owner
    // is right there to answer, and an open session would walk around the plan gate.
    const targetRuntimeMode =
      task.kind === "chat" ? ("approval-required" as const) : bot.runtimeMode;
    // Gated tasks need per-phase deterministic ids: reusing the planning id would replay the
    // planning turn instead of accepting the owner-approved execution message.
    const idSuffix = mode === "plan" || task.plan !== null ? `:${mode}` : "";
    const commandId = CommandId.make(`bot-task:${task.id}${idSuffix}`);
    const messageId = MessageId.make(`bot-task-message:${task.id}${idSuffix}`);
    const { homeDir, memory } = yield* prepareHome(bot);
    // The selection frozen at enqueue decides which account this task runs on, even when the
    // owner edits the bot while the task waits. Legacy rows without a freeze read the live bot.
    const selectionBot =
      task.modelSelection === undefined ? bot : { ...bot, modelSelection: task.modelSelection };
    const modelSelection = yield* resolveModelSelection(selectionBot);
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
    }
    // The visible message stays the owner's words; the operating input travels server-side,
    // keyed by this dispatch's deterministic message id. Written before acceptance so no turn
    // starts bare; first write wins, so retries replay byte-identical input.
    // The roster is guidance, not gate: a failed read only leaves the team section out.
    const teammates = yield* sql<{
      readonly bot_id: string;
      readonly name: string;
      readonly role: string;
      readonly purpose: string;
    }>`
      SELECT bot_id, name, role, purpose
      FROM bots
      WHERE project_id = ${bot.projectId}
        AND archived_at IS NULL
      ORDER BY created_at ASC, bot_id ASC
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.map((rows) =>
        rows.map((row) => ({
          id: row.bot_id,
          name: row.name,
          role: row.role === "master" ? ("master" as const) : ("teammate" as const),
          purpose: row.purpose,
        })),
      ),
      Effect.orElseSucceed(() => []),
    );
    // Provenance decides whose voice the frame speaks in. Unlike the roster it is not advisory:
    // a misframed first write is baked into the turn permanently, so a failed read fails the
    // dispatch — the retry then renders it properly. A missing parent row cannot happen through
    // the write path; owner framing there keeps the work moving.
    const lineageBotName = Effect.fn("BotDispatcher.lineageBotName")(function* (
      lineageTaskId: string,
    ) {
      const rows = yield* sql<{ readonly name: string }>`
        SELECT b.name AS name
        FROM bot_tasks t
        JOIN bots b ON b.bot_id = t.bot_id
        WHERE t.task_id = ${lineageTaskId}
      `.pipe(
        NodeSqliteClient.readOnly,
        Effect.mapError((cause) =>
          botError("Could not read bot task lineage.", { botId: bot.id, taskId: task.id, cause }),
        ),
      );
      return rows[0]?.name ?? null;
    });
    const provenance: BotTaskProvenance =
      task.delegatedByTaskId !== undefined
        ? yield* Effect.map(lineageBotName(task.delegatedByTaskId), (name) =>
            name === null
              ? ({ kind: "owner" } as const)
              : ({ kind: "delegated", byName: name } as const),
          )
        : task.reportForTaskId !== undefined
          ? yield* Effect.map(lineageBotName(task.reportForTaskId), (name) =>
              name === null
                ? ({ kind: "owner" } as const)
                : ({ kind: "report", fromName: name } as const),
            )
          : ({ kind: "owner" } as const);
    const renderedInput = renderBotPreamble({
      bot,
      task: inputTask,
      homeDir,
      memory,
      platform,
      mode,
      approvedPlan: mode === "execute" ? task.plan : null,
      teammates,
      provenance,
    });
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
    const text = task.prompt;
    // An answer belongs to the thread its question ran in — never to whatever unrelated task
    // happened to run latest. Only without either pointer does the kind's latest thread apply.
    const inheritedThreadId = task.threadId ?? replyThreadId;
    const candidateThreadId = inheritedThreadId ?? (yield* latestBotThreadId(bot.id, task.kind));

    if (candidateThreadId !== undefined) {
      const shell = yield* usableShell(bot, candidateThreadId);
      if (shell !== undefined) {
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

  const waitForTerminalRun = Effect.fn("BotDispatcher.waitForTerminalRun")(function* (
    task: BotTask,
    threadId: ThreadId,
    runId: RunId,
    projectId: ProjectId,
  ) {
    while (true) {
      const waited = yield* threadManagement
        .waitForThread({
          projectId,
          threadId,
          runId,
          timeoutMs: WATCH_SLICE_MS,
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
      if (ThreadManagementService.isTerminalRunStatus(waited.run.status)) return waited.run;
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

  const terminalArtifactForRun = Effect.fn("BotDispatcher.terminalArtifactForRun")(function* (
    task: BotTask,
    threadId: ThreadId,
    run: OrchestrationV2Run,
  ) {
    if (run.status !== "completed") {
      // Rolled-back, interrupted and cancelled turns are deliberate stops, not failed work: the
      // task reads cancelled unless the turn itself failed.
      const outcome: CompletionOutcome = run.status === "failed" ? "failed" : "cancelled";
      let failureDetail: OrchestrationV2ProviderFailure | null = null;
      if (run.status === "failed") {
        // The turn's error items carry the provider's structured, already-redacted failure; the
        // last one is what stopped the run, and the owner reads it instead of a bare "failed".
        const records = yield* threadManagement
          .getThreadRecords(threadId, ["turnItems"], {
            messageRoles: [],
            turnItemRunId: run.id,
            turnItemTypes: ["error"],
          })
          .pipe(Effect.orElseSucceed(() => ({ messages: [], turnItems: [], providerTurns: [] })));
        const errorItems = records.turnItems.filter(
          (item) => item.type === "error" && item.status !== "cancelled",
        );
        const lastError = errorItems.at(-1);
        failureDetail = lastError?.type === "error" ? lastError.failure : null;
      }
      return {
        type: "finish" as const,
        status: outcome === "failed" ? ("failed" as const) : ("cancelled" as const),
        completion: { outcome, outcomeDetail: null, replyExcerpt: null, failureDetail },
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
          replyExcerpt: botProse(text),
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
    const completion =
      extraction.type === "receipt"
        ? {
            outcome: extraction.receipt.outcome,
            outcomeDetail: extraction.receipt,
            replyExcerpt: null,
            failureDetail: null,
          }
        : extraction.type === "missing"
          ? {
              outcome: "completed_unverified" as const,
              outcomeDetail: null,
              replyExcerpt: null,
              failureDetail: null,
            }
          : {
              outcome: "malformed_completion" as const,
              outcomeDetail: null,
              replyExcerpt: null,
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
    const artifact = yield* terminalArtifactForRun(task, threadId, run);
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
        const recordTerminal =
          terminal.artifact.type === "park"
            ? parkTaskForApproval(task.id, terminal.artifact.plan)
            : completeTask(task.id, terminal.artifact.status, terminal.artifact.completion);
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
    readonly parent_task_id: string;
    readonly delegating_bot_id: string;
  }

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
      `Report: ${row.target_bot_name} finished the work you delegated.`,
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
    } else if (row.reply_excerpt !== null) {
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

  const reconcileReports = Effect.fn("BotDispatcher.reconcileReports")(function* () {
    const owed = yield* sql<OwedReportRow>`
      SELECT
        t.task_id,
        t.ordinal,
        t.prompt,
        t.status,
        t.outcome,
        t.outcome_detail_json,
        t.failure_detail,
        t.kind,
        t.reply_excerpt,
        tb.name AS target_bot_name,
        p.task_id AS parent_task_id,
        p.bot_id AS delegating_bot_id
      FROM bot_tasks t
      JOIN bots tb ON tb.bot_id = t.bot_id
      JOIN bot_tasks p ON p.task_id = t.delegated_by_task_id
      WHERE t.delegated_by_task_id IS NOT NULL
        AND t.status IN ('done', 'failed', 'cancelled')
        AND NOT EXISTS (
          SELECT 1
          FROM bot_tasks r
          WHERE r.report_for_task_id = t.task_id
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
        yield* completeTask(task.id, "failed", {
          outcome: "failed",
          outcomeDetail: null,
          replyExcerpt: null,
          failureDetail: null,
        });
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

  // Restart recovery is just another wake: deterministic command and message ids replay already
  // accepted work, while an unaccepted dispatch sends it now.
  const recover = Effect.gen(function* () {
    yield* reconcileReports().pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("bot report reconciliation failed", { cause }),
      ),
    );
    const rows = yield* sql<{ readonly bot_id: string }>`
      SELECT DISTINCT bot_id
      FROM bot_tasks
      WHERE status IN ('planning', 'active', 'queued')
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
    drain: FiberSet.awaitEmpty(watcherFibers),
  });
});

export const layer = Layer.effect(BotDispatcher, make);
