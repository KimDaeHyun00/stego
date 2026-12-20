import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { BotCreateInput, BotSuggestionId, ProjectId, RunId, ThreadId } from "@stego-dev/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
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

const persistenceLayer = SqlitePersistence.layerMemory;
const makeServices = (input?: {
  readonly realScheduler?: boolean;
  readonly threadLaunch?: Layer.PartialEffectful<
    ThreadLaunchService.ThreadLaunchService["Service"]
  >;
  readonly threadManagement?: Layer.PartialEffectful<
    ThreadManagementService.ThreadManagementService["Service"]
  >;
  readonly changeEvents?: Layer.PartialEffectful<BotChangeEvents.BotChangeEvents["Service"]>;
}) => {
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
    input?.realScheduler === true
      ? Scheduler.layer
      : Layer.mock(Scheduler.Scheduler)({
          register: () => Effect.void,
        }),
    Layer.mock(ThreadLaunchService.ThreadLaunchService)(
      input?.threadLaunch ?? { launch: () => Effect.never },
    ),
    Layer.mock(ThreadManagementService.ThreadManagementService)(input?.threadManagement ?? {}),
    Layer.mock(ProjectService.ProjectService)({}),
    Layer.mock(ServerSettings.ServerSettingsService)({}),
    input?.changeEvents === undefined
      ? BotChangeEvents.layer
      : Layer.mock(BotChangeEvents.BotChangeEvents)(input.changeEvents),
  );

  const botLayer = BotService.layer.pipe(Layer.provide(dependencies));
  return Layer.mergeAll(
    botLayer,
    persistenceLayer,
    BotLookAroundService.layer.pipe(Layer.provide(Layer.mergeAll(dependencies, botLayer))),
  );
};
const services = makeServices();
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

it.effect("the scheduler fires a due scan once while a manual trigger competes", () =>
  Effect.gen(function* () {
    const startMs = Date.parse("2026-06-01T08:00:00.000Z");
    yield* TestClock.setTime(startMs);
    const scanStarted = yield* Deferred.make<void>();
    const scanWaiting = yield* Deferred.make<void>();
    const finishScan = yield* Deferred.make<void>();
    const changes = yield* Queue.unbounded<void>();
    const launches = yield* Ref.make<ReadonlyArray<ThreadLaunchService.ThreadLaunchInput>>([]);
    const services = makeServices({
      realScheduler: true,
      changeEvents: {
        notify: Queue.offer(changes, undefined).pipe(Effect.asVoid),
      },
      threadLaunch: {
        launch: (launchInput) =>
          Ref.modify(launches, (current) => {
            const ordinal = current.length + 1;
            return [
              {
                threadId: ThreadId.make(`thread:look-around-${ordinal}`),
                projection: {
                  runs: [
                    {
                      id: RunId.make(`run:look-around-${ordinal}`),
                      userMessageId: launchInput.initialMessage?.messageId,
                      status: "running",
                    },
                  ],
                },
                resumed: false,
              } as never,
              [...current, launchInput],
            ] as const;
          }).pipe(Effect.tap(() => Deferred.succeed(scanStarted, undefined).pipe(Effect.asVoid))),
      },
      threadManagement: {
        waitForThread: (waitInput) =>
          Effect.gen(function* () {
            yield* Deferred.succeed(scanWaiting, undefined);
            yield* Deferred.await(finishScan);
            return {
              threadId: waitInput.threadId,
              run: {
                id: waitInput.runId,
                status: "completed",
                activeAttemptId: null,
              },
              timedOut: false,
            } as never;
          }),
        getThreadRecords: (_threadId, _fields, filter) =>
          Effect.succeed({
            messages: [],
            turnItems: [
              {
                id: "turn-item:look-around-result",
                runId: filter?.turnItemRunId,
                ordinal: 1,
                type: "assistant_message",
                text: "```suggestions json\n[]\n```",
                messageId: null,
                status: "completed",
              },
            ],
            providerTurns: [],
          } as never),
      },
    });
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const service = yield* BotLookAroundService.BotLookAroundService;
      const { bot } = yield* create("Ada");
      yield* Queue.takeAll(changes);
      const settings = JSON.stringify({
        enabled: true,
        every: "every-4h",
        weekdaysOnly: false,
        focus: "",
      });
      const dueAt = DateTime.formatIso(DateTime.makeUnsafe(startMs + 7_000));
      yield* sql`UPDATE bots SET look_around_json=${settings}, look_around_next_run_at=${dueAt} WHERE bot_id=${bot.id}`;
      yield* TestClock.adjust("6 seconds");
      assert.strictEqual((yield* Ref.get(launches)).length, 0);
      yield* TestClock.adjust("4 seconds");
      yield* Deferred.await(scanStarted);
      yield* Deferred.await(scanWaiting);
      yield* Queue.take(changes);
      assert.isFalse((yield* service.runNow({ botId: bot.id })).started);
      assert.strictEqual((yield* Ref.get(launches)).length, 1);
      const rows = yield* sql<{
        readonly look_around_next_run_at: string | null;
        readonly look_around_last_run_at: string | null;
      }>`SELECT look_around_next_run_at, look_around_last_run_at FROM bots WHERE bot_id=${bot.id}`;
      const firedAt = DateTime.formatIso(DateTime.makeUnsafe(startMs + 10_000));
      assert.strictEqual(rows[0]?.look_around_last_run_at, firedAt);
      assert.isTrue((rows[0]?.look_around_next_run_at ?? "") > firedAt);
      yield* Deferred.succeed(finishScan, undefined);
      yield* Queue.take(changes);
      assert.strictEqual((yield* Ref.get(launches)).length, 1);
    }).pipe(Effect.provide(services));
  }),
);
