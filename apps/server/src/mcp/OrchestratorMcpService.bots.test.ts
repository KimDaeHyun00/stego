import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  type Bot,
  BotId,
  BotRoutineId,
  type BotTask,
  BotTaskId,
  EnvironmentId,
  type OrchestratorMcpBotScheduleInput,
  type OrchestratorMcpBotStopInput,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@stego-dev/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as BotChangeEvents from "../bots/BotChangeEvents.ts";
import * as BotDispatcher from "../bots/BotDispatcher.ts";
import * as BotKnowledge from "../bots/BotKnowledge.ts";
import * as BotRoutineService from "../bots/BotRoutineService.ts";
import * as BotService from "../bots/BotService.ts";
import * as ServerConfig from "../config.ts";
import * as ProviderAdapters from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as Launch from "../orchestration-v2/ThreadLaunchService.ts";
import * as Threads from "../orchestration-v2/ThreadManagementService.ts";
import * as RemoteDelegation from "../peer/RemoteDelegation.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as Projects from "../project/ProjectService.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as Providers from "../provider/ProviderRegistry.ts";
import * as Schedules from "../scheduledTasks/ScheduledTaskService.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as Secrets from "../secrets/SecretRequests.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Git from "../vcs/GitVcsDriver.ts";
import type { McpInvocationScope } from "./McpInvocationContext.ts";
import * as Mcp from "./OrchestratorMcpService.ts";

const projectId = ProjectId.make("project:shop");

const layer = Mcp.layer.pipe(
  Layer.provideMerge(BotRoutineService.layer),
  Layer.provideMerge(BotService.layer),
  Layer.provideMerge(
    Layer.mergeAll(
      NodeCrypto.layer,
      NodeServices.layer,
      Sqlite.layerMemory,
      BotChangeEvents.layer,
      ServerSettings.layerTest(),
      Layer.mock(ServerConfig.ServerConfig)({
        baseDir: "/tmp/stego-bot-schedule-test",
        attachmentsDir: "/tmp/stego-bot-schedule-test",
      } as never),
      Layer.mock(DocumentText.DocumentText)({}),
      Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
        namedProjectsRoot: "/projects",
        ensureScratchProject: Effect.succeed({ projectId: ProjectId.make("project:scratch") }),
      }),
      Layer.mock(BotKnowledge.BotKnowledge)({ reseed: () => Effect.void }),
      Layer.mock(BotDispatcher.BotDispatcher)({ wake: () => Effect.void }),
      Layer.mock(Scheduler.Scheduler)({ register: () => Effect.void }),
      Layer.mock(Projects.ProjectService)({}),
      Layer.mock(Providers.ProviderRegistry)({}),
      Layer.mock(ProviderAdapters.ProviderAdapterRegistryV2)({}),
      Layer.mock(Threads.ThreadManagementService)({}),
      Layer.mock(Launch.ThreadLaunchService)({}),
      Layer.mock(Git.GitVcsDriver)({}),
      Layer.mock(Secrets.SecretRequests)({}),
      Layer.mock(RemoteDelegation.RemoteDelegation)({}),
      Layer.mock(Schedules.ScheduledTaskService)({}),
    ),
  ),
);

/** A Monday, noon in London. */
const pinClock = TestClock.setTime(Date.parse("2026-06-01T12:00:00.000Z"));

/** A bot in the middle of a turn. The first one of the project is its captain. */
const hire = Effect.fn(function* (name: string) {
  const bots = yield* BotService.BotService;
  const mcp = yield* Mcp.OrchestratorMcpService;
  const sql = yield* SqlClient.SqlClient;
  const { bot } = yield* bots.create({ name, projectId });
  const threadId = ThreadId.make(`thread:${name}`);
  const scope: McpInvocationScope = {
    environmentId: EnvironmentId.make("environment:bots"),
    requestNamespace: name,
    thread: {
      threadId,
      providerSessionId: name,
      providerInstanceId: ProviderInstanceId.make("codex"),
      botId: bot.id,
    },
    client: undefined,
    capabilities: new Set(["orchestration"]),
    issuedAt: 1,
  };
  /** Ends the turn before, if there is one. */
  const begin = (task: Pick<BotTask, "id">, turn: { kind?: string; status?: string } = {}) =>
    sql`UPDATE bot_tasks SET status = 'done' WHERE bot_id = ${bot.id} AND status IN ('planning', 'active')`.pipe(
      Effect.andThen(
        sql`UPDATE bot_tasks SET status = ${turn.status ?? "active"}, kind = ${turn.kind ?? "chat"}, thread_id = ${threadId} WHERE task_id = ${task.id}`,
      ),
    );
  const { task } = yield* bots.enqueueTask({ botId: bot.id, prompt: "Hello", kind: "chat" });
  yield* begin(task);
  return {
    bot,
    task,
    begin,
    send: (botId: Bot["id"], prompt: string, taskId?: BotTaskId) =>
      mcp.botSend(scope, { botId, prompt, taskId }),
    /** What a bot still has to do, in the order it says so. */
    jobs: (botId: Bot["id"]) => Effect.map(mcp.botTasks(scope, { botId }), ({ tasks }) => tasks),
    stop: (input: OrchestratorMcpBotStopInput) => mcp.botStop(scope, input),
    list: Effect.map(mcp.botRoutines(scope), ({ routines }) => routines),
    schedule: (input: OrchestratorMcpBotScheduleInput) => mcp.botSchedule(scope, input),
    /** What the bot hears when a call is turned down. */
    refused: (input: OrchestratorMcpBotScheduleInput, from = scope) =>
      Effect.map(
        Effect.flip(mcp.botSchedule(from, input)),
        ({ code, message }) => `${code}: ${message}`,
      ),
    elsewhere: { ...scope, thread: { ...scope.thread!, threadId: ThreadId.make("thread:scan") } },
  };
});

const trending = {
  name: "Trending",
  instruction: "Look through GitHub trending and name what fits us.",
  schedule: { type: "fixed_time", timeOfDay: "09:00", weekdays: [3] },
} as const;

it.effect("a routine of a bot counts at once and only once, and its run adds no other", () =>
  Effect.gen(function* () {
    yield* pinClock;
    const ada = yield* hire("Ada");
    const saved = yield* ada.schedule(trending);
    assert.strictEqual(saved.status, "saved");
    assert.match(saved.routine.nextRun ?? "", /^Wednesday 2026-06-03 09:00 \(.+\)$/);
    assert.include(saved.next, "nobody has to press anything");
    assert.deepEqual(yield* ada.list, [saved.routine]);

    const { routineId } = saved.routine;
    const again = yield* ada.schedule({ ...trending, name: "trending" });
    assert.deepEqual([again.status, again.routine], ["unchanged", saved.routine]);
    assert.include(yield* ada.refused({ ...trending, instruction: "Other work." }), routineId);

    const routines = yield* BotRoutineService.BotRoutineService;
    const bots = yield* BotService.BotService;
    yield* TestClock.adjust("3 days");
    yield* routines.runDueRoutines();
    const run = (yield* bots.listTasks({ botId: ada.bot.id })).tasks.at(-1)!;
    assert.deepEqual([run.routineId, run.prompt], [routineId, trending.instruction]);
    yield* ada.begin(run, { kind: "task" });
    assert.include(yield* ada.refused({ ...trending, name: "Another" }), routineId);
    const removed = yield* ada.schedule({ routineId, remove: true });
    assert.deepEqual([removed.status, removed.routine.nextRun], ["removed", null]);
    assert.deepEqual(yield* ada.list, []);
  }).pipe(Effect.provide(layer)),
);

it.effect("a captain looks after the routines of its team, and nobody after those above", () =>
  Effect.gen(function* () {
    yield* pinClock;
    const ada = yield* hire("Ada");
    const ben = yield* hire("Ben");
    const { routine } = yield* ada.schedule({ ...trending, botId: ben.bot.id });
    assert.deepEqual([routine.botId, routine.botName], [ben.bot.id, "Ben"]);
    assert.deepEqual(yield* ada.list, yield* ben.list);

    const { routineId } = routine;
    const paused = yield* ben.schedule({ routineId, enabled: false });
    assert.deepEqual([paused.routine.enabled, paused.routine.nextRun], [false, null]);
    assert.include(paused.next, "It is paused");
    // Asking for it once more does not switch on what somebody switched off.
    const same = yield* ada.schedule({ ...trending, botId: ben.bot.id });
    assert.deepEqual([same.status, same.routine.enabled], ["unchanged", false]);

    const own = yield* ada.schedule(trending);
    assert.notInclude(
      (yield* ben.list).map((entry) => entry.routineId),
      own.routine.routineId,
    );
    for (const input of [
      { ...trending, name: "Mine", botId: ada.bot.id },
      { routineId: own.routine.routineId, remove: true },
    ]) {
      assert.match(yield* ben.refused(input), /^capability_denied: You do not lead Ada/);
    }
    assert.include(
      yield* ada.refused({ routineId, botId: ada.bot.id, name: "Mine" }),
      "stays with its bot",
    );

    // Its instruction must not reach a tool that the captain was kept from.
    const settings = yield* ServerSettings.ServerSettingsService;
    yield* settings.updateSettings({
      mcpServers: {
        api: {
          enabled: true,
          transport: { type: "stdio", command: "api-mcp", args: [], env: [] },
          allowedBots: [ben.bot.id],
        },
      },
    });
    assert.match(
      yield* ada.refused({ routineId, instruction: "Use the api." }),
      /^capability_denied: Ben can use MCP server api/,
    );
    assert.strictEqual((yield* ada.schedule({ routineId, enabled: true })).status, "saved");
  }).pipe(Effect.provide(layer)),
);

it.effect("a bot hears how to do it right when a routine is turned down", () =>
  Effect.gen(function* () {
    yield* pinClock;
    const ada = yield* hire("Ada");
    const soon = { type: "once", runAt: "2026-06-01T15:00:00Z" } as const;
    for (const [input, said] of [
      [{ ...trending, schedule: { type: "interval", everyMs: 60_000 } }, "300000"],
      [
        { ...trending, schedule: { ...soon, runAt: "2026-06-01T09:00:00Z" } },
        "That time is over: it is ",
      ],
      [{ name: "Trending", schedule: soon }, "needs `name`, `instruction` and `schedule`"],
      [
        { routineId: BotRoutineId.make("bot-routine:gone"), enabled: false },
        "`bot_routines` lists",
      ],
      [{ remove: true }, "Pass the `routineId`"],
    ] as const) {
      assert.include(yield* ada.refused(input), said);
    }
    for (const turn of [{ kind: "review" }, { status: "planning" }]) {
      yield* ada.begin(ada.task, turn);
      assert.match(yield* ada.refused(trending), /only plans|Only your chats and tasks/);
    }
    yield* ada.begin(ada.task);
    assert.include(yield* ada.refused(trending, ada.elsewhere), "Only your chats and tasks");
    assert.deepEqual(yield* ada.list, []);

    const routines = yield* BotRoutineService.BotRoutineService;
    for (const day of Array(20).keys()) {
      yield* routines.upsert({
        ...trending,
        botId: ada.bot.id,
        name: `Day ${day}`,
        enabled: true,
        ...(day === 0 ? { schedule: soon } : {}),
      });
    }
    const { routineId } = (yield* ada.list)[1]!;
    assert.include(yield* ada.refused({ routineId }), "Say what changes");
    assert.include(yield* ada.refused(trending), "You have 20 routines");
    // One that had its only run takes no place.
    yield* TestClock.adjust("4 hours");
    yield* routines.runDueRoutines();
    assert.strictEqual((yield* ada.schedule(trending)).status, "saved");
    const [once] = yield* ada.list;
    const over = yield* ada.schedule({ routineId: once!.routineId, name: "Over" });
    assert.include(over.next, "Its one time is over");
  }).pipe(Effect.provide(layer)),
);

it.effect("a captain stops a job of its team with all that came of it, and nobody else may", () =>
  Effect.gen(function* () {
    const bots = yield* BotService.BotService;
    const ada = yield* hire("Ada");
    const ben = yield* hire("Ben");
    const cem = yield* hire("Cem");
    const build = yield* ada.send(ben.bot.id, "Build the shop.");
    const check = yield* ada.send(ben.bot.id, "Check the shop.");
    const { task: note } = yield* bots.enqueueTask({ botId: ben.bot.id, prompt: "Write it down." });
    yield* ben.begin({ id: build.taskId }, { kind: "task" });
    const page = yield* ben.send(cem.bot.id, "Build the page.");
    const reason = "The owner said stop.";
    assert.deepEqual(yield* ada.jobs(ben.bot.id), [
      {
        taskId: build.taskId,
        botName: "Ben",
        ordinal: 2,
        promptExcerpt: "Build the shop.",
        givenBy: "Ada",
        state: "is running",
      },
      {
        taskId: check.taskId,
        botName: "Ben",
        ordinal: 3,
        promptExcerpt: "Check the shop.",
        givenBy: "Ada",
        state: "waits in line",
      },
      {
        taskId: note.id,
        botName: "Ben",
        ordinal: 4,
        promptExcerpt: "Write it down.",
        givenBy: "the owner",
        state: "waits in line",
      },
    ]);
    assert.deepEqual(
      (yield* ada.jobs(ada.bot.id)).map((job) => "state" in job && job.state),
      ["is running at Ben"],
    );

    for (const [input, said] of [
      [{ botId: ada.bot.id, reason }, /^capability_denied: .+ do not lead Ada/],
      [{ taskIds: [check.taskId], reason }, /^capability_denied: .+ neither lead Ben nor gave/],
      [{ taskIds: [BotTaskId.make("bot-task:gone")], reason }, /^task_not_found: /],
      [{ reason }, /^invalid_request: /],
    ] as const) {
      const { code, message } = yield* Effect.flip(cem.stop(input));
      assert.match(`${code}: ${message}`, said);
    }
    assert.strictEqual((yield* Effect.flip(cem.jobs(ben.bot.id))).code, "capability_denied");

    const one = yield* ada.stop({ taskIds: [build.taskId], reason });
    assert.sameMembers(
      one.stopped.map(({ taskId }) => taskId),
      [build.taskId, page.taskId],
    );
    assert.deepEqual(
      one.goesOn.map(({ taskId }) => taskId),
      [check.taskId, note.id],
    );
    const stopOf = Effect.map(bots.listTasks({}), ({ tasks }) =>
      tasks.flatMap(({ prompt, stop }) => (stop === undefined ? [] : [[prompt, stop] as const])),
    );
    const byAda = { byTaskId: ada.task.id, reason };
    assert.sameDeepMembers(yield* stopOf, [
      ["Build the shop.", byAda],
      ["Build the page.", byAda],
    ]);
    // A turn that is being stopped can still be at it.
    assert.include((yield* Effect.flip(ben.send(cem.bot.id, "And this."))).message, "was stopped");

    // The dispatcher would have ended them by now.
    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE bot_tasks SET status = 'cancelled' WHERE stop_json IS NOT NULL`;
    // All of a bot, also what its owner gave it, but never the turn that does it.
    yield* ben.begin({ id: check.taskId }, { kind: "task" });
    const all = yield* ben.stop({ botId: ben.bot.id, reason });
    assert.deepEqual(
      all.stopped.map(({ taskId }) => taskId),
      [note.id],
    );
    assert.deepEqual(all.goesOn, []);
    assert.include((yield* ada.stop({ taskIds: [build.taskId], reason })).next, "was open anymore");
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "a bot adds to a job of another, and writes to the one above from the middle of its own",
  () =>
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const ada = yield* hire("Ada");
      const ben = yield* hire("Ben");
      const cem = yield* hire("Cem");
      // Its name does as well as its id.
      const build = yield* ada.send(BotId.make("ben"), "Build the shop.");
      assert.strictEqual(build.botId, ben.bot.id);
      const ofBot = (bot: Bot) =>
        Effect.map(bots.listTasks({ botId: bot.id }), ({ tasks }) => tasks);

      const added = yield* ada.send(ben.bot.id, "Make it blue.", build.taskId);
      assert.deepEqual([added.taskId, added.ordinal], [build.taskId, build.ordinal]);
      assert.include(added.next, "part of that job now");
      yield* ben.begin({ id: build.taskId }, { kind: "task" });
      yield* ada.send(ben.bot.id, "Make it round.", build.taskId);
      const jobs = yield* ofBot(ben.bot);
      assert.deepEqual(
        jobs.slice(1).map(({ prompt, continuesTaskId }) => [prompt, continuesTaskId]),
        [
          ["Build the shop.\n\nAda added:\nMake it blue.", undefined],
          ["Make it round.", build.taskId],
        ],
      );
      assert.strictEqual(
        (yield* Effect.flip(cem.send(ben.bot.id, "And tall.", build.taskId))).code,
        "capability_denied",
      );

      // Work does not go back up, but word of it does, and the job is still owed.
      const told = yield* ben.send(ada.bot.id, "It can open today.");
      assert.include(told.next, "your result still reports back");
      const word = (yield* ofBot(ada.bot)).at(-1)!;
      assert.deepEqual(
        [word.prompt, word.interim, word.reportForTaskId],
        ["It can open today.", true, build.taskId],
      );
      yield* ben.send(cem.bot.id, "Paint it.");
      const paint = (yield* ofBot(cem.bot)).at(-1)!;
      yield* cem.begin(paint, { kind: "task" });
      const refused = yield* Effect.flip(cem.send(ada.bot.id, "Hello."));
      assert.include(refused.message, "You got the work from Ben: tell Ben what Ada should know");

      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE bot_tasks SET status = 'done' WHERE bot_id IN (${ben.bot.id}, ${cem.bot.id})`;
      assert.include(
        (yield* Effect.flip(ada.send(ben.bot.id, "Too late.", build.taskId))).message,
        "job 2 of Ben is over",
      );
    }).pipe(Effect.provide(layer)),
);
