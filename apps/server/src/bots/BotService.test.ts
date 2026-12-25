import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  Bot,
  BotCreateInput,
  type BotSwarmRoute,
  BotSuggestionId,
  BotTaskEnqueueInput,
  BotTaskId,
  BotUpdateInput,
  DEFAULT_BOT_PURPOSE,
  ProjectId,
  ProviderFailoverChainId,
  ProviderInstanceId,
  ProviderPoolId,
} from "@stego-dev/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerConfig from "../config.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as BotDispatcher from "./BotDispatcher.ts";
import * as BotChangeEvents from "./BotChangeEvents.ts";
import * as BotService from "./BotService.ts";

const persistenceLayer = SqlitePersistence.layerMemory;
const dependencies = Layer.mergeAll(
  NodeCrypto.layer,
  NodeServices.layer,
  persistenceLayer,
  Layer.mock(ServerConfig.ServerConfig)({
    baseDir: "/tmp/stego-bot-service-test",
    attachmentsDir: "/tmp/stego-bot-service-test",
  } as never),
  Layer.mock(DocumentText.DocumentText)({
    // @effect-diagnostics-next-line effectSucceedWithUndefined:off - matches the service's `string | undefined` ensure signature.
    ensure: () => Effect.succeed(undefined),
  }),
  Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
    namedProjectsRoot: "/projects",
    ensureScratchProject: Effect.succeed({ projectId: ProjectId.make("project:scratch") }),
  }),
  Layer.mock(BotDispatcher.BotDispatcher)({
    wake: () => Effect.void,
    deleteThreads: () => Effect.void,
  }),
  BotChangeEvents.layer,
);
const serviceLayer = Layer.mergeAll(
  BotService.layer.pipe(Layer.provide(dependencies)),
  persistenceLayer,
);

const decodeBot = Schema.decodeUnknownEffect(Bot);
const decodeCreate = Schema.decodeUnknownEffect(BotCreateInput);
const decodeUpdate = Schema.decodeUnknownEffect(BotUpdateInput);
const decodeEnqueue = Schema.decodeUnknownEffect(BotTaskEnqueueInput);

const projectId = ProjectId.make("project:test");

// Enqueue's attachment machinery needs the platform services the RPC layer normally provides;
// the tests supply the same mocks the service itself runs against.
const enqueueCallerDependencies = Layer.mergeAll(
  NodeServices.layer,
  Layer.mock(ServerConfig.ServerConfig)({
    baseDir: "/tmp/stego-bot-service-test",
    attachmentsDir: "/tmp/stego-bot-service-test",
  } as never),
  Layer.mock(DocumentText.DocumentText)({
    // @effect-diagnostics-next-line effectSucceedWithUndefined:off - matches the service's `string | undefined` ensure signature.
    ensure: () => Effect.succeed(undefined),
  }),
);

// Takes the id as a plain string because decoding brands it, as the transport would.
const enqueue = (service: BotService.BotService["Service"], botId: string, prompt: string) =>
  decodeEnqueue({ botId, prompt }).pipe(
    Effect.flatMap(service.enqueueTask),
    Effect.provide(enqueueCallerDependencies),
  );

it.effect("a created bot round-trips through list with its stored fields", () =>
  Effect.gen(function* () {
    const service = yield* BotService.BotService;
    const created = yield* service.create(
      yield* decodeCreate({
        name: "Ada",
        purpose: "  ",
        projectId,
        modelSelection: { instanceId: "codex", model: "gpt-5" },
        avatarHue: 223,
      }),
    );
    const bot = created.bot;
    assert.strictEqual(bot.name, "Ada");
    // A blank purpose falls back to the default, so the bot always carries instructions.
    assert.strictEqual(bot.purpose, DEFAULT_BOT_PURPOSE);
    assert.strictEqual(bot.projectId, projectId);
    assert.strictEqual(bot.archivedAt, null);
    assert.strictEqual(bot.createdAt, bot.updatedAt);
    assert.isTrue(bot.avatarSeed.length > 0);
    assert.strictEqual(bot.avatarHue, 223);
    assert.strictEqual(bot.modelSelection?.model, "gpt-5");
    assert.strictEqual(bot.reviewModelSelection, null);
    assert.strictEqual(bot.planGate, false);

    // Payloads written before the setting existed decode the missing key as the same-model fallback.
    const legacyBot = Object.fromEntries(
      Object.entries(bot).filter(([key]) => key !== "reviewModelSelection"),
    );
    const decodedLegacyBot = yield* decodeBot(legacyBot);
    assert.strictEqual(decodedLegacyBot.reviewModelSelection, null);

    const listed = yield* service.list();
    assert.deepStrictEqual(listed.bots, [bot]);

    const renamed = yield* service.update(
      yield* decodeUpdate({ id: bot.id, name: "Ada Lovelace", archived: true, avatarHue: 0 }),
    );
    assert.strictEqual(renamed.bot.name, "Ada Lovelace");
    assert.strictEqual(renamed.bot.avatarHue, 0);
    assert.isNotNull(renamed.bot.archivedAt);
    // Untouched fields survive an edit, including the execution target.
    assert.strictEqual(renamed.bot.modelSelection?.model, "gpt-5");

    const unarchived = yield* service.update(yield* decodeUpdate({ id: bot.id, archived: false }));
    assert.strictEqual(unarchived.bot.archivedAt, null);
    assert.strictEqual(unarchived.bot.avatarHue, 0);
    const restored = yield* service.list();
    assert.strictEqual(restored.bots.length, 1);
    assert.strictEqual(restored.bots[0]?.avatarHue, 0);

    // Pool and chain routing persist byte-identically through an unrelated rename and reset to null.
    const targeted = yield* service.create(
      yield* decodeCreate({
        name: "Targeted bot",
        projectId,
        modelSelection: {
          instanceId: "codex",
          model: "gpt-5",
          poolId: "code",
          chainId: "review",
          chainHopIndex: 0,
        },
        reviewModelSelection: {
          instanceId: "claudeAgent",
          model: "claude-sonnet-4-5",
          poolId: "reviewers",
          chainId: "careful-review",
          chainHopIndex: 1,
        },
      }),
    );
    assert.strictEqual(targeted.bot.modelSelection?.poolId, "code");
    assert.strictEqual(targeted.bot.modelSelection?.chainId, "review");
    assert.strictEqual(targeted.bot.modelSelection?.chainHopIndex, 0);
    assert.strictEqual(targeted.bot.reviewModelSelection?.model, "claude-sonnet-4-5");
    assert.strictEqual(targeted.bot.reviewModelSelection?.poolId, "reviewers");
    assert.strictEqual(targeted.bot.reviewModelSelection?.chainId, "careful-review");
    assert.strictEqual(targeted.bot.reviewModelSelection?.chainHopIndex, 1);
    const renamedTarget = yield* service.update(
      yield* decodeUpdate({ id: targeted.bot.id, name: "Targeted bot renamed" }),
    );
    assert.strictEqual(renamedTarget.bot.modelSelection?.poolId, "code");
    assert.strictEqual(renamedTarget.bot.modelSelection?.chainId, "review");
    assert.strictEqual(renamedTarget.bot.modelSelection?.chainHopIndex, 0);
    assert.strictEqual(renamedTarget.bot.reviewModelSelection?.chainId, "careful-review");
    const listedAgain = yield* service.list();
    const listedTarget = listedAgain.bots.find((bot) => bot.id === targeted.bot.id);
    assert.strictEqual(listedTarget?.modelSelection?.chainId, "review");
    assert.strictEqual(listedTarget?.reviewModelSelection?.chainId, "careful-review");
    const cleared = yield* service.update(
      yield* decodeUpdate({ id: targeted.bot.id, modelSelection: null }),
    );
    assert.strictEqual(cleared.bot.modelSelection, null);
    assert.strictEqual(cleared.bot.reviewModelSelection?.model, "claude-sonnet-4-5");
    const clearedReview = yield* service.update(
      yield* decodeUpdate({ id: targeted.bot.id, reviewModelSelection: null }),
    );
    assert.strictEqual(clearedReview.bot.reviewModelSelection, null);
  }).pipe(Effect.provide(serviceLayer)),
);

it.effect("a create without a project binds the scratch project", () =>
  Effect.gen(function* () {
    const service = yield* BotService.BotService;
    const created = yield* service.create(yield* decodeCreate({ name: "Scratch bot" }));
    assert.strictEqual(created.bot.projectId, ProjectId.make("project:scratch"));
    assert.strictEqual(created.bot.modelSelection, null);
    assert.strictEqual(created.bot.reviewModelSelection, null);
    assert.isTrue(created.bot.avatarHue >= 0 && created.bot.avatarHue <= 359);
  }).pipe(Effect.provide(serviceLayer)),
);

it.effect("ordinals allocate sequentially per bot and are not reused after cancellation", () =>
  Effect.gen(function* () {
    const service = yield* BotService.BotService;
    const botA = (yield* service.create(yield* decodeCreate({ name: "A", projectId }))).bot;
    const botB = (yield* service.create(yield* decodeCreate({ name: "B", projectId }))).bot;

    const first = yield* enqueue(service, botA.id, "first");
    const second = yield* enqueue(service, botA.id, "second");
    const third = yield* enqueue(service, botA.id, "third");
    assert.deepStrictEqual(
      [first.task.ordinal, second.task.ordinal, third.task.ordinal],
      [1, 2, 3],
    );
    // Each bot owns its own sequence.
    assert.strictEqual((yield* enqueue(service, botB.id, "other bot")).task.ordinal, 1);

    yield* service.cancelTask({ id: second.task.id });
    // A cancelled task keeps its ordinal in history; the next enqueue takes a fresh one.
    const fourth = yield* enqueue(service, botA.id, "fourth");
    assert.strictEqual(fourth.task.ordinal, 4);

    const tasks = (yield* service.listTasks({ botId: botA.id })).tasks;
    assert.deepStrictEqual(
      tasks.map((task) => [task.ordinal, task.status] as const),
      [
        [1, "queued"],
        [2, "cancelled"],
        [3, "queued"],
        [4, "queued"],
      ],
    );
  }).pipe(Effect.provide(serviceLayer)),
);

it.effect("cancelling a queued task completes it, and repeating the cancel is a no-op", () =>
  Effect.gen(function* () {
    const service = yield* BotService.BotService;
    const bot = (yield* service.create(yield* decodeCreate({ name: "A", projectId }))).bot;
    const enqueued = yield* enqueue(service, bot.id, "work");
    assert.strictEqual(enqueued.task.threadId, null);
    assert.strictEqual(enqueued.task.completedAt, null);

    const cancelled = yield* service.cancelTask({ id: enqueued.task.id });
    assert.strictEqual(cancelled.task.status, "cancelled");
    assert.isNotNull(cancelled.task.completedAt);

    const repeated = yield* service.cancelTask({ id: enqueued.task.id });
    assert.deepStrictEqual(repeated.task, cancelled.task);
  }).pipe(Effect.provide(serviceLayer)),
);

it.effect("a stored no-result diagnostic cannot be shown or approved as a plan", () =>
  Effect.gen(function* () {
    const service = yield* BotService.BotService;
    const sql = yield* SqlClient.SqlClient;
    const bot = (yield* service.create(yield* decodeCreate({ name: "Legacy", projectId }))).bot;
    const id = BotTaskId.make("bot-task:legacy-plan");
    const fallback = "Child task completed without an assistant result.";
    const now = "2026-01-01T00:00:00.000Z";
    yield* sql`INSERT INTO bot_tasks(task_id, bot_id, ordinal, prompt, status, kind, plan_text, reply_excerpt, created_at, completed_at) VALUES
      ('bot-task:legacy-chat', ${bot.id}, 1, 'Hello', 'done', 'chat', NULL, ${fallback}, ${now}, ${now}),
      (${id}, ${bot.id}, 2, 'Check files', 'awaiting_approval', 'task', ${fallback}, NULL, ${now}, NULL)`;
    const [chat, plan] = (yield* service.listTasks({ botId: bot.id })).tasks;
    assert.strictEqual(chat?.replyExcerpt, null);
    assert.strictEqual(plan?.plan, null);
    assert.isTrue(Exit.isFailure(yield* Effect.exit(service.approveTask({ id }))));
    assert.isTrue(
      Exit.isFailure(yield* Effect.exit(service.approveTask({ id, plan: "Replacement plan" }))),
    );
    assert.strictEqual((yield* service.rejectTask({ id })).task.status, "cancelled");
  }).pipe(Effect.provide(serviceLayer)),
);

it.effect("approve and reject race safely, reach open clients, and retry as no-ops", () =>
  Effect.gen(function* () {
    const service = yield* BotService.BotService;
    const sql = yield* SqlClient.SqlClient;
    const bot = (yield* service.create(yield* decodeCreate({ name: "A", projectId }))).bot;
    const now = "2026-01-01T00:00:00.000Z";
    yield* sql`
      INSERT INTO bot_tasks ${sql.insert({
        task_id: "bot-task:approval-race",
        bot_id: bot.id,
        ordinal: 1,
        prompt: "gated work",
        status: "awaiting_approval",
        thread_id: null,
        plan_text: "1. Inspect\n2. Change\n3. Verify",
        outcome: null,
        outcome_detail_json: null,
        created_at: now,
        completed_at: null,
      })}
    `;
    const nextSnapshots = yield* Stream.toPull(service.subscribe());
    assert.strictEqual((yield* nextSnapshots)[0].tasks[0]?.status, "awaiting_approval");

    const exits = yield* Effect.all(
      [
        Effect.exit(service.approveTask({ id: "bot-task:approval-race" as never })),
        Effect.exit(service.rejectTask({ id: "bot-task:approval-race" as never })),
      ],
      { concurrency: "unbounded" },
    );
    assert.strictEqual(exits.filter(Exit.isSuccess).length, 1);
    assert.strictEqual(exits.filter(Exit.isFailure).length, 1);
    const afterRace = (yield* service.listTasks({ botId: bot.id })).tasks[0];
    assert.isTrue(afterRace?.status === "active" || afterRace?.status === "cancelled");
    assert.strictEqual((yield* nextSnapshots)[0].tasks[0]?.status, afterRace?.status);

    if (afterRace?.status === "active") {
      const retried = yield* service.approveTask({ id: afterRace.id });
      assert.strictEqual(retried.task.status, "active");
      const rejectedExit = yield* Effect.exit(service.rejectTask({ id: afterRace.id }));
      assert.isTrue(Exit.isFailure(rejectedExit));
    } else {
      const retried = yield* service.rejectTask({ id: afterRace!.id });
      assert.strictEqual(retried.task.status, "cancelled");
      const approvedExit = yield* Effect.exit(service.approveTask({ id: afterRace!.id }));
      assert.isTrue(Exit.isFailure(approvedExit));
    }
  }).pipe(Effect.provide(serviceLayer)),
);

it.effect("a failed suggestion task insert rolls back the pending claim and allows retry", () =>
  Effect.gen(function* () {
    const service = yield* BotService.BotService;
    const sql = yield* SqlClient.SqlClient;
    const bot = (yield* service.create(yield* decodeCreate({ name: "A", projectId }))).bot;
    const suggestionId = BotSuggestionId.make("bot-suggestion:rollback");
    yield* sql`
      INSERT INTO bot_suggestions (suggestion_id, bot_id, title, why, ask, status, created_at)
      VALUES (
        ${suggestionId},
        ${bot.id},
        'Inspect the cache',
        'The cache is stale.',
        'Inspect the cache',
        'pending',
        ${bot.createdAt}
      )
    `;
    yield* sql`
      CREATE TRIGGER fail_bot_task_insert
      BEFORE INSERT ON bot_tasks
      BEGIN
        SELECT RAISE(ABORT, 'forced task insert failure');
      END
    `;

    const failed = yield* Effect.exit(service.decideSuggestion("started", { id: suggestionId }));
    assert.isTrue(Exit.isFailure(failed));
    assert.deepStrictEqual(
      yield* sql<{ readonly status: string; readonly decided_at: string | null }>`
        SELECT status, decided_at FROM bot_suggestions WHERE suggestion_id = ${suggestionId}
      `,
      [{ status: "pending", decided_at: null }],
    );
    assert.strictEqual((yield* sql`SELECT task_id FROM bot_tasks`).length, 0);

    yield* sql`DROP TRIGGER fail_bot_task_insert`;
    yield* service.decideSuggestion("started", { id: suggestionId });
    assert.deepStrictEqual(
      (yield* sql<{ readonly status: string }>`
        SELECT status FROM bot_suggestions WHERE suggestion_id = ${suggestionId}
      `).map((row) => row.status),
      ["started"],
    );
    assert.deepStrictEqual(
      (yield* sql<{ readonly prompt: string }>`SELECT prompt FROM bot_tasks`).map(
        (row) => row.prompt,
      ),
      ["Inspect the cache"],
    );
  }).pipe(Effect.provide(serviceLayer)),
);

it.effect("enqueueing to an archived or missing bot is rejected", () =>
  Effect.gen(function* () {
    const service = yield* BotService.BotService;
    const bot = (yield* service.create(yield* decodeCreate({ name: "A", projectId }))).bot;
    yield* service.update(yield* decodeUpdate({ id: bot.id, archived: true }));

    const archivedExit = yield* Effect.exit(enqueue(service, bot.id, "work"));
    assert.isTrue(Exit.isFailure(archivedExit));

    const missingExit = yield* Effect.exit(enqueue(service, "bot:missing", "work"));
    assert.isTrue(Exit.isFailure(missingExit));
  }).pipe(Effect.provide(serviceLayer)),
);

it.effect("replies answer only a waiting task of the same bot, one live answer at a time", () =>
  Effect.gen(function* () {
    const service = yield* BotService.BotService;
    const sql = yield* SqlClient.SqlClient;
    const bot = (yield* service.create(yield* decodeCreate({ name: "A", projectId }))).bot;
    const other = (yield* service.create(yield* decodeCreate({ name: "B", projectId }))).bot;

    const question = yield* enqueue(service, bot.id, "question work");
    // The dispatcher's own terminal shape, seeded directly: done + needs_input waits for input.
    yield* sql`UPDATE bot_tasks SET status = 'done', outcome = 'needs_input', completed_at = '2026-01-01T00:00:00.000Z' WHERE task_id = ${question.task.id}`;

    const enqueueInput = (input: Record<string, unknown>) =>
      decodeEnqueue(input).pipe(
        Effect.flatMap(service.enqueueTask),
        Effect.provide(enqueueCallerDependencies),
      );

    // An unrelated chat never counts as an answer.
    const chat = yield* enqueueInput({ botId: bot.id, prompt: "unrelated", kind: "chat" });
    assert.strictEqual(chat.task.replyToTaskId, undefined);

    // A chat reply is rejected: only tracked tasks answer.
    const chatReplyExit = yield* Effect.exit(
      enqueueInput({
        botId: bot.id,
        prompt: "chat answer",
        kind: "chat",
        replyToTaskId: question.task.id,
      }),
    );
    assert.isTrue(Exit.isFailure(chatReplyExit));

    // Another bot cannot answer this bot's question.
    const crossBotExit = yield* Effect.exit(
      enqueueInput({ botId: other.id, prompt: "wrong bot", replyToTaskId: question.task.id }),
    );
    assert.isTrue(Exit.isFailure(crossBotExit));

    const answer = yield* enqueueInput({
      botId: bot.id,
      prompt: "the answer",
      replyToTaskId: question.task.id,
    });
    assert.strictEqual(answer.task.replyToTaskId, question.task.id);

    // The unique index holds exactly one live answer per question.
    const duplicateExit = yield* Effect.exit(
      enqueueInput({ botId: bot.id, prompt: "second answer", replyToTaskId: question.task.id }),
    );
    assert.isTrue(Exit.isFailure(duplicateExit));

    // Cancelling the answer reopens the question.
    yield* service.cancelTask({ id: answer.task.id });
    const resubmitted = yield* enqueueInput({
      botId: bot.id,
      prompt: "resubmitted answer",
      replyToTaskId: question.task.id,
    });
    assert.strictEqual(resubmitted.task.replyToTaskId, question.task.id);

    // A finished task that is not waiting rejects answers too.
    const plain = yield* enqueue(service, bot.id, "plain work");
    const plainExit = yield* Effect.exit(
      enqueueInput({ botId: bot.id, prompt: "late answer", replyToTaskId: plain.task.id }),
    );
    assert.isTrue(Exit.isFailure(plainExit));
  }).pipe(Effect.provide(serviceLayer)),
);

it.effect("an enqueued task pins the bot's model selection at enqueue time", () =>
  Effect.gen(function* () {
    const service = yield* BotService.BotService;
    const bot = (yield* service.create(
      yield* decodeCreate({
        name: "A",
        projectId,
        modelSelection: {
          instanceId: "codex",
          model: "gpt-5",
          poolId: "code",
          chainId: "review",
          chainHopIndex: 0,
        },
      }),
    )).bot;
    const enqueued = yield* enqueue(service, bot.id, "pinned work");
    assert.strictEqual(enqueued.task.modelSelection?.poolId, "code");
    assert.strictEqual(enqueued.task.modelSelection?.chainId, "review");
    assert.strictEqual(enqueued.task.modelSelection?.model, "gpt-5");
    // Resetting the bot to automatic later must not rewrite the queued task's snapshot.
    yield* service.update(yield* decodeUpdate({ id: bot.id, modelSelection: null }));
    const listed = (yield* service.listTasks({ botId: bot.id })).tasks[0];
    assert.strictEqual(listed?.modelSelection?.poolId, "code");
    const fresh = yield* enqueue(service, bot.id, "after reset");
    assert.strictEqual(fresh.task.modelSelection, null);
  }).pipe(Effect.provide(serviceLayer)),
);

it.effect("the first bot of a project becomes its master and later hires join as teammates", () =>
  Effect.gen(function* () {
    const service = yield* BotService.BotService;
    const first = (yield* service.create(yield* decodeCreate({ name: "First", projectId }))).bot;
    assert.strictEqual(first.role, "master");
    const second = (yield* service.create(yield* decodeCreate({ name: "Second", projectId }))).bot;
    assert.strictEqual(second.role, "teammate");
    // Another project hires its own master.
    const elsewhere = (yield* service.create(
      yield* decodeCreate({ name: "Elsewhere", projectId: ProjectId.make("project:other") }),
    )).bot;
    assert.strictEqual(elsewhere.role, "master");
    // An explicit role on create wins over the project default.
    const hired = (yield* service.create(
      yield* decodeCreate({
        name: "Hired master",
        projectId: ProjectId.make("project:hired"),
        role: "teammate",
      }),
    )).bot;
    assert.strictEqual(hired.role, "teammate");
    // That project still has nobody to lead it, so the seat goes to the next bot.
    const captain = (yield* service.create(
      yield* decodeCreate({ name: "Captain", projectId: ProjectId.make("project:hired") }),
    )).bot;
    assert.strictEqual(captain.role, "master");
    // Nobody picked their faces, and they still look different from each other.
    const faces = new Set([first, second, elsewhere, hired, captain].map((bot) => bot.avatarHue));
    assert.strictEqual(faces.size, 5);
  }).pipe(Effect.provide(serviceLayer)),
);

it.effect("one chief stands over every project, and only captains reach back up to it", () =>
  Effect.gen(function* () {
    const service = yield* BotService.BotService;
    const hire = (name: string, input: Record<string, unknown> = {}) =>
      decodeCreate({ name, projectId, ...input }).pipe(
        Effect.flatMap(service.create),
        Effect.map(({ bot }) => bot),
      );
    const first = yield* hire("First chief", { role: "chief" });
    assert.strictEqual(first.projectId, "project:scratch");
    // The chief leads no project, so the first bot beside it still becomes that project's captain.
    assert.strictEqual((yield* hire("Notes", { projectId: "project:scratch" })).role, "master");

    const chief = yield* hire("Chief", { role: "chief" });
    const roleOf = (id: string) =>
      Effect.map(service.list(), ({ bots }) => bots.find((bot) => bot.id === id)?.role);
    assert.strictEqual(yield* roleOf(first.id), "teammate");
    yield* service.update(yield* decodeUpdate({ id: chief.id, archived: true }));
    const second = yield* hire("Second chief", { role: "chief" });
    // The seat is taken when it comes back, so it steps down instead of failing on the index.
    yield* service.update(yield* decodeUpdate({ id: chief.id, archived: false }));
    assert.strictEqual(yield* roleOf(chief.id), "teammate");

    const captain = yield* hire("Captain");
    const helper = yield* hire("Helper");
    const elsewhere = yield* hire("Elsewhere", { projectId: "project:other" });
    const handOver = Effect.fn(function* (from: Bot, to: Bot) {
      const { task } = yield* enqueue(service, from.id, "coordinate");
      return yield* Effect.exit(
        service.delegateTask({
          targetBotId: to.id,
          prompt: "do a part",
          kind: "task",
          sourceBotId: from.id,
          sourceTaskId: task.id,
        }),
      );
    });
    assert.isTrue(Exit.isSuccess(yield* handOver(second, elsewhere)));
    assert.isTrue(Exit.isSuccess(yield* handOver(second, helper)));
    assert.isTrue(Exit.isSuccess(yield* handOver(captain, second)));
    assert.isTrue(Exit.isFailure(yield* handOver(helper, second)));
    assert.isTrue(Exit.isFailure(yield* handOver(captain, elsewhere)));
  }).pipe(Effect.provide(serviceLayer)),
);

it.effect("a bot asks for new bots, and hears the owner's answer in the work it asked for", () =>
  Effect.gen(function* () {
    const service = yield* BotService.BotService;
    const sql = yield* SqlClient.SqlClient;
    const captain = (yield* service.create(yield* decodeCreate({ name: "Captain", projectId })))
      .bot;
    const { task } = yield* enqueue(service, captain.id, "build the checkout");
    yield* sql`UPDATE bot_tasks SET delegated_by_task_id = 'task:chief' WHERE task_id = ${task.id}`;
    const ask = (name: string) =>
      service.requestHire({
        botId: captain.id,
        hire: { name, purpose: "Draws", projectId, modelSelection: null, forTaskId: task.id },
        reason: "Every page needs one.",
      });
    const pending = sql<{ readonly suggestion_id: string; readonly title: string }>`
      SELECT suggestion_id, title FROM bot_suggestions WHERE status = 'pending' ORDER BY title
    `;
    yield* ask("Designer");
    yield* ask("Designer");
    yield* ask("Tester");
    assert.isTrue(Exit.isFailure(yield* Effect.exit(ask("Writer"))));
    const [designer, tester] = yield* pending;
    assert.deepStrictEqual([designer?.title, tester?.title], ["Designer", "Tester"]);

    yield* service.decideSuggestion("started", {
      id: BotSuggestionId.make(designer!.suggestion_id),
      message: "응, 추가해.",
    });
    yield* service.decideSuggestion("dismissed", {
      id: BotSuggestionId.make(tester!.suggestion_id),
      message: "지금은 말고.",
    });
    assert.deepStrictEqual(
      (yield* service.list()).bots.map((bot) => [bot.name, bot.role]).toSorted(),
      [
        ["Captain", "master"],
        ["Designer", "teammate"],
      ],
    );
    // Both answers belong to the work the chief assigned, so its result still reaches the chief.
    assert.deepStrictEqual(
      (yield* service.listTasks({ botId: captain.id })).tasks
        .slice(1)
        .map((row) => [row.prompt, row.continuesTaskId]),
      [
        ["응, 추가해.", task.id],
        ["지금은 말고.", task.id],
      ],
    );

    // The owner may answer in words, and the captain then adds the bot without the card.
    yield* ask("Writer");
    yield* service.create(yield* decodeCreate({ name: "Writer", projectId }));
    assert.deepStrictEqual(yield* pending, []);
    assert.strictEqual(
      (yield* service.list()).bots.filter((bot) => bot.name === "Writer").length,
      1,
    );
    assert.strictEqual(
      (yield* service.listTasks({ botId: captain.id })).tasks.at(-1)?.continuesTaskId,
      task.id,
    );
  }).pipe(Effect.provide(serviceLayer)),
);

it.effect("promoting a teammate hands the project over in the same write", () =>
  Effect.gen(function* () {
    const service = yield* BotService.BotService;
    const first = (yield* service.create(yield* decodeCreate({ name: "First", projectId }))).bot;
    const second = (yield* service.create(yield* decodeCreate({ name: "Second", projectId }))).bot;
    assert.strictEqual(first.role, "master");

    const promoted = yield* service.update(yield* decodeUpdate({ id: second.id, role: "master" }));
    assert.strictEqual(promoted.bot.role, "master");

    const roster = yield* service.list();
    // The sitting master stepped down in the same transaction; exactly one master remains.
    assert.strictEqual(roster.bots.find((bot) => bot.id === first.id)?.role, "teammate");
    assert.strictEqual(
      roster.bots.filter(
        (bot) => bot.projectId === projectId && bot.role === "master" && bot.archivedAt === null,
      ).length,
      1,
    );

    // Demoting the master is explicit and allowed; the project simply has no master for now.
    const demoted = yield* service.update(yield* decodeUpdate({ id: second.id, role: "teammate" }));
    assert.strictEqual(demoted.bot.role, "teammate");
  }).pipe(Effect.provide(serviceLayer)),
);

it.effect("unarchiving a former master steps down while another master is active", () =>
  Effect.gen(function* () {
    const service = yield* BotService.BotService;
    const first = (yield* service.create(yield* decodeCreate({ name: "First", projectId }))).bot;
    const second = (yield* service.create(yield* decodeCreate({ name: "Second", projectId }))).bot;

    // First steps away still holding the master role; second takes the project over.
    const away = yield* service.update(yield* decodeUpdate({ id: first.id, archived: true }));
    assert.deepStrictEqual([away.alsoMoved?.id, away.alsoMoved?.role], [second.id, "master"]);

    // The return must not dead-end behind an error the UI cannot resolve: first comes back as
    // a teammate, and exactly one master remains.
    const returning = yield* service.update(yield* decodeUpdate({ id: first.id, archived: false }));
    assert.strictEqual(returning.bot.archivedAt, null);
    assert.strictEqual(returning.bot.role, "teammate");
    const roster = yield* service.list();
    assert.strictEqual(
      roster.bots.filter(
        (bot) => bot.projectId === projectId && bot.role === "master" && bot.archivedAt === null,
      ).length,
      1,
    );

    // Uncontested, the archived master keeps its role — archiving alone does not vacate it.
    yield* service.update(yield* decodeUpdate({ id: first.id, archived: true }));
    yield* service.update(yield* decodeUpdate({ id: second.id, archived: true }));
    const uncontested = yield* service.update(
      yield* decodeUpdate({ id: second.id, archived: false }),
    );
    assert.strictEqual(uncontested.bot.role, "master");

    // An explicit handover while unarchiving still wins over the sitting master.
    yield* service.update(yield* decodeUpdate({ id: first.id, archived: false, role: "master" }));
    const secondRoster = yield* service.list();
    assert.strictEqual(secondRoster.bots.find((bot) => bot.id === first.id)?.role, "master");
    assert.strictEqual(secondRoster.bots.find((bot) => bot.id === second.id)?.role, "teammate");
  }).pipe(Effect.provide(serviceLayer)),
);

it.effect("whoever loses a place to a bot gets the one it leaves, and no team stays unled", () =>
  Effect.gen(function* () {
    const service = yield* BotService.BotService;
    const hire = (name: string, input: Record<string, unknown> = {}) =>
      decodeCreate({ name, projectId, ...input }).pipe(
        Effect.flatMap(service.create),
        Effect.map(({ bot }) => bot),
        Effect.tap(() => TestClock.adjust("1 minute")),
      );
    const move = (bot: Bot, place: Record<string, unknown>) =>
      decodeUpdate({ id: bot.id, ...place }).pipe(Effect.flatMap(service.update));
    const places = Effect.map(service.list(), ({ bots }) =>
      Object.fromEntries(bots.map((bot) => [bot.name, `${bot.role} in ${bot.projectId}`])),
    );
    const chief = yield* hire("Chief", { role: "chief" });
    const lead = yield* hire("Lead");
    const painter = yield* hire("Painter");
    const tester = yield* hire("Tester");
    yield* hire("Clerk", { projectId: "project:admin" });
    const before = yield* places;

    const raised = yield* move(lead, { role: "chief" });
    assert.strictEqual(raised.alsoMoved?.id, chief.id);
    assert.deepStrictEqual(yield* places, {
      ...before,
      Lead: "chief in project:scratch",
      Chief: "master in project:test",
    });
    yield* move(chief, { role: "chief" });
    assert.deepStrictEqual(yield* places, before);

    // Told only where to go, it pushes nobody out there, and the team it led gets a new captain.
    const sent = yield* move(lead, { projectId: "project:admin" });
    assert.strictEqual(sent.alsoMoved?.id, painter.id);
    assert.deepStrictEqual(yield* places, {
      ...before,
      Lead: "teammate in project:admin",
      Painter: "master in project:test",
    });
    const alone = yield* move(tester, { projectId: "project:new" });
    assert.strictEqual(alone.bot.role, "master");
    assert.isUndefined(alone.alsoMoved);
  }).pipe(Effect.provide(serviceLayer)),
);

it.effect("a bot leaves its project once nothing there waits for it", () =>
  Effect.gen(function* () {
    const service = yield* BotService.BotService;
    const sql = yield* SqlClient.SqlClient;
    const hire = (name: string, input: Record<string, unknown> = {}) =>
      decodeCreate({ name, projectId, ...input }).pipe(
        Effect.flatMap(service.create),
        Effect.map(({ bot }) => bot),
      );
    const move = (bot: Bot, place: Record<string, unknown>) =>
      decodeUpdate({ id: bot.id, ...place }).pipe(Effect.orDie, Effect.flatMap(service.update));
    const refusal = (bot: Bot, place: Record<string, unknown>) =>
      Effect.map(Effect.flip(move(bot, place)), ({ botId, reason }) => ({ botId, reason }));
    const chief = yield* hire("Chief", { role: "chief" });
    const lead = yield* hire("Lead");
    const painter = yield* hire("Painter");
    const { task } = yield* enqueue(service, lead.id, "rebuild the page");
    const elsewhere = { projectId: "project:admin" };
    assert.deepStrictEqual(yield* refusal(lead, elsewhere), { botId: lead.id, reason: "busy" });
    // To trade places the master would have to take over a project, and this one in the middle.
    assert.deepStrictEqual(yield* refusal(chief, { role: "master", projectId }), {
      botId: lead.id,
      reason: "busy",
    });

    yield* service.delegateTask({
      targetBotId: painter.id,
      prompt: "draw the header",
      kind: "task",
      sourceBotId: lead.id,
      sourceTaskId: task.id,
    });
    yield* sql`UPDATE bot_tasks SET status = 'done' WHERE task_id = ${task.id}`;
    assert.deepStrictEqual(yield* refusal(lead, elsewhere), { botId: lead.id, reason: "busy" });
    // Within the project everything stays where it is, so places there change at any time.
    yield* move(painter, { role: "master" });
    yield* move(lead, { role: "master" });

    // Archived, the painter starts nothing any more, so nobody waits for it.
    yield* move(painter, { archived: true });
    assert.strictEqual((yield* move(lead, elsewhere)).bot.projectId, "project:admin");

    // A swarm goes on in the project it began in, and everyone who is part of it with it.
    const tester = yield* hire("Tester", elsewhere);
    yield* sql`
      INSERT INTO live_swarms (swarm_id, bot_id, status, payload_json, created_at)
      VALUES ('swarm-1', ${lead.id}, 'running', '{}', '2026-01-01T00:00:00.000Z')
    `;
    yield* sql`
      INSERT INTO live_swarm_rows (swarm_id, kind, row_id, payload_json)
      VALUES ('swarm-1', 'member', 'tester', json_object('state', 'working', 'botId', ${tester.id}))
    `;
    for (const { id: botId } of [lead, tester]) {
      const error = yield* Effect.flip(service.update({ id: botId, projectId }));
      assert.deepStrictEqual(
        { botId: error.botId, reason: error.reason },
        { botId, reason: "busy" },
      );
    }
    yield* sql`UPDATE live_swarms SET status = 'stopped'`;
    assert.strictEqual((yield* move(tester, { projectId })).bot.projectId, projectId);
  }).pipe(Effect.provide(serviceLayer)),
);

it.effect("a delegated task carries its lineage, pins the target model, and replays its key", () =>
  Effect.gen(function* () {
    const service = yield* BotService.BotService;
    const master = (yield* service.create(yield* decodeCreate({ name: "Master", projectId }))).bot;
    const worker = (yield* service.create(
      yield* decodeCreate({
        name: "Worker",
        projectId,
        modelSelection: { instanceId: "codex", model: "gpt-5" },
      }),
    )).bot;
    const source = yield* enqueue(service, master.id, "coordinate the factory");

    const delegated = yield* service.delegateTask({
      targetBotId: worker.id,
      prompt: "implement the login page",
      kind: "task",
      sourceBotId: master.id,
      sourceTaskId: source.task.id,
      clientRequestId: "delegation-1",
    });
    assert.strictEqual(delegated.replayed, false);
    assert.strictEqual(delegated.task.delegatedByTaskId, source.task.id);
    assert.strictEqual(delegated.task.botId, worker.id);
    assert.strictEqual(delegated.task.ordinal, 1);
    // The stored prompt is exactly what the delegator wrote: provenance is framed at render
    // time, so the owner never reads machinery text in the conversation.
    assert.strictEqual(delegated.task.prompt, "implement the login page");
    // The target's own execution target is frozen at enqueue, not the master's.
    assert.strictEqual(delegated.task.modelSelection?.model, "gpt-5");

    // A retried call with the same key returns the queued work instead of duplicating it.
    const replay = yield* service.delegateTask({
      targetBotId: worker.id,
      prompt: "implement the login page",
      kind: "task",
      sourceBotId: master.id,
      sourceTaskId: source.task.id,
      clientRequestId: "delegation-1",
    });
    assert.strictEqual(replay.replayed, true);
    assert.strictEqual(replay.task.id, delegated.task.id);
    assert.strictEqual((yield* service.listTasks({ botId: worker.id })).tasks.length, 1);

    // Without a key every call is new work.
    const unkeyed = yield* service.delegateTask({
      targetBotId: worker.id,
      prompt: "implement the login page",
      kind: "task",
      sourceBotId: master.id,
      sourceTaskId: source.task.id,
    });
    assert.strictEqual(unkeyed.task.ordinal, 2);

    // Self-delegation and archived targets are refused.
    const selfExit = yield* Effect.exit(
      service.delegateTask({
        targetBotId: master.id,
        prompt: "loop",
        kind: "task",
        sourceBotId: master.id,
        sourceTaskId: source.task.id,
      }),
    );
    assert.isTrue(Exit.isFailure(selfExit));
    yield* service.update(yield* decodeUpdate({ id: worker.id, archived: true }));
    const archivedExit = yield* Effect.exit(
      service.delegateTask({
        targetBotId: worker.id,
        prompt: "to the archive",
        kind: "task",
        sourceBotId: master.id,
        sourceTaskId: source.task.id,
      }),
    );
    assert.isTrue(Exit.isFailure(archivedExit));
  }).pipe(Effect.provide(serviceLayer)),
);

// File tests write real files, so they get their own state directory rather than the shared mock's.
const fileCallerDependencies = (baseDir: string) =>
  Layer.mergeAll(
    NodeServices.layer,
    Layer.mock(ServerConfig.ServerConfig)({
      baseDir,
      attachmentsDir: baseDir,
    } as never),
  );

const makeBotFilesHome = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const service = yield* BotService.BotService;
  const baseDir = yield* fs.makeTempDirectory({ prefix: "stego-botfiles" }).pipe(Effect.orDie);
  const bot = (yield* service.create(
    yield* decodeCreate({
      name: "Archivist",
      purpose: "Keeps the notes.",
      projectId,
      modelSelection: { instanceId: "codex", model: "gpt-5" },
    }),
  )).bot;
  return { fs, service, baseDir, bot, provide: Effect.provide(fileCallerDependencies(baseDir)) };
});

it.effect("reading a never-run bot's file seeds its home with the starter document", () =>
  Effect.gen(function* () {
    const { fs, service, baseDir, bot, provide } = yield* makeBotFilesHome;

    const read = yield* service.readFile({ id: bot.id, file: "soul" }).pipe(provide);
    assert.strictEqual(read.content, `# Archivist\n\nKeeps the notes.\n`);

    const memory = yield* service.readFile({ id: bot.id, file: "memory" }).pipe(provide);
    assert.strictEqual(memory.content, "# MEMORY.md\n\n");
    assert.isTrue(
      yield* fs.exists(`${baseDir}/bots/${bot.id.replaceAll(":", "-")}/SOUL.md`).pipe(Effect.orDie),
    );
  }).pipe(Effect.provide(Layer.mergeAll(serviceLayer, NodeServices.layer))),
);

it.effect("deleting a captain ends its work, hands its team over and leaves no home behind", () =>
  Effect.gen(function* () {
    const { fs, service, baseDir, bot: captain, provide } = yield* makeBotFilesHome;
    const sql = yield* SqlClient.SqlClient;
    const home = `${baseDir}/bots/${captain.id.replaceAll(":", "-")}`;
    const painter = (yield* service.create(yield* decodeCreate({ name: "Painter", projectId })))
      .bot;
    yield* service.readFile({ id: captain.id, file: "soul" }).pipe(provide);
    const { task: running } = yield* enqueue(service, captain.id, "rebuild the page");
    yield* enqueue(service, captain.id, "then the footer");
    yield* sql`UPDATE bot_tasks SET status = 'active' WHERE task_id = ${running.id}`;
    const { task: handedOn } = yield* service.delegateTask({
      targetBotId: painter.id,
      prompt: "draw the header",
      kind: "task",
      sourceBotId: captain.id,
      sourceTaskId: running.id,
    });

    const swarm = sql`
      INSERT INTO live_swarms (swarm_id, bot_id, status, payload_json, created_at)
      VALUES ('swarm-1', ${captain.id}, 'running', '{}', '2026-01-01T00:00:00.000Z')
    `;
    yield* swarm;
    const before = yield* service.list();
    const refused = yield* service.delete({ id: captain.id }).pipe(provide, Effect.flip);
    assert.strictEqual(refused.reason, "busy");
    assert.deepStrictEqual(yield* service.list(), before);
    assert.isTrue(yield* fs.exists(home).pipe(Effect.orDie));
    yield* sql`UPDATE live_swarms SET status = 'stopped'`;

    const deleted = yield* service.delete({ id: captain.id }).pipe(provide);
    assert.deepStrictEqual(
      [deleted.alsoMoved?.id, deleted.alsoMoved?.role],
      [painter.id, "master"],
    );
    assert.deepStrictEqual(
      (yield* service.list()).bots.map((bot) => bot.id),
      [painter.id],
    );
    // What the painter still works on names the captain's task, so that one row stays.
    assert.deepStrictEqual(
      (yield* service.listTasks({})).tasks.map((task) => [task.id, task.status]).toSorted(),
      [
        [handedOn.id, "queued"],
        [running.id, "cancelled"],
      ].toSorted(),
    );

    const afterwards = yield* Effect.all([
      Effect.flip(service.update({ id: captain.id, name: "Back again" })),
      Effect.flip(enqueue(service, captain.id, "one more thing")),
      Effect.flip(service.readFile({ id: captain.id, file: "memory" }).pipe(provide)),
      Effect.flip(service.delete({ id: captain.id }).pipe(provide)),
    ]);
    assert.deepStrictEqual(
      afterwards.map((error) => error.message),
      Array.from(afterwards, () => "Bot not found."),
    );
    assert.isFalse(yield* fs.exists(home).pipe(Effect.orDie));
  }).pipe(Effect.provide(Layer.mergeAll(serviceLayer, NodeServices.layer))),
);

it.effect("a write round-trips and a stale base is refused instead of losing either side", () =>
  Effect.gen(function* () {
    const { service, bot, provide } = yield* makeBotFilesHome;

    const seeded = yield* service.readFile({ id: bot.id, file: "memory" }).pipe(provide);
    const written = yield* service
      .writeFile({
        id: bot.id,
        file: "memory",
        content: "# MEMORY.md\n\n- Owners prefer concise reports.\n",
        baseContent: seeded.content,
      })
      .pipe(provide);
    assert.strictEqual(written.conflict, false);
    const reread = yield* service.readFile({ id: bot.id, file: "memory" }).pipe(provide);
    assert.strictEqual(reread.content, "# MEMORY.md\n\n- Owners prefer concise reports.\n");

    // The bot appended a lesson underneath the open editor; the stale save must not erase it.
    const conflicted = yield* service
      .writeFile({
        id: bot.id,
        file: "memory",
        content: "# MEMORY.md\n\n- Editor draft without the lesson.\n",
        baseContent: seeded.content,
      })
      .pipe(provide);
    assert.strictEqual(conflicted.conflict, true);
    const afterConflict = yield* service.readFile({ id: bot.id, file: "memory" }).pipe(provide);
    assert.strictEqual(afterConflict.content, "# MEMORY.md\n\n- Owners prefer concise reports.\n");

    // The owner's explicit overwrite still wins when they choose it: no base means force.
    const forced = yield* service
      .writeFile({
        id: bot.id,
        file: "memory",
        content: "# MEMORY.md\n\n- Editor draft without the lesson.\n",
      })
      .pipe(provide);
    assert.strictEqual(forced.conflict, false);
  }).pipe(Effect.provide(Layer.mergeAll(serviceLayer, NodeServices.layer))),
);

it.effect(
  "swarmRoutes round-trip through create, list, update, and reject duplicate route ids",
  () =>
    Effect.gen(function* () {
      const service = yield* BotService.BotService;
      const sql = yield* SqlClient.SqlClient;

      const claudeRoute = {
        id: "deep",
        label: "Deep reasoning",
        description: "Architecture and difficult refactors",
        modelSelection: {
          instanceId: ProviderInstanceId.make("claudeAgent"),
          model: "claude-opus-4-6",
          options: [{ id: "reasoning", value: "high" }],
          poolId: ProviderPoolId.make("claude-opus-pool"),
          chainId: ProviderFailoverChainId.make("deep-chain"),
          chainHopIndex: 0,
        },
      } satisfies BotSwarmRoute;
      const codexRoute = {
        id: "backend",
        label: "Backend pool",
        modelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.4",
          poolId: ProviderPoolId.make("codex-pool"),
        },
      } satisfies BotSwarmRoute;

      const created = yield* service.create(
        yield* decodeCreate({
          name: "Orchestrator",
          projectId,
          modelSelection: {
            instanceId: "antigravity",
            model: "gemini-3.5-pro",
            poolId: "antigravity-neon",
          },
          swarmRoutes: [claudeRoute, codexRoute],
        }),
      );
      assert.deepStrictEqual(created.bot.swarmRoutes, [claudeRoute, codexRoute]);

      // Pre-upgrade bot payloads without `swarmRoutes` decode with an empty list.
      const legacyBot = Object.fromEntries(
        Object.entries(created.bot).filter(([key]) => key !== "swarmRoutes"),
      );
      const decodedLegacyBot = yield* decodeBot(legacyBot);
      assert.deepStrictEqual(decodedLegacyBot.swarmRoutes, []);

      const listed = yield* service.list();
      assert.deepStrictEqual(listed.bots[0]?.swarmRoutes, [claudeRoute, codexRoute]);

      // Unrelated updates preserve stored swarmRoutes untouched.
      const renamed = yield* service.update(
        yield* decodeUpdate({ id: created.bot.id, name: "Orchestrator v2" }),
      );
      assert.deepStrictEqual(renamed.bot.swarmRoutes, [claudeRoute, codexRoute]);

      // Replacing swarmRoutes persists through list, and an empty array clears them.
      const updated = yield* service.update(
        yield* decodeUpdate({ id: created.bot.id, swarmRoutes: [codexRoute] }),
      );
      assert.deepStrictEqual(updated.bot.swarmRoutes, [codexRoute]);
      assert.deepStrictEqual((yield* service.list()).bots[0]?.swarmRoutes, [codexRoute]);

      // Duplicate route ids are refused on both create and update.
      const duplicateCreateExit = yield* Effect.exit(
        service.create(
          yield* decodeCreate({
            name: "Duplicate routes",
            projectId,
            swarmRoutes: [claudeRoute, { ...codexRoute, id: "deep" }],
          }),
        ),
      );
      assert.isTrue(Exit.isFailure(duplicateCreateExit));

      const duplicateUpdateExit = yield* Effect.exit(
        service.update(
          yield* decodeUpdate({
            id: created.bot.id,
            swarmRoutes: [codexRoute, { ...claudeRoute, id: "backend" }],
          }),
        ),
      );
      assert.isTrue(Exit.isFailure(duplicateUpdateExit));

      // Stored rows stay untouched after a rejected update.
      assert.deepStrictEqual((yield* service.list()).bots[0]?.swarmRoutes, [codexRoute]);

      const cleared = yield* service.update(
        yield* decodeUpdate({ id: created.bot.id, swarmRoutes: [] }),
      );
      assert.deepStrictEqual(cleared.bot.swarmRoutes, []);
      assert.deepStrictEqual((yield* service.list()).bots[0]?.swarmRoutes, []);

      // Hand-edited legacy rows with duplicate route ids normalize safely on read, keeping first entry.
      const rawDuplicateJson = JSON.stringify([
        claudeRoute,
        { ...codexRoute, id: "deep", label: "Shadowed duplicate" },
      ]);
      yield* sql`
      UPDATE bots SET swarm_routes_json = ${rawDuplicateJson} WHERE bot_id = ${created.bot.id}
    `;
      const normalized = (yield* service.list()).bots.find((entry) => entry.id === created.bot.id);
      assert.deepStrictEqual(normalized?.swarmRoutes, [claudeRoute]);
    }).pipe(Effect.provide(serviceLayer)),
);
