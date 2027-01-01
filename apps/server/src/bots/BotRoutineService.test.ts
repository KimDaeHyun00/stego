import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { BotTaskId, ProjectId, type BotRoutineUpsertInput } from "@stego-dev/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerConfig from "../config.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as BotDispatcher from "./BotDispatcher.ts";
import * as BotChangeEvents from "./BotChangeEvents.ts";
import * as BotKnowledge from "./BotKnowledge.ts";
import * as BotService from "./BotService.ts";
import * as BotRoutineService from "./BotRoutineService.ts";

const persistenceLayer = SqlitePersistence.layerMemory;
const dependencies = Layer.mergeAll(
  NodeCrypto.layer,
  NodeServices.layer,
  persistenceLayer,
  Layer.mock(ServerConfig.ServerConfig)({
    baseDir: "/tmp/stego-bot-routine-test",
    attachmentsDir: "/tmp/stego-bot-routine-test",
  } as never),
  Layer.mock(DocumentText.DocumentText)({
    // @effect-diagnostics-next-line effectSucceedWithUndefined:off - matches the service's `string | undefined` ensure signature.
    ensure: () => Effect.succeed(undefined),
  }),
  Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
    namedProjectsRoot: "/projects",
    ensureScratchProject: Effect.succeed({ projectId: ProjectId.make("project:scratch") }),
  }),
  Layer.mock(BotKnowledge.BotKnowledge)({ reseed: () => Effect.void }),
  Layer.mock(BotDispatcher.BotDispatcher)({
    wake: () => Effect.void,
  }),
  Layer.mock(Scheduler.Scheduler)({
    register: () => Effect.void,
  }),
  BotChangeEvents.layer,
);
// The routine layer reads BotService at construction, so it is provided the built bot layer,
// not just the shared dependencies.
const botServiceLayer = BotService.layer.pipe(Layer.provide(dependencies));
const serviceLayer = Layer.mergeAll(
  botServiceLayer,
  BotRoutineService.layer.pipe(Layer.provide(Layer.mergeAll(dependencies, botServiceLayer))),
  persistenceLayer,
);

const projectId = ProjectId.make("project:test");

const createBot = Effect.flatMap(BotService.BotService, (service) =>
  service.create({ name: "Ada", projectId }),
);

const createRoutine = (
  service: BotRoutineService.BotRoutineService["Service"],
  botId: Parameters<BotRoutineService.BotRoutineService["Service"]["upsert"]>[0]["botId"],
  schedule: Parameters<BotRoutineService.BotRoutineService["Service"]["upsert"]>[0]["schedule"],
) =>
  service.upsert({
    botId,
    name: "Morning brief",
    instruction: "Summarize what changed overnight.",
    enabled: true,
    schedule,
  });

const PAST_DUE = "2020-01-01T00:00:00.000Z";

// it.effect starts the test clock at the epoch, where 2020 is the future; pin a modern instant
// so "past" and "next run" mean what they mean on the wall clock.
const pinClock = TestClock.setTime(Date.parse("2026-06-01T08:00:00.000Z"));

// Routine fires enqueue into bot_tasks, whose attachment machinery types need the platform
// services the RPC layer normally provides; attachment-free fires never dereference them, but
// the test supplies the same mocks the service itself runs against.
const fireCallerDependencies = Layer.mergeAll(
  NodeServices.layer,
  Layer.mock(ServerConfig.ServerConfig)({
    baseDir: "/tmp/stego-bot-routine-test",
    attachmentsDir: "/tmp/stego-bot-routine-test",
  } as never),
  Layer.mock(DocumentText.DocumentText)({
    // @effect-diagnostics-next-line effectSucceedWithUndefined:off - matches the service's `string | undefined` ensure signature.
    ensure: () => Effect.succeed(undefined),
  }),
);
const runDue = (service: BotRoutineService.BotRoutineService["Service"]) =>
  service.runDueRoutines().pipe(Effect.provide(fireCallerDependencies));

it.effect("a created routine round-trips with a computed next run", () =>
  Effect.gen(function* () {
    yield* pinClock;
    const bot = (yield* createBot).bot;
    const service = yield* BotRoutineService.BotRoutineService;
    const result = yield* createRoutine(service, bot.id, {
      type: "fixed_time",
      timeOfDay: "09:00",
    });
    const routine = result.routine;
    assert.strictEqual(routine.name, "Morning brief");
    assert.strictEqual(routine.enabled, true);
    assert.strictEqual(routine.runCount, 0);
    assert.strictEqual(routine.lastRunStatus, "never");
    // Enabled fixed-time routines always have a slot ahead of them.
    assert.isNotNull(routine.nextRunAt);
  }).pipe(Effect.provide(serviceLayer)),
);

it.effect("editing only the name keeps the pending slot instead of pushing it out", () =>
  Effect.gen(function* () {
    yield* pinClock;
    const bot = (yield* createBot).bot;
    const service = yield* BotRoutineService.BotRoutineService;
    const created = yield* createRoutine(service, bot.id, {
      type: "fixed_time",
      timeOfDay: "09:00",
    });
    const renamed = yield* service.upsert({
      id: created.routine.id,
      botId: bot.id,
      name: "Evening brief",
      instruction: "Summarize what changed overnight.",
      enabled: true,
      schedule: { type: "fixed_time", timeOfDay: "09:00" },
    });
    assert.strictEqual(renamed.routine.nextRunAt, created.routine.nextRunAt);
  }).pipe(Effect.provide(serviceLayer)),
);

it.effect("an instruction stays a bot's words until the owner writes another", () =>
  Effect.gen(function* () {
    yield* pinClock;
    const bot = (yield* createBot).bot;
    const service = yield* BotRoutineService.BotRoutineService;
    const first = BotTaskId.make("task:first");
    const { routine } = yield* service.upsert(
      {
        botId: bot.id,
        name: "Build watch",
        instruction: "Tell when the build breaks.",
        enabled: true,
        schedule: { type: "interval", everyMs: 3_600_000 },
      },
      first,
    );
    assert.deepEqual([routine.writtenByBot, routine.changedInTaskId], [true, first]);
    const save = (change: Partial<BotRoutineUpsertInput>, changedIn?: BotTaskId) =>
      Effect.map(service.upsert({ ...routine, ...change }, changedIn), ({ routine }) => [
        routine.writtenByBot ?? false,
        routine.changedInTaskId,
      ]);
    assert.deepEqual(yield* save({ name: "Build" }), [true, first]);
    const instruction = "Tell when the build breaks or gets slow.";
    assert.deepEqual(yield* save({ instruction }), [false, first]);
    // Other times are not other words.
    const second = BotTaskId.make("task:second");
    const schedule = { type: "interval", everyMs: 7_200_000 } as const;
    assert.deepEqual(yield* save({ instruction, schedule }, second), [false, second]);
  }).pipe(Effect.provide(serviceLayer)),
);

it.effect("disabling clears the due instant and enabling recomputes it", () =>
  Effect.gen(function* () {
    yield* pinClock;
    const bot = (yield* createBot).bot;
    const service = yield* BotRoutineService.BotRoutineService;
    const created = yield* createRoutine(service, bot.id, { type: "interval", everyMs: 3_600_000 });
    const disabled = yield* service.setEnabled({ id: created.routine.id, enabled: false });
    assert.isNull(disabled.routine.nextRunAt);
    const enabled = yield* service.setEnabled({ id: created.routine.id, enabled: true });
    assert.isNotNull(enabled.routine.nextRunAt);
  }).pipe(Effect.provide(serviceLayer)),
);

it.effect("a due fire enqueues the instruction into the bot's own queue", () =>
  Effect.gen(function* () {
    yield* pinClock;
    const bot = (yield* createBot).bot;
    const service = yield* BotRoutineService.BotRoutineService;
    const bots = yield* BotService.BotService;
    const sql = yield* SqlClient.SqlClient;
    const created = yield* createRoutine(service, bot.id, { type: "interval", everyMs: 60_000 });
    // The first slot is a minute out; rewind the stored instant instead of racing the wall clock.
    yield* sql`UPDATE bot_routines SET next_run_at = ${PAST_DUE} WHERE routine_id = ${created.routine.id}`;
    yield* runDue(service);
    const tasks = yield* bots.listTasks({ botId: bot.id });
    assert.strictEqual(tasks.tasks.length, 1);
    assert.strictEqual(tasks.tasks[0]?.prompt, "Summarize what changed overnight.");
    assert.strictEqual(tasks.tasks[0]?.kind, "task");
    assert.strictEqual(tasks.tasks[0]?.routineId, created.routine.id);
    // The state assertions read through a fresh decode below; a second tick must not re-fire.
    yield* runDue(service);
    const rows = yield* sql<{
      readonly run_count: number;
      readonly last_run_status: string;
      readonly next_run_at: string | null;
    }>`SELECT run_count, last_run_status, next_run_at FROM bot_routines WHERE routine_id = ${created.routine.id}`;
    assert.strictEqual(rows[0]?.run_count, 1);
    assert.strictEqual(rows[0]?.last_run_status, "succeeded");
    // The next slot moved past the due instant, so a second immediate tick adds no work.
    assert.isNotNull(rows[0]?.next_run_at);
    assert.notStrictEqual(rows[0]?.next_run_at, PAST_DUE);
    const tasksAfter = yield* bots.listTasks({ botId: bot.id });
    assert.strictEqual(tasksAfter.tasks.length, 1);
  }).pipe(Effect.provide(serviceLayer)),
);

it.effect(
  "coalesces overlapping fires by routine through approval and resumes after cancellation",
  () =>
    Effect.gen(function* () {
      yield* pinClock;
      const bot = (yield* createBot).bot;
      const service = yield* BotRoutineService.BotRoutineService;
      const bots = yield* BotService.BotService;
      const sql = yield* SqlClient.SqlClient;
      const schedule = { type: "interval", everyMs: 60_000 } as const;
      const { routine } = yield* createRoutine(service, bot.id, schedule);
      const fire = service.runNow({ id: routine.id }).pipe(Effect.provide(fireCallerDependencies));
      const exits = yield* Effect.all([Effect.exit(fire), Effect.exit(fire)], { concurrency: 2 });
      assert.lengthOf(
        exits.filter((exit) => exit._tag === "Success"),
        1,
      );
      const [first] = (yield* bots.listTasks({})).tasks;
      yield* sql`UPDATE bot_tasks SET status = 'awaiting_approval' WHERE task_id = ${first!.id}`;
      yield* createRoutine(service, bot.id, schedule);
      yield* TestClock.adjust("1 minute");
      yield* runDue(service);
      assert.lengthOf((yield* bots.listTasks({})).tasks, 2);
      const [row] = yield* sql<{ run_count: number; next_run_at: string }>`
      SELECT run_count, next_run_at FROM bot_routines WHERE routine_id = ${routine.id}`;
      assert.strictEqual(row?.run_count, 0);
      assert.strictEqual(row?.next_run_at, "2026-06-01T08:02:00.000Z");
      yield* bots.rejectTask({ id: first!.id });
      yield* TestClock.adjust("1 minute");
      yield* runDue(service);
      assert.lengthOf((yield* bots.listTasks({})).tasks, 3);
    }).pipe(Effect.provide(serviceLayer)),
);

it.effect("an archived bot's due routine skips without failing or enqueueing", () =>
  Effect.gen(function* () {
    yield* pinClock;
    const bot = (yield* createBot).bot;
    const service = yield* BotRoutineService.BotRoutineService;
    const bots = yield* BotService.BotService;
    const sql = yield* SqlClient.SqlClient;
    const created = yield* createRoutine(service, bot.id, { type: "interval", everyMs: 60_000 });
    yield* bots.update({ id: bot.id, archived: true });
    yield* sql`UPDATE bot_routines SET next_run_at = ${PAST_DUE} WHERE routine_id = ${created.routine.id}`;
    yield* runDue(service);
    const tasks = yield* bots.listTasks({ botId: bot.id });
    assert.strictEqual(tasks.tasks.length, 0);
    const rows = yield* sql<{
      readonly run_count: number;
      readonly last_run_status: string;
      readonly next_run_at: string | null;
    }>`SELECT run_count, last_run_status, next_run_at FROM bot_routines WHERE routine_id = ${created.routine.id}`;
    // Archiving is the owner's off switch: the schedule advances silently, counting nothing.
    assert.strictEqual(rows[0]?.run_count, 0);
    assert.strictEqual(rows[0]?.last_run_status, "never");
    assert.notStrictEqual(rows[0]?.next_run_at, PAST_DUE);
  }).pipe(Effect.provide(serviceLayer)),
);

it.effect("a one-time routine in the past is refused", () =>
  Effect.gen(function* () {
    yield* pinClock;
    const bot = (yield* createBot).bot;
    const service = yield* BotRoutineService.BotRoutineService;
    const result = yield* service
      .upsert({
        botId: bot.id,
        name: "Too late",
        instruction: "This can never run.",
        enabled: true,
        schedule: { type: "once", runAt: "2020-01-01T09:00:00.000Z" },
      })
      .pipe(Effect.exit);
    assert.isTrue(result._tag === "Failure");
  }).pipe(Effect.provide(serviceLayer)),
);
