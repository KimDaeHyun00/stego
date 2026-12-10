import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  BotCreateInput,
  BotTaskEnqueueInput,
  BotUpdateInput,
  DEFAULT_BOT_PURPOSE,
  ProjectId,
} from "@stego-dev/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as BotDispatcher from "./BotDispatcher.ts";
import * as BotService from "./BotService.ts";

const dependencies = Layer.mergeAll(
  NodeCrypto.layer,
  SqlitePersistence.layerMemory,
  Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
    namedProjectsRoot: "/projects",
    ensureScratchProject: Effect.succeed({ projectId: ProjectId.make("project:scratch") }),
  }),
  Layer.mock(BotDispatcher.BotDispatcher)({
    wake: () => Effect.void,
  }),
);
const serviceLayer = BotService.layer.pipe(Layer.provide(dependencies));

const decodeCreate = Schema.decodeUnknownEffect(BotCreateInput);
const decodeUpdate = Schema.decodeUnknownEffect(BotUpdateInput);
const decodeEnqueue = Schema.decodeUnknownEffect(BotTaskEnqueueInput);

const projectId = ProjectId.make("project:test");

// Takes the id as a plain string because decoding brands it, as the transport would.
const enqueue = (service: BotService.BotService["Service"], botId: string, prompt: string) =>
  decodeEnqueue({ botId, prompt }).pipe(Effect.flatMap(service.enqueueTask));

it.effect("a created bot round-trips through list with its stored fields", () =>
  Effect.gen(function* () {
    const service = yield* BotService.BotService;
    const created = yield* service.create(
      yield* decodeCreate({
        name: "Ada",
        purpose: "  ",
        projectId,
        modelSelection: { instanceId: "codex", model: "gpt-5" },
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
    assert.isTrue(bot.avatarHue >= 0 && bot.avatarHue <= 359);
    assert.strictEqual(bot.modelSelection?.model, "gpt-5");

    const listed = yield* service.list();
    assert.deepStrictEqual(listed.bots, [bot]);

    const renamed = yield* service.update(
      yield* decodeUpdate({ id: bot.id, name: "Ada Lovelace", archived: true }),
    );
    assert.strictEqual(renamed.bot.name, "Ada Lovelace");
    assert.isNotNull(renamed.bot.archivedAt);
    // Untouched fields survive an edit, including the execution target.
    assert.strictEqual(renamed.bot.modelSelection?.model, "gpt-5");

    const unarchived = yield* service.update(yield* decodeUpdate({ id: bot.id, archived: false }));
    assert.strictEqual(unarchived.bot.archivedAt, null);
    assert.strictEqual((yield* service.list()).bots.length, 1);
  }).pipe(Effect.provide(serviceLayer)),
);

it.effect("a create without a project binds the scratch project", () =>
  Effect.gen(function* () {
    const service = yield* BotService.BotService;
    const created = yield* service.create(yield* decodeCreate({ name: "Scratch bot" }));
    assert.strictEqual(created.bot.projectId, ProjectId.make("project:scratch"));
    assert.strictEqual(created.bot.modelSelection, null);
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
