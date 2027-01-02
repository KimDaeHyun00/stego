import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  type Bot,
  BotId,
  type LiveSwarmStartInput,
  type ModelSelection,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type LiveSwarmThreadMember,
  type OrchestrationV2DomainEvent,
} from "@stego-dev/contracts";
import { DEFAULT_SERVER_SETTINGS } from "@stego-dev/contracts/settings";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vite-plus/test";

import * as BotKnowledge from "../bots/BotKnowledge.ts";
import * as BotService from "../bots/BotService.ts";
import * as BotTaskInputs from "../bots/BotTaskInputs.ts";
import * as ServerConfig from "../config.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AppliedWorkRules from "../workRules/AppliedWorkRules.ts";
import * as LiveSwarmService from "./LiveSwarmService.ts";
import * as LiveSwarmStore from "./LiveSwarmStore.ts";

// The computer the tests run on may be busy, which would hold back every start.
vi.mock(import("../harness/HostPressure.ts"), async (importOriginal) => ({
  ...(await importOriginal()),
  readHostPressure: () => ({ hold: false, reason: null }),
}));

const projectId = ProjectId.make("project:test");
const bot = (input: Partial<Bot> & Pick<Bot, "id" | "name" | "role">): Bot =>
  ({
    purpose: "Gets things done",
    avatarSeed: input.name,
    avatarHue: 200,
    projectId,
    modelSelection: { instanceId: "codex", model: "gpt-6" },
    runtimeMode: "full-access",
    planGate: false,
    swarmRoutes: [],
    archivedAt: null,
    ...input,
  }) as never;
const master = bot({
  id: BotId.make("bot:master"),
  name: "Master",
  role: "master",
  swarmRoutes: [
    {
      id: "auto:review:multi",
      label: "Multi",
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "multi-model" },
    },
    {
      id: "auto:review",
      label: "Review",
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "review-model" },
    },
  ],
});

interface FakeRun {
  readonly id: RunId;
  readonly ordinal: number;
  status: string;
  readonly text: string;
  completedAt: DateTime.DateTime | null;
}

/** Stands in for every engine: turns begin when asked to and end when a test says so. */
const makeEngine = Effect.gen(function* () {
  const events = yield* PubSub.unbounded<OrchestrationV2DomainEvent>();
  const threads = new Map<
    ThreadId,
    {
      readonly swarm: LiveSwarmThreadMember;
      readonly runs: Array<FakeRun>;
      items: Array<unknown>;
      modelSelection: ModelSelection;
    }
  >();
  const launches: Array<ThreadLaunchService.ThreadLaunchInput> = [];
  const sends: Array<ThreadManagementService.ThreadManagementSendInput> = [];
  const interrupted: Array<string> = [];
  /** Makes every hand-over fail, as when an engine cannot be reached. */
  const broken = { sends: false };
  const seen = new Map<string, unknown>();

  const publish = (threadId: ThreadId, type: string, payload: unknown = {}) =>
    PubSub.publish(events, { type, threadId, payload } as never);
  const handleOf = (threadId: ThreadId) => threads.get(threadId)?.swarm.handle ?? "";
  const threadOf = (handle: string) => {
    for (const [threadId, thread] of threads)
      if (thread.swarm.handle === handle) return { threadId, ...thread, thread };
    throw new Error(`No thread for ${handle}`);
  };
  const activeRun = (runs: ReadonlyArray<FakeRun>) => runs.find((run) => run.status === "running");
  const begin = (threadId: ThreadId, text: string) => {
    const runs = threads.get(threadId)?.runs;
    if (runs === undefined) return Effect.void;
    // A message to a turn that runs joins it, as `auto` does.
    if (activeRun(runs) !== undefined) return Effect.void;
    const ordinal = runs.length + 1;
    runs.push({
      id: RunId.make(`${threadId}:run:${ordinal}`),
      ordinal,
      status: "running",
      text,
      completedAt: null,
    });
    return publish(threadId, "run.updated");
  };
  const end = (handle: string, status: string, item: Record<string, unknown> | null) =>
    Effect.gen(function* () {
      const { thread, threadId, runs } = threadOf(handle);
      const run = activeRun(runs);
      if (run === undefined) throw new Error(`${handle} has no turn to end`);
      run.status = status;
      run.completedAt = yield* DateTime.now;
      if (item !== null)
        thread.items = [
          ...thread.items,
          { id: `${run.id}:item`, runId: run.id, nodeId: "root", ordinal: 1, ...item },
        ];
      yield* publish(threadId, "run.updated");
      yield* TestClock.adjust("1 second");
    });

  const layer = Layer.mergeAll(
    Layer.mock(ThreadLaunchService.ThreadLaunchService)({
      launch: (input) =>
        Effect.gen(function* () {
          const known = seen.get(input.commandId);
          if (known !== undefined) return known as never;
          launches.push(input);
          const swarm = input.swarm as LiveSwarmThreadMember;
          const threadId = ThreadId.make(`thread:${swarm.handle}:${launches.length}`);
          threads.set(threadId, {
            swarm,
            runs: [],
            items: [],
            modelSelection: input.modelSelection,
          });
          const launched = { threadId, resumed: false };
          seen.set(input.commandId, launched);
          yield* publish(threadId, "thread.created", { swarm });
          yield* begin(threadId, input.initialMessage?.text ?? "");
          return launched as never;
        }),
    }),
    Layer.mock(ThreadManagementService.ThreadManagementService)({
      streamDomainEvents: Stream.fromPubSub(events),
      getThreadShell: (threadId) =>
        Effect.sync(() => {
          const thread = threads.get(threadId);
          return thread === undefined
            ? null
            : ({
                projectId,
                deletedAt: null,
                archivedAt: null,
                modelSelection: thread.modelSelection,
                pendingRuntimeRequest: null,
                pendingBackgroundTasks: [],
              } as never);
        }),
      getThreadRecords: (threadId, _fields, filter) => {
        const thread = threads.get(threadId);
        return Effect.succeed({
          runs: (thread?.runs ?? []).map((run) => ({
            ...run,
            rootNodeId: "root",
            activeAttemptId: null,
            requestedAt: DateTime.makeUnsafe(0),
            // No turn takes any time here.
            startedAt: run.completedAt ?? DateTime.makeUnsafe(0),
          })),
          messages: [],
          providerTurns: [],
          turnItems: (thread?.items ?? []).filter(
            (item) => (item as { runId: RunId }).runId === filter?.turnItemRunId,
          ),
        } as never);
      },
      sendToThread: (input) =>
        Effect.gen(function* () {
          if (broken.sends) return yield* Effect.fail(new Error("The engine is gone") as never);
          if (seen.has(input.commandId)) return {} as never;
          seen.set(input.commandId, true);
          sends.push(input);
          yield* begin(input.threadId, input.text);
          return {} as never;
        }),
      interruptThread: ({ threadId }) =>
        Effect.gen(function* () {
          interrupted.push(handleOf(threadId));
          yield* end(handleOf(threadId), "interrupted", {
            type: "run_interrupt_request",
            status: "completed",
          });
          return {} as never;
        }),
      dispatch: (command) =>
        Effect.sync(() => {
          if (command.type === "thread.delete") threads.delete(command.threadId);
          if (command.type === "thread.model-selection.set")
            Object.assign(threads.get(command.threadId) ?? {}, {
              modelSelection: command.modelSelection,
            });
          return {} as never;
        }),
    }),
    Layer.mock(BotService.BotService)({
      list: () => Effect.succeed({ bots: [master] } as never),
    }),
    Layer.mock(ProjectService.ProjectService)({
      getById: () => Effect.succeedSome({ workspaceRoot: "/repo" } as never),
    }),
    Layer.mock(ServerSettings.ServerSettingsService)({
      getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
    }),
    Layer.mock(AppliedWorkRules.AppliedWorkRules)({}),
    Layer.mock(ServerConfig.ServerConfig)({
      baseDir: "/stego",
      attachmentsDir: "/stego/attachments",
    } as never),
    Layer.mock(BotKnowledge.BotKnowledge)({
      open: () =>
        Effect.succeed({
          homeDir: "/stego/home",
          soul: "",
          memory: "",
          skills: [],
          declined: [],
          needsSoul: false,
        }),
    }),
    FileSystem.layerNoop({}),
    NodePlatformCrypto.layer,
  );
  return {
    layer,
    launches,
    sends,
    interrupted,
    broken,
    /** What a member was handed after its first message. */
    told: (handle: string) =>
      sends.filter((input) => handleOf(input.threadId) === handle).map((input) => input.text),
    /** The member's turn ends with these words. */
    says: (handle: string, text: string) =>
      end(handle, "completed", { type: "assistant_message", status: "completed", text }),
    fails: (handle: string, failure: Record<string, unknown>) =>
      Effect.gen(function* () {
        yield* end(handle, "failed", {
          type: "error",
          status: "failed",
          updatedAt: yield* DateTime.now,
          failure: { message: "It broke", code: null, retryable: null, resetAt: null, ...failure },
        });
      }),
  };
});

/** A server over the test's database; `stop` ends it as a restart does. */
const boot = Effect.fnUntraced(function* (engine: Effect.Success<typeof makeEngine>) {
  const scope = yield* Scope.make();
  const context = yield* Layer.buildWithScope(
    LiveSwarmService.layer.pipe(
      Layer.provideMerge(LiveSwarmStore.layer),
      Layer.provideMerge(BotTaskInputs.layer),
      Layer.provide(engine.layer),
    ),
    scope,
  );
  yield* Effect.addFinalizer(() => Scope.close(scope, Exit.void));
  yield* TestClock.adjust("1 second");
  return {
    swarms: Context.get(context, LiveSwarmService.LiveSwarmService),
    store: Context.get(context, LiveSwarmStore.LiveSwarmStore),
    stop: Scope.close(scope, Exit.void),
  };
});

const withSwarm = Effect.fnUntraced(function* (input: Partial<LiveSwarmStartInput> = {}) {
  const engine = yield* makeEngine;
  const server = yield* boot(engine);
  const { id } = yield* server.swarms.start({
    botId: master.id,
    goal: "Ship the new page",
    clientRequestId: "ask-1",
    ...input,
  });
  yield* TestClock.adjust("1 second");
  const team = (...names: ReadonlyArray<string>) =>
    server.swarms
      .addMembers(
        id,
        names.map((name) => ({ name, role: `Does ${name}`, brief: `Build ${name}` })),
      )
      .pipe(Effect.andThen(TestClock.adjust("1 second")));
  const look = Effect.map(server.store.get(id), (state) => ({
    ...state.swarm,
    posts: state.posts,
    state: (handle: string) => state.members.get(handle)?.state,
    member: (handle: string) => state.members.get(handle),
  }));
  return { engine, id, look, team, ...server };
});

const testLayer = Layer.mergeAll(
  SqlitePersistence.layerMemory,
  Layer.mock(DocumentText.DocumentText)({
    // @effect-diagnostics-next-line effectSucceedWithUndefined:off - matches the service's `string | undefined` ensure signature.
    ensure: () => Effect.succeed(undefined),
  }),
);

it.effect("runs from the goal through the members' reports to the lead's own ending", () =>
  Effect.gen(function* () {
    const { engine, id, look, swarms, team } = yield* withSwarm();
    assert.deepEqual(
      engine.launches.map((launch) => [launch.swarm?.handle, launch.workspaceStrategy?.type]),
      [["lead", "root"]],
    );
    yield* swarms.plan(id, { title: "New page", tasks: [{ title: "API" }, { title: "Page" }] });
    yield* team("api", "page");
    yield* engine.says("lead", "The team is at work.");
    assert.equal((yield* look).workingCount, 2);

    yield* engine.says("api", "The API answers. Checked with curl.");
    assert.equal(engine.told("lead").length, 1);
    assert.include(engine.told("lead")[0], "The API answers. Checked with curl.");
    // How the lead's turn ended is for the owner, and wakes no member.
    assert.deepEqual(engine.told("page"), []);

    const early = yield* Effect.exit(swarms.finish(id, { outcome: "partial", report: "Done" }));
    assert.isTrue(Exit.isFailure(early));
    // Its task is still open, so the lead hears the end of it, whoever lets the member go on. The
    // one who did is through and asked nothing, so it is left alone.
    yield* swarms.setTask(id, "lead", { id: "T1", owner: "api", state: "done" });
    yield* swarms.setTask(id, "lead", { id: "T2", owner: "page" });
    yield* engine.says("page", "I wait for the API.");
    yield* swarms.post({ swarmId: id, from: "api", to: ["page"], body: "It moved", key: "a" });
    yield* TestClock.adjust("1 second");
    yield* engine.says("page", "The page is up.");
    assert.include(engine.told("lead").at(-1), "The page is up.");
    assert.deepEqual(engine.told("api"), []);
    yield* swarms.setTask(id, "lead", { id: "T2", state: "done" });
    yield* swarms.finish(id, { outcome: "achieved", report: "The new page is live." });
    yield* engine.says("lead", "Finished.");

    const ended = yield* look;
    assert.equal(ended.status, "done");
    assert.equal(ended.report, "The new page is live.");
    assert.deepEqual([ended.state("api"), ended.state("page")], ["retired", "retired"]);
    assert.equal(ended.posts.at(-1)?.kind, "done");
    yield* TestClock.adjust("1 day");
    assert.equal(engine.sends.length, 4);
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.effect("hands a post over once, also when the server stops on the way", () =>
  Effect.gen(function* () {
    const { engine, id, look, stop, swarms, team } = yield* withSwarm();
    yield* team("api");
    yield* engine.says("lead", "Waiting.");
    engine.broken.sends = true;
    yield* swarms.post({ swarmId: id, from: "owner", to: [], body: "Use German", key: "a" });
    yield* TestClock.adjust("500 millis");
    assert.isNotNull((yield* look).member("lead")?.sendingSeq);
    yield* stop;

    engine.broken.sends = false;
    const next = yield* boot(engine);
    assert.equal(engine.told("lead").length, 1);
    assert.include(engine.told("lead")[0], "Use German");
    yield* next.stop;
    const { swarms: again } = yield* boot(engine);
    // The same request after both restarts still writes nothing twice.
    yield* again.start({ botId: master.id, goal: "Ship it", clientRequestId: "ask-1" });
    yield* TestClock.adjust("1 minute");
    assert.equal(engine.told("lead").length, 1);
    assert.equal(engine.launches.length, 2);
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.effect("honors a transport failure that explicitly forbids retry", () =>
  Effect.gen(function* () {
    const { engine, team, look } = yield* withSwarm();
    yield* team("api");
    yield* engine.fails("api", { class: "transport_error", retryable: false });
    yield* TestClock.adjust("1 minute");
    assert.equal((yield* look).state("api"), "failed");
    assert.isEmpty(engine.told("api"));
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.effect(
  "rests a member at its usage limit until it ends, or an hour where nobody knows when",
  () =>
    Effect.gen(function* () {
      const { engine, id, look, swarms, team } = yield* withSwarm();
      yield* team("api", "page");
      yield* engine.says("lead", "Waiting.");
      const resetAt = DateTime.formatIso(DateTime.add(yield* DateTime.now, { minutes: 90 }));
      yield* engine.fails("api", { class: "usage_limit", resetAt });
      yield* engine.fails("page", { class: "usage_limit" });
      assert.deepEqual(
        [(yield* look).state("api"), (yield* look).state("page")],
        ["paused", "paused"],
      );
      // Another account may take over in a moment, so the lead is not troubled at once.
      assert.deepEqual(engine.told("lead"), []);
      yield* TestClock.adjust("20 seconds");
      const news = engine.told("lead").join("\n");
      assert.include(news, "@api reached a usage limit");
      assert.include(news, "Nobody knows when it ends.");
      yield* TestClock.adjust("50 minutes");
      assert.deepEqual([engine.told("api").length, engine.told("page").length], [0, 0]);
      yield* TestClock.adjust("11 minutes");
      assert.deepEqual([engine.told("api").length, engine.told("page").length], [0, 1]);
      const heard = engine.told("lead").length;
      yield* engine.fails("page", { class: "usage_limit" });
      yield* TestClock.adjust("30 minutes");
      assert.deepEqual([engine.told("api").length, engine.told("page").length], [1, 1]);
      assert.include(engine.told("api")[0], "cut short");
      yield* TestClock.adjust("31 minutes");
      assert.equal(engine.told("page").length, 2);
      assert.equal(engine.told("lead").length, heard);

      yield* engine.fails("page", { class: "usage_limit" });
      yield* TestClock.adjust("1 minute");
      yield* swarms.controlMember({ swarmId: id, handle: "page", action: "retry" }, "owner");
      yield* TestClock.adjust("1 second");
      assert.equal(engine.told("page").length, 3);
      assert.equal((yield* look).state("page"), "working");
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.effect("lets a member ask once an hour after it was refused over and over", () =>
  Effect.gen(function* () {
    const { engine, look, team } = yield* withSwarm();
    yield* team("api");
    let refusals = 0;
    for (; refusals < 30 && (yield* look).state("api") === "working"; refusals += 1) {
      const resetAt = DateTime.formatIso(DateTime.add(yield* DateTime.now, { minutes: 1 }));
      yield* engine.fails("api", { class: "usage_limit", resetAt });
      yield* TestClock.adjust("2 minutes");
    }
    assert.equal(refusals, 20);
    assert.equal((yield* look).state("api"), "paused");
    yield* TestClock.adjust("1 hour");
    assert.equal((yield* look).state("api"), "working");
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.effect("halts everyone on stop and lets each go on where it was on resume", () =>
  Effect.gen(function* () {
    const { engine, id, look, swarms, team } = yield* withSwarm();
    yield* team("api", "page");
    yield* swarms.control({ swarmId: id, action: "stop" });
    yield* TestClock.adjust("1 hour");
    assert.deepEqual(engine.interrupted.toSorted(), ["api", "lead", "page"]);
    assert.deepEqual(engine.sends, []);
    assert.equal((yield* look).status, "stopped");

    yield* swarms.control({ swarmId: id, action: "resume" });
    yield* TestClock.adjust("1 second");
    for (const handle of ["lead", "api", "page"]) {
      assert.equal(engine.told(handle).length, 1);
      assert.include(engine.told(handle)[0], "cut short");
    }
    assert.equal((yield* look).workingCount, 3);
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.effect("answers the owner after its ending, and goes on once that is new work", () =>
  Effect.gen(function* () {
    const { engine, id, look, swarms, team } = yield* withSwarm();
    yield* team("api");
    yield* engine.says("lead", "Waiting.");
    yield* engine.says("api", "Built.");
    yield* swarms.finish(id, { outcome: "achieved", report: "All good." });
    yield* engine.says("lead", "I ended the swarm.");
    const { endedAt } = yield* look;

    yield* swarms.post({ swarmId: id, from: "owner", to: [], body: "How many files?", key: "a" });
    yield* TestClock.adjust("1 second");
    const handed = engine.told("lead").length;
    yield* engine.says("lead", "Three files.");
    const answered = yield* look;
    assert.equal(answered.posts.at(-1)?.body, "Three files.");
    assert.equal(answered.status, "done");
    assert.equal(answered.endedAt, endedAt);
    assert.equal(engine.told("lead").length, handed);

    yield* swarms.post({ swarmId: id, from: "owner", to: [], body: "Add a footer", key: "b" });
    yield* TestClock.adjust("1 second");
    const open = yield* look;
    assert.equal(open.status, "running");
    assert.equal(open.report, "All good.");
    assert.equal(open.posts.at(-1)?.body, "Add a footer");
    assert.include(engine.told("lead").at(-1), "Add a footer");
    assert.notInclude(open.posts.map((post) => post.body).join("\n"), "I ended the swarm.");

    // The lead takes the member back, which still has its conversation.
    yield* team("api");
    assert.equal(engine.launches.length, 2);
    assert.include(engine.told("api").at(-1), "Build api");
    yield* engine.says("lead", "Waiting.");
    yield* engine.says("api", "Added.");
    yield* engine.says("lead", "Good.");
    assert.equal((yield* look).status, "running");
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.effect("lets no more members work at once than the owner allowed", () =>
  Effect.gen(function* () {
    const { engine, look, team } = yield* withSwarm({ maxWorking: 1 });
    yield* team("api", "page");
    assert.equal(engine.launches.length, 2);
    assert.equal((yield* look).member("page")?.heldBy, "slot");
    yield* engine.says("api", "Built.");
    assert.equal(engine.launches.at(-1)?.swarm?.handle, "page");
    assert.equal((yield* look).member("page")?.heldBy, null);
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.effect(
  "uses a configured role route only for unnamed models and warns on equivalent paths",
  () =>
    Effect.gen(function* () {
      const { engine, id, look, swarms } = yield* withSwarm();
      const { warnings } = yield* swarms.addMembers(id, [
        { name: "alpha", role: "Review", brief: "Review", paths: ["src/lib"] },
        {
          name: "beta",
          role: "review",
          brief: "Review",
          paths: ["SRC\\.\\lib//file.ts"],
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "explicit" },
        },
        { name: "gamma", role: "design", brief: "Design", paths: ["src/library"] },
        { name: "delta", role: "Review", brief: "Two", paths: ["test", "docs"] },
      ]);
      const state = yield* look;
      assert.equal(state.member("alpha")?.modelSelection.model, "review-model");
      assert.equal(state.member("beta")?.modelSelection.model, "explicit");
      assert.equal(state.member("gamma")?.modelSelection.model, "gpt-6");
      assert.lengthOf(warnings, 1);
      assert.include(warnings[0]!, "@alpha");
      assert.equal(state.member("delta")?.modelSelection.model, "multi-model");
      yield* TestClock.adjust("1 second");
      assert.equal((yield* look).member("beta")?.heldBy, "slot");
      assert.equal((yield* look).state("gamma"), "working");
      yield* engine.says("alpha", "Reviewed");
      assert.equal(engine.launches.at(-1)?.swarm?.handle, "beta");
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.effect("starts a member on the model the lead named, and changes it only when named again", () =>
  Effect.gen(function* () {
    const { engine, id, look, swarms } = yield* withSwarm();
    const add = (instanceId?: string) =>
      swarms
        .addMembers(id, [
          {
            name: "api",
            role: "Builds the API",
            brief: "Build it",
            ...(instanceId === undefined
              ? {}
              : {
                  modelSelection: {
                    instanceId: ProviderInstanceId.make(instanceId),
                    model: "named",
                  },
                }),
          },
        ])
        .pipe(Effect.andThen(TestClock.adjust("1 second")));
    const leave = swarms.controlMember({ swarmId: id, handle: "api", action: "retire" }, "lead");
    const runsOn = Effect.map(look, (swarm) => swarm.member("api")?.modelSelection.instanceId);

    yield* add("claude-work");
    assert.equal(engine.launches.at(-1)?.modelSelection.instanceId, "claude-work");
    yield* leave;
    yield* add();
    assert.equal(yield* runsOn, "claude-work");
    yield* engine.says("api", "Built.");
    yield* leave;
    yield* add("antigravity");
    assert.equal(yield* runsOn, "antigravity");
    // It came back to its own conversation, so the model had to change there.
    assert.equal(engine.launches.length, 2);
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.effect("asks a lead that forgot to go on, and then leaves it to the owner", () =>
  Effect.gen(function* () {
    const { engine, look } = yield* withSwarm();
    yield* engine.says("lead", "Let me think about it.");
    assert.equal(engine.told("lead").length, 1);
    yield* engine.says("lead", "Hm.");
    yield* engine.says("lead", "Hm.");
    yield* TestClock.adjust("1 day");
    assert.equal(engine.told("lead").length, 2);
    const quiet = yield* look;
    assert.isTrue(quiet.stalled);
    assert.deepEqual(quiet.posts.at(-1)?.to, ["owner"]);
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.effect("tells the lead that its members only talk, and pauses them when they keep at it", () =>
  Effect.gen(function* () {
    const { engine, id, look, swarms, team } = yield* withSwarm();
    yield* team("api", "page");
    yield* engine.says("lead", "Waiting.");
    let said = 0;
    const talk = (count: number) =>
      Effect.repeat(
        Effect.suspend(() => {
          said += 1;
          const [from, to] = said % 2 === 0 ? ["api", "page"] : ["page", "api"];
          return swarms.post({ swarmId: id, from, to: [to], body: "And you?", key: `${said}` });
        }),
        { times: count - 1 },
      ).pipe(Effect.andThen(TestClock.adjust("1 second")));

    yield* talk(50);
    assert.equal(engine.told("lead").length, 1);
    assert.include(engine.told("lead")[0], "most of them @page and @api");
    // Work that got done makes room for as much talk again.
    yield* swarms.setTask(id, "api", { title: "Agree on the format", state: "done" });
    yield* talk(50);
    assert.equal((yield* look).status, "running");
    assert.equal(engine.told("lead").length, 2);

    yield* talk(30);
    const paused = yield* look;
    assert.deepEqual([paused.status, paused.stalled], ["stopped", true]);
    assert.deepEqual(paused.posts.at(-1)?.to, ["owner"]);
    assert.deepEqual(engine.interrupted.toSorted(), ["api", "lead", "page"]);

    yield* swarms.control({ swarmId: id, action: "resume" });
    yield* talk(20);
    assert.equal((yield* look).status, "running");
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.effect("keeps what a member could not be told until it can be reached again", () =>
  Effect.gen(function* () {
    const { engine, id, look, swarms, team } = yield* withSwarm();
    yield* team("api");
    yield* engine.says("lead", "Waiting.");
    yield* engine.says("api", "Built.");
    yield* engine.says("lead", "Good.");
    engine.broken.sends = true;
    yield* swarms.post({ swarmId: id, from: "owner", to: ["api"], body: "Use tabs", key: "c" });
    yield* TestClock.adjust("1 hour");
    assert.equal((yield* look).state("api"), "failed");
    engine.broken.sends = false;
    yield* swarms.controlMember({ swarmId: id, handle: "api", action: "retry" }, "owner");
    yield* TestClock.adjust("1 second");
    assert.include(engine.told("api").at(-1), "Use tabs");
    assert.equal((yield* look).state("api"), "working");
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.effect("gives a watcher the whole swarm once, then what changed, and deletes all of it", () =>
  Effect.gen(function* () {
    const { id, store, swarms, team } = yield* withSwarm();
    yield* team("api");
    const watching = yield* store
      .watch(id)
      .pipe(Stream.take(2), Stream.runCollect, Effect.forkScoped);
    yield* TestClock.adjust("1 second");
    yield* swarms.setTask(id, "api", { title: "Write the docs" });
    yield* TestClock.adjust("1 second");
    const [whole, change] = yield* Fiber.join(watching);
    assert.deepEqual([whole?.reset, whole?.members.length, whole?.posts.length], [true, 2, 2]);
    assert.deepEqual([change?.reset, change?.members.length, change?.posts.length], [false, 0, 0]);
    assert.deepEqual(
      change?.tasks.map((task) => task.title),
      ["Write the docs"],
    );

    yield* swarms.control({ swarmId: id, action: "stop" });
    yield* swarms.control({ swarmId: id, action: "delete" });
    const sql = yield* SqlClient.SqlClient;
    assert.deepEqual(yield* sql`SELECT row_id FROM live_swarm_rows`, []);
    assert.deepEqual(yield* store.list, []);
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);
