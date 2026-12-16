import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId } from "@stego-dev/contracts";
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
import * as BotService from "./BotService.ts";
import * as BotLookAroundService from "./BotLookAroundService.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettings from "../serverSettings.ts";
import { BotSuggestionId, BotCreateInput } from "@stego-dev/contracts";
import * as Schema from "effect/Schema";

const persistenceLayer = SqlitePersistence.layerMemory;
const dependencies = Layer.mergeAll(
  NodeCrypto.layer,
  NodeServices.layer,
  persistenceLayer,
  Layer.mock(ServerConfig.ServerConfig)({
    baseDir: "/tmp/stego-bot-look-around-test",
    attachmentsDir: "/tmp/stego-bot-look-around-test",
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
  }),
  Layer.mock(Scheduler.Scheduler)({
    register: () => Effect.void,
  }),
  Layer.mock(ThreadLaunchService.ThreadLaunchService)({ launch: () => Effect.never }),
  Layer.mock(ThreadManagementService.ThreadManagementService)({}),
  Layer.mock(ProjectService.ProjectService)({}),
  Layer.mock(ServerSettings.ServerSettingsService)({}),
  BotChangeEvents.layer,
);

const botLayer = BotService.layer.pipe(Layer.provide(dependencies));
const services = Layer.mergeAll(
  botLayer,
  persistenceLayer,
  BotLookAroundService.layer.pipe(Layer.provide(Layer.mergeAll(dependencies, botLayer))),
);
const createInput = Schema.decodeUnknownSync(BotCreateInput);
const create = (name: string) =>
  Effect.flatMap(BotService.BotService, (service) =>
    service.create(
      createInput({
        name,
        projectId: ProjectId.make("project:test"),
        modelSelection: { instanceId: "devReplay", model: "lookaround" },
      }),
    ),
  );

it.effect("concurrent starts enqueue exactly once and dismissal cannot overwrite a start", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const service = yield* BotLookAroundService.BotLookAroundService;
    const { bot } = yield* create("Ada");
    const id = BotSuggestionId.make("suggestion:test");
    yield* sql`INSERT INTO bot_suggestions (suggestion_id,bot_id,title,why,ask,status,created_at)
       VALUES (${id},${bot.id},'test','why','do it','pending',${bot.createdAt})`;
    const results = yield* Effect.all(
      [Effect.exit(service.start({ id })), Effect.exit(service.start({ id }))],
      { concurrency: 2 },
    );
    assert.strictEqual(results.filter((x) => x._tag === "Success").length, 1);
    assert.strictEqual((yield* service.dismiss({ id })).suggestion.status, "started");
    assert.strictEqual((yield* sql`SELECT task_id FROM bot_tasks`).length, 1);
  }).pipe(Effect.provide(services)),
);

it.effect("a stalled scan blocks only its bot, including when two schedules come due", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-06-01T08:00:00.000Z"));
    const sql = yield* SqlClient.SqlClient;
    const service = yield* BotLookAroundService.BotLookAroundService;
    const a = (yield* create("Ada")).bot.id;
    const b = (yield* create("Ben")).bot.id;
    const settings = JSON.stringify({
      enabled: true,
      every: "every-4h",
      weekdaysOnly: false,
      focus: "",
    });
    yield* sql`UPDATE bots SET look_around_json=${settings}, look_around_next_run_at='2020-01-01T00:00:00.000Z'`;
    assert.isTrue((yield* service.runNow({ botId: a })).started);
    yield* service.runDueScans();
    assert.isFalse((yield* service.runNow({ botId: a })).started);
    assert.isFalse((yield* service.runNow({ botId: b })).started);
    assert.strictEqual(
      (yield* sql`SELECT bot_id FROM bots WHERE look_around_next_run_at > '2026-06-01T08:00:00.000Z'`)
        .length,
      2,
    );
  }).pipe(Effect.provide(services)),
);
