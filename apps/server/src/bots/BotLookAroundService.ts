// Look-around: a bot's periodic read-only scan for what waits on its owner. Each scan is its
// own thread launched in plan mode, so anything the bot would change becomes a suggestion
// instead of a mutation; the reply's suggestions block is parsed into rows the home acts on.
import {
  BotError,
  BotId,
  BotSuggestionId,
  CommandId,
  MessageId,
  type BotSuggestionDismissInput,
  type BotSuggestionMutationResult,
  type BotSuggestionStartInput,
  type BotLookAroundRunNowInput,
  type BotLookAroundRunNowResult,
} from "@stego-dev/contracts";
import {
  SUBAGENT_RESULT_TURN_ITEM_TYPES,
  subagentResultForRun,
} from "@stego-dev/provider-core/server/subagentProjection";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as NodeSqliteClient from "@stego-dev/shared/nodeSqliteClient";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as BotService from "./BotService.ts";
import * as BotChangeEvents from "./BotChangeEvents.ts";
import { resolveBotModelSelection } from "./botModelSelection.ts";
import {
  BOT_SUGGESTION_COLUMNS,
  decodeBotSuggestionRow,
  type BotSuggestionRow,
} from "./botSuggestionRow.ts";
import {
  buildLookAroundPrompt,
  nextLookAroundRunAt,
  parseScanSuggestions,
  suggestionTitleKey,
} from "./botLookAround.ts";

const WATCH_SLICE_MS = 24 * 60 * 60 * 1000;

export class BotLookAroundService extends Context.Service<
  BotLookAroundService,
  {
    /** Start becomes real work: the ask is enqueued in the bot's queue and the suggestion leaves the list. */
    readonly start: (
      input: BotSuggestionStartInput,
    ) => Effect.Effect<BotSuggestionMutationResult, BotError>;
    readonly dismiss: (
      input: BotSuggestionDismissInput,
    ) => Effect.Effect<BotSuggestionMutationResult, BotError>;
    /** A test fire: scans in the background now, without touching the schedule bookkeeping. */
    readonly runNow: (
      input: BotLookAroundRunNowInput,
    ) => Effect.Effect<BotLookAroundRunNowResult, BotError>;
    /** The scheduler entrypoint, on the interface so tests can drive a tick directly. */
    readonly runDueScans: () => Effect.Effect<void, BotError>;
  }
>()("stego/bots/BotLookAroundService") {}

function lookError(message: string, input?: { botId?: BotId; cause?: unknown }) {
  return new BotError({
    message,
    ...(input?.botId === undefined ? {} : { botId: input.botId }),
    ...(input?.cause === undefined ? {} : { cause: input.cause }),
  });
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const bots = yield* BotService.BotService;
  const changeEvents = yield* BotChangeEvents.BotChangeEvents;
  const scheduler = yield* Scheduler.Scheduler;
  const threadLaunch = yield* ThreadLaunchService.ThreadLaunchService;
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const layerScope = yield* Effect.scope;

  const isoNow = Effect.map(DateTime.now, (now) => DateTime.formatIso(DateTime.toUtc(now)));
  const zonedNow = DateTime.withCurrentZoneLocal(DateTime.nowInCurrentZone);
  const newUuid = (message: string) =>
    random.uuidV4().pipe(Effect.mapError((cause) => lookError(message, { cause })));

  const loadSuggestionRow = Effect.fn("BotLookAroundService.loadSuggestionRow")(function* (
    id: BotSuggestionId,
  ) {
    const rows = yield* sql<BotSuggestionRow>`
      SELECT ${sql.literal(BOT_SUGGESTION_COLUMNS)}
      FROM bot_suggestions
      WHERE suggestion_id = ${id}
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => lookError("Could not load bot suggestion.", { cause })),
    );
    const row = rows[0];
    if (row === undefined) {
      return yield* lookError("Suggestion not found.");
    }
    return row;
  });

  const loadSuggestion = Effect.fn("BotLookAroundService.loadSuggestion")(function* (
    id: BotSuggestionId,
  ) {
    return yield* decodeBotSuggestionRow(yield* loadSuggestionRow(id));
  });

  const start: BotLookAroundService["Service"]["start"] = Effect.fn("BotLookAroundService.start")(
    function* (input) {
      yield* bots.startSuggestion(input.id);
      return { suggestion: yield* loadSuggestion(input.id) } satisfies BotSuggestionMutationResult;
    },
  );

  const dismiss: BotLookAroundService["Service"]["dismiss"] = Effect.fn(
    "BotLookAroundService.dismiss",
  )(function* (input) {
    const row = yield* loadSuggestionRow(input.id);
    if (row.status !== "pending") {
      return { suggestion: yield* loadSuggestion(input.id) } satisfies BotSuggestionMutationResult;
    }
    const now = yield* isoNow;
    yield* sql`
      UPDATE bot_suggestions
      SET status = 'dismissed', decided_at = ${now}
      WHERE suggestion_id = ${input.id} AND status = 'pending'
    `.pipe(Effect.mapError((cause) => lookError("Could not dismiss the suggestion.", { cause })));
    yield* changeEvents.notify;
    return { suggestion: yield* loadSuggestion(input.id) } satisfies BotSuggestionMutationResult;
  });

  /** Titles the scan prompt and the dedupe both read, so the two never disagree. */
  const suggestionHistory = Effect.fn("BotLookAroundService.suggestionHistory")(function* (
    botId: BotId,
  ) {
    const rows = yield* sql<BotSuggestionRow>`
      SELECT ${sql.literal(BOT_SUGGESTION_COLUMNS)}
      FROM bot_suggestions
      WHERE bot_id = ${botId}
      ORDER BY created_at ASC
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => lookError("Could not read bot suggestions.", { cause })),
    );
    return {
      open: rows.filter((row) => row.status === "pending").map((row) => row.title),
      started: rows.filter((row) => row.status === "started").map((row) => row.title),
      dismissed: rows.filter((row) => row.status === "dismissed").map((row) => row.title),
      taken: new Set(rows.map((row) => suggestionTitleKey(row.title))),
    };
  });

  const scanBot = Effect.fn("BotLookAroundService.scanBot")(function* (
    bot: import("@stego-dev/contracts").Bot,
  ) {
    const scanId = yield* newUuid("Could not generate scan id.");
    const history = yield* suggestionHistory(bot.id);
    const modelSelection = yield* resolveBotModelSelection(bot, projects, settingsService);
    const prompt = [
      `You are ${bot.name}. ${bot.purpose}`,
      "",
      buildLookAroundPrompt({
        focus: bot.lookAround.focus,
        open: history.open,
        started: history.started,
        dismissed: history.dismissed,
      }),
    ].join("\n");
    const commandId = CommandId.make(`bot-look-around:${scanId}`);
    const messageId = MessageId.make(`bot-look-around-message:${scanId}`);
    const launched = yield* threadLaunch
      .launch({
        commandId,
        projectId: bot.projectId,
        title: `${bot.name}: looking around`,
        titleRenamed: true,
        modelSelection,
        // Plan mode is the enforcement, not a request: the scan reads and suggests, and anything
        // it would change never executes. Supervised rights underneath are the second belt.
        runtimeMode: "approval-required",
        interactionMode: "plan",
        workspaceStrategy: { type: "root" },
        initialMessage: { messageId, text: prompt, attachments: [] },
        createdBy: "user",
        creationSource: "server",
        botId: bot.id,
      })
      .pipe(
        Effect.mapError((cause) =>
          lookError("Could not launch the look-around scan.", { botId: bot.id, cause }),
        ),
      );
    const run = launched.projection.runs.find((candidate) => candidate.userMessageId === messageId);
    if (run === undefined) {
      return yield* lookError("The scan run was not visible in the thread projection.", {
        botId: bot.id,
      });
    }
    let terminal = run;
    while (true) {
      const waited = yield* threadManagement
        .waitForThread({
          projectId: bot.projectId,
          threadId: launched.threadId,
          runId: run.id,
          timeoutMs: WATCH_SLICE_MS,
        })
        .pipe(
          Effect.mapError((cause) =>
            lookError("Could not watch the scan run.", { botId: bot.id, cause }),
          ),
        );
      if (waited.run === null) {
        return yield* lookError("The scan run disappeared before it finished.", { botId: bot.id });
      }
      if (ThreadManagementService.isTerminalRunStatus(waited.run.status)) {
        terminal = waited.run;
        break;
      }
      if (waited.timedOut) {
        yield* Effect.logWarning("bot look-around scan wait slice timed out", {
          botId: bot.id,
          threadId: launched.threadId,
          runId: run.id,
          status: waited.run.status,
        });
      }
    }
    if (terminal.status !== "completed") {
      yield* Effect.logWarning("bot look-around scan ended without completing", {
        botId: bot.id,
        threadId: launched.threadId,
        runId: terminal.id,
        status: terminal.status,
      });
      return;
    }
    const records = yield* threadManagement
      .getThreadRecords(launched.threadId, ["messages", "turnItems", "providerTurns"], {
        messageRoles: ["assistant"],
        messageRunIds: [terminal.id],
        turnItemRunId: terminal.id,
        turnItemTypes: SUBAGENT_RESULT_TURN_ITEM_TYPES,
        providerTurnAttemptIds: terminal.activeAttemptId === null ? [] : [terminal.activeAttemptId],
      })
      .pipe(
        Effect.mapError((cause) =>
          lookError("Could not read the scan's final text.", { botId: bot.id, cause }),
        ),
      );
    const text = subagentResultForRun(records, terminal).text;
    const parsed = parseScanSuggestions(text);
    const now = yield* isoNow;
    for (const entry of parsed) {
      // The prompt already tells the scan what not to repeat; this filter is the enforcement,
      // because dismissed means never again regardless of what the model decides.
      if (history.taken.has(suggestionTitleKey(entry.title))) continue;
      history.taken.add(suggestionTitleKey(entry.title));
      yield* sql`
        INSERT INTO bot_suggestions (
          suggestion_id,
          bot_id,
          title,
          why,
          ask,
          link,
          status,
          created_at,
          decided_at
        ) VALUES (
          ${BotSuggestionId.make(`bot-suggestion:${yield* newUuid("Could not generate suggestion id.")}`)},
          ${bot.id},
          ${entry.title},
          ${entry.why},
          ${entry.ask},
          ${entry.link},
          ${"pending"},
          ${now},
          ${null}
        )
      `.pipe(
        Effect.mapError((cause) =>
          lookError("Could not record a suggestion.", { botId: bot.id, cause }),
        ),
      );
    }
    yield* changeEvents.notify;
  });

  const scanning = new Set<BotId>();
  const startScan = Effect.fn("BotLookAroundService.startScan")(function* (
    bot: import("@stego-dev/contracts").Bot,
  ) {
    if (scanning.has(bot.id)) return false;
    scanning.add(bot.id);
    yield* scanBot(bot).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Bot look-around scan failed", { botId: bot.id, error }),
      ),
      Effect.onInterrupt(() =>
        Effect.logInfo("Bot look-around scan interrupted", { botId: bot.id }),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          scanning.delete(bot.id);
        }),
      ),
      Effect.interruptible,
      Effect.forkIn(layerScope, { startImmediately: true }),
    );
    return true;
  }, Effect.uninterruptible);

  const runNow: BotLookAroundService["Service"]["runNow"] = Effect.fn(
    "BotLookAroundService.runNow",
  )(function* (input) {
    const { bots: roster } = yield* bots.list();
    const bot = roster.find((entry) => entry.id === input.botId);
    if (bot === undefined) {
      return yield* lookError("Bot not found.", { botId: input.botId });
    }
    if (bot.archivedAt !== null) {
      return yield* lookError("This bot is archived.", { botId: input.botId });
    }
    return { started: yield* startScan(bot) } satisfies BotLookAroundRunNowResult;
  });

  /**
   * One due scan: advance the schedule before scanning, so a crash mid-scan loses one look —
   * never loops one. Archived bots skip silently: archiving is the owner's off switch, and the
   * advance keeps the row from staying due forever.
   */
  const fireScan = Effect.fn("BotLookAroundService.fireScan")(function* (row: {
    readonly bot_id: string;
    readonly look_around_next_run_at: string;
  }) {
    const { bots: roster } = yield* bots.list();
    const bot = roster.find((entry) => entry.id === row.bot_id);
    if (bot === undefined) return;
    const zoned = yield* zonedNow;
    const now = yield* isoNow;
    const next = nextLookAroundRunAt(bot.lookAround, zoned);
    const nextRunAt = next === null ? null : DateTime.formatIso(DateTime.toUtc(next));
    const advanced = yield* sql`
      UPDATE bots
      SET look_around_next_run_at = ${nextRunAt}, look_around_last_run_at = ${now}
      WHERE bot_id = ${bot.id} AND look_around_next_run_at = ${row.look_around_next_run_at}
      RETURNING bot_id
    `.pipe(
      Effect.mapError((cause) => lookError("Could not advance the scan schedule.", { cause })),
    );
    if (advanced.length === 0) return;
    if (bot.archivedAt === null && bot.lookAround.enabled) yield* startScan(bot);
    yield* changeEvents.notify;
  });

  const runDueScans = Effect.fn("BotLookAroundService.runDueScans")(function* () {
    const now = yield* isoNow;
    // Skip the row scan entirely when nothing is due, the common case by far.
    const dueMarkers = yield* sql<{ readonly next_run_at: string | null }>`
      SELECT MIN(look_around_next_run_at) AS next_run_at
      FROM bots
      WHERE look_around_next_run_at IS NOT NULL
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => lookError("Could not scan look-around schedules.", { cause })),
    );
    const soonest = dueMarkers[0]?.next_run_at ?? null;
    if (soonest === null || soonest > now) return;
    const rows = yield* sql<{ readonly bot_id: string; readonly look_around_next_run_at: string }>`
      SELECT bot_id, look_around_next_run_at
      FROM bots
      WHERE look_around_next_run_at IS NOT NULL AND look_around_next_run_at <= ${now}
      ORDER BY look_around_next_run_at ASC
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => lookError("Could not scan look-around schedules.", { cause })),
    );
    for (const row of rows) {
      // One bad scan must not hold back the rest of the due set.
      yield* fireScan(row).pipe(
        Effect.catch((error) =>
          Effect.logWarning("Bot look-around fire failed", { botId: row.bot_id, error }),
        ),
      );
    }
  });

  yield* scheduler.register("bot-look-arounds", runDueScans());

  return BotLookAroundService.of({ start, dismiss, runNow, runDueScans });
});

export const layer = Layer.effect(BotLookAroundService, make);
