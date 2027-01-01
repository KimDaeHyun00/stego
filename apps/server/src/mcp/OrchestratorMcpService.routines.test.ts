import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  BotRoutineId,
  type BotTask,
  EnvironmentId,
  type OrchestratorMcpBotScheduleInput,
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
    environmentId: EnvironmentId.make("environment:routines"),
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
    sql`UPDATE bot_tasks SET status = 'done' WHERE bot_id = ${bot.id}`.pipe(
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
