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
import * as BotKnowledge from "./BotKnowledge.ts";
import * as BotService from "./BotService.ts";
import * as BotLookAroundService from "./BotLookAroundService.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AppliedWorkRules from "../workRules/AppliedWorkRules.ts";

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
    Layer.mock(BotKnowledge.BotKnowledge)({
      reseed: () => Effect.void,
      open: () =>
        Effect.succeed({
          homeDir: "/home",
          soul: "",
          memory: "- Wants no dependency upgrades.",
          skills: [],
          declined: [],
          needsSoul: false,
        }),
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
    Layer.mock(AppliedWorkRules.AppliedWorkRules)({}),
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
      // What the owner has approved steers a scan as it steers every other turn.
      assert.include(
        (yield* Ref.get(launches))[0]?.initialMessage?.text,
        "Wants no dependency upgrades.",
      );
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

it.effect("concurrent runNow and runDueScans launch exactly once and keep plan/approval mode", () =>
  Effect.gen(function* () {
    const startMs = Date.parse("2026-06-01T08:00:00.000Z");
    yield* TestClock.setTime(startMs);
    const finishScan = yield* Deferred.make<void>();
    const launchGate = yield* Deferred.make<void>();
    const launches = yield* Ref.make<ReadonlyArray<ThreadLaunchService.ThreadLaunchInput>>([]);
    const services = makeServices({
      threadLaunch: {
        launch: (launchInput) =>
          Effect.gen(function* () {
            const ordinal = yield* Ref.modify(launches, (current) => [
              current.length + 1,
              [...current, launchInput],
            ]);
            yield* Deferred.succeed(launchGate, undefined);
            yield* Deferred.await(finishScan);
            return {
              threadId: ThreadId.make(`thread:race-${ordinal}`),
              projection: {
                runs: [
                  {
                    id: RunId.make(`run:race-${ordinal}`),
                    userMessageId: launchInput.initialMessage?.messageId,
                    status: "completed",
                    activeAttemptId: null,
                  },
                ],
              },
              resumed: false,
            } as never;
          }),
      },
      threadManagement: {
        waitForThread: (waitInput) =>
          Effect.succeed({
            threadId: waitInput.threadId,
            run: { id: waitInput.runId, status: "completed", activeAttemptId: null },
            timedOut: false,
          } as never),
        getThreadRecords: (_threadId, _fields, filter) =>
          Effect.succeed({
            messages: [],
            turnItems: [
              {
                id: "turn-item:race-result",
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
      const settings = JSON.stringify({
        enabled: true,
        every: "every-4h",
        weekdaysOnly: false,
        focus: "",
      });
      yield* sql`UPDATE bots SET look_around_json=${settings}, look_around_next_run_at='2020-01-01T00:00:00.000Z' WHERE bot_id=${bot.id}`;
      const [manual] = yield* Effect.all(
        [service.runNow({ botId: bot.id }), service.runDueScans()],
        { concurrency: 2 },
      );
      yield* Deferred.await(launchGate);
      assert.isFalse((yield* service.runNow({ botId: bot.id })).started);
      const recorded = yield* Ref.get(launches);
      assert.strictEqual(recorded.length, 1);
      assert.strictEqual(recorded[0]?.runtimeMode, "approval-required");
      assert.strictEqual(recorded[0]?.interactionMode, "plan");
      assert.isTrue(manual.started || (yield* Ref.get(launches)).length === 1);
      yield* Deferred.succeed(finishScan, undefined);
    }).pipe(Effect.provide(services));
  }),
);

it.effect("interrupted and failed scans release the guard so runNow can immediately rerun", () =>
  Effect.gen(function* () {
    const attempt = yield* Ref.make(0);
    const changes = yield* Queue.unbounded<void>();
    const done = yield* Ref.make<Array<Deferred.Deferred<void>>>([]);
    const firstDone = yield* Deferred.make<void>();
    const secondDone = yield* Deferred.make<void>();
    const thirdDone = yield* Deferred.make<void>();
    yield* Ref.set(done, [firstDone, secondDone, thirdDone]);
    const waitCalls = yield* Ref.make(0);
    const services = makeServices({
      changeEvents: {
        notify: Queue.offer(changes, undefined).pipe(Effect.asVoid),
      },
      threadLaunch: {
        launch: (launchInput) =>
          Effect.gen(function* () {
            const ordinal = yield* Ref.modify(attempt, (n) => [n + 1, n + 1]);
            if (ordinal === 2) {
              const signal = (yield* Ref.get(done))[1]!;
              yield* Deferred.succeed(signal, undefined);
              return yield* Effect.fail(new Error("boom") as never);
            }
            return {
              threadId: ThreadId.make(`thread:rerun-${ordinal}`),
              projection: {
                runs: [
                  {
                    id: RunId.make(`run:rerun-${ordinal}`),
                    userMessageId: launchInput.initialMessage?.messageId,
                    status: "running",
                    activeAttemptId: null,
                  },
                ],
              },
              resumed: false,
            } as never;
          }),
      },
      threadManagement: {
        waitForThread: (waitInput) =>
          Effect.gen(function* () {
            const call = yield* Ref.modify(waitCalls, (n) => [n + 1, n + 1]);
            if (call === 1) {
              yield* Deferred.succeed(firstDone, undefined);
              return {
                threadId: waitInput.threadId,
                run: { id: waitInput.runId, status: "interrupted", activeAttemptId: null },
                timedOut: false,
              } as never;
            }
            if (call === 2) {
              return {
                threadId: waitInput.threadId,
                run: { id: waitInput.runId, status: "running", activeAttemptId: null },
                timedOut: true,
              } as never;
            }
            yield* Deferred.succeed(thirdDone, undefined);
            return {
              threadId: waitInput.threadId,
              run: { id: waitInput.runId, status: "completed", activeAttemptId: null },
              timedOut: false,
            } as never;
          }),
        getThreadRecords: (_threadId, _fields, filter) =>
          Effect.succeed({
            messages: [],
            turnItems: [
              {
                id: "turn-item:rerun-result",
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
      const service = yield* BotLookAroundService.BotLookAroundService;
      const { bot } = yield* create("Ada");
      yield* Queue.takeAll(changes);
      assert.isTrue((yield* service.runNow({ botId: bot.id })).started);
      yield* Deferred.await(firstDone);
      yield* Effect.yieldNow;
      assert.isTrue((yield* service.runNow({ botId: bot.id })).started);
      yield* Deferred.await(secondDone);
      yield* Effect.yieldNow;
      assert.isTrue((yield* service.runNow({ botId: bot.id })).started);
      yield* Deferred.await(thirdDone);
      yield* Queue.take(changes);
      assert.strictEqual(yield* Ref.get(attempt), 3);
      assert.strictEqual(yield* Ref.get(waitCalls), 3);
    }).pipe(Effect.provide(services));
  }),
);

it.effect("scan creates suggestions, supports start and dismiss, and dedupes repeats", () =>
  Effect.gen(function* () {
    const changes = yield* Queue.unbounded<void>();
    const scanOrdinal = yield* Ref.make(0);
    const services = makeServices({
      changeEvents: {
        notify: Queue.offer(changes, undefined).pipe(Effect.asVoid),
      },
      threadLaunch: {
        launch: (launchInput) =>
          Ref.modify(scanOrdinal, (n) => {
            const next = n + 1;
            return [
              {
                threadId: ThreadId.make(`thread:dedupe-${next}`),
                projection: {
                  runs: [
                    {
                      id: RunId.make(`run:dedupe-${next}`),
                      userMessageId: launchInput.initialMessage?.messageId,
                      status: "running",
                      activeAttemptId: null,
                    },
                  ],
                },
                resumed: false,
              } as never,
              next,
            ] as const;
          }),
      },
      threadManagement: {
        waitForThread: (waitInput) =>
          Effect.succeed({
            threadId: waitInput.threadId,
            run: { id: waitInput.runId, status: "completed", activeAttemptId: null },
            timedOut: false,
          } as never),
        getThreadRecords: (_threadId, _fields, filter) =>
          Effect.gen(function* () {
            const ordinal = yield* Ref.get(scanOrdinal);
            const entries =
              ordinal === 1
                ? [
                    {
                      title: "Fix flaky check",
                      why: "CI failed twice",
                      ask: "Investigate and fix the flaky check.",
                      link: null,
                    },
                    {
                      title: "Close stale PR",
                      why: "No activity in 2 weeks",
                      ask: "Close the stale PR with a summary.",
                      link: null,
                    },
                  ]
                : [
                    {
                      title: "  fix   FLAKY check ",
                      why: "Repeat after start",
                      ask: "Do it again.",
                      link: null,
                    },
                    {
                      title: "close stale pr",
                      why: "Repeat after dismiss",
                      ask: "Close it again.",
                      link: null,
                    },
                    {
                      title: "Add smoke test",
                      why: "Covers new guard",
                      ask: "Add a smoke test for look-around.",
                      link: null,
                    },
                  ];
            return {
              messages: [],
              turnItems: [
                {
                  id: `turn-item:dedupe-${ordinal}`,
                  runId: filter?.turnItemRunId,
                  ordinal: 1,
                  type: "assistant_message",
                  text: `\`\`\`suggestions json\n${JSON.stringify(entries)}\n\`\`\``,
                  messageId: null,
                  status: "completed",
                },
              ],
              providerTurns: [],
            } as never;
          }),
      },
    });
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const service = yield* BotLookAroundService.BotLookAroundService;
      const { bot } = yield* create("Ada");
      yield* Queue.takeAll(changes);

      assert.isTrue((yield* service.runNow({ botId: bot.id })).started);
      yield* Queue.take(changes);

      const firstRows = yield* sql<{
        readonly suggestion_id: BotSuggestionId;
        readonly title: string;
        readonly status: string;
      }>`SELECT suggestion_id, title, status FROM bot_suggestions ORDER BY title ASC`;
      assert.strictEqual(firstRows.length, 2);
      const staleRow = firstRows.find((row) => row.title === "Close stale PR")!;
      const flakyRow = firstRows.find((row) => row.title === "Fix flaky check")!;

      const started = yield* service.start({ id: flakyRow.suggestion_id });
      assert.strictEqual(started.suggestion.status, "started");
      yield* Queue.take(changes);

      const dismissed = yield* service.dismiss({ id: staleRow.suggestion_id });
      assert.strictEqual(dismissed.suggestion.status, "dismissed");
      yield* Queue.take(changes);

      assert.strictEqual((yield* sql`SELECT task_id FROM bot_tasks`).length, 1);

      // What the bot keeps is none of the scan's suggestions, whatever it is called.
      yield* sql`
        INSERT INTO bot_suggestions
          (suggestion_id, bot_id, title, why, ask, learn_json, status, created_at)
        VALUES
          ('bot-suggestion:kept', ${bot.id}, 'Add smoke test', '', '',
           '{"file":"memory","before":null,"after":"- Tests first.","forTaskId":null}', 'started', '')
      `;

      assert.isTrue((yield* service.runNow({ botId: bot.id })).started);
      yield* Queue.take(changes);

      const allRows = yield* sql<{
        readonly title: string;
        readonly status: string;
      }>`SELECT title, status FROM bot_suggestions WHERE learn_json IS NULL ORDER BY title ASC`;
      assert.deepStrictEqual(
        allRows.map((row) => [row.title, row.status]),
        [
          ["Add smoke test", "pending"],
          ["Close stale PR", "dismissed"],
          ["Fix flaky check", "started"],
        ],
      );
    }).pipe(Effect.provide(services));
  }),
);
