import { assert, it } from "@effect/vitest";
import { ScheduledTaskId, type WorkLogSnapshot } from "@stego-dev/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as BotChangeEvents from "../bots/BotChangeEvents.ts";
import * as WorkLog from "./WorkLog.ts";
import * as WorkRecordTestkit from "./workRecord.testkit.ts";

const layerWith = (answer?: (prompt: string) => unknown) =>
  WorkLog.layer.pipe(
    Layer.provide(WorkRecordTestkit.layerNotes(answer)),
    Layer.provideMerge(BotChangeEvents.layer),
    Layer.provideMerge(WorkRecordTestkit.layer),
  );
const layer = layerWith();

const read = Effect.map(
  Effect.flatMap(WorkLog.WorkLog, (log) => log.read({ limit: 60 })),
  ({ items }) =>
    items.map(({ followUps, instruction, state, summary }) => ({
      instruction,
      state,
      summary,
      followUps,
    })),
);

it.effect("keeps one row for a request and the short replies that carried it on", () =>
  Effect.gen(function* () {
    const { session, turn } = yield* WorkRecordTestkit.makeConversations;
    const threadId = yield* session("search");
    yield* turn({
      threadId,
      id: "ask",
      ordinal: 1,
      minute: 1,
      text: "Add a search box to the sidebar",
      status: "completed",
      answer: "I can add it above the list. Shall I start?",
    });
    yield* turn({
      threadId,
      id: "go",
      ordinal: 2,
      minute: 5,
      text: "네, 진행해",
      status: "completed",
      answer: "## Result\n\nThe sidebar has a search box now. It filters while you type.",
    });
    yield* turn({
      threadId,
      id: "broken",
      ordinal: 3,
      minute: 9,
      text: "Now deploy it to staging",
      status: "failed",
      failure: "The staging server refused the connection.",
    });
    yield* turn({
      threadId,
      id: "last",
      ordinal: 4,
      minute: 12,
      text: "Write the release notes",
      status: "running",
    });
    const sql = yield* SqlClient.SqlClient;
    const steps = [{ id: "one", text: "Add search", status: "completed" as const }];
    yield* sql`INSERT INTO orchestration_v2_projection_plans
      (plan_id,thread_id,run_id,node_id,kind,status,payload_json)
      VALUES ('plan:ask',${threadId},'run:ask','node:ask','todo_list','completed',${JSON.stringify({ steps })})`;
    const snapshot = yield* (yield* WorkLog.WorkLog).read({ limit: 60 });
    assert.deepEqual(snapshot.items.find((item) => item.id === "run:ask")?.steps, steps);
    assert.deepEqual(yield* read, [
      { instruction: "Write the release notes", state: "working", summary: null, followUps: 0 },
      {
        instruction: "Now deploy it to staging",
        state: "failed",
        summary: "The staging server refused the connection.",
        followUps: 0,
      },
      {
        instruction: "Add a search box to the sidebar",
        state: "done",
        summary: "The sidebar has a search box now. It filters while you type.",
        followUps: 1,
      },
    ]);
  }).pipe(Effect.provide(layer)),
);

it.effect("keeps a finished request as it was when the conversation is compacted", () =>
  Effect.gen(function* () {
    const { session, turn } = yield* WorkRecordTestkit.makeConversations;
    const threadId = yield* session("long");
    yield* turn({
      threadId,
      id: "ask",
      ordinal: 1,
      minute: 1,
      text: "Fix the login page",
      status: "completed",
      answer: "The login page works again in every browser.",
    });
    const compact = { threadId, text: "/compact" };
    yield* turn({
      ...compact,
      id: "automatic",
      ordinal: 2,
      minute: 3,
      status: "failed",
      failure: "Not enough messages to compact.",
      message: { createdBy: "agent", creationSource: "server" },
    });
    yield* turn({ ...compact, id: "own", ordinal: 3, minute: 5, status: "running" });
    assert.deepEqual(yield* read, [
      {
        instruction: "Fix the login page",
        state: "done",
        summary: "The login page works again in every browser.",
        followUps: 0,
      },
    ]);
  }).pipe(Effect.provide(layer)),
);

it.effect("lists only what the user asked for themselves", () =>
  Effect.gen(function* () {
    const { bot, session, swarm, task, turn } = yield* WorkRecordTestkit.makeConversations;
    const own = yield* session("own");
    const asked = { ordinal: 1, minute: 1, status: "completed" } as const;
    yield* turn({ ...asked, threadId: own, id: "own", text: "Fix the login page" });
    yield* turn({
      ...asked,
      threadId: own,
      id: "nightly",
      ordinal: 2,
      minute: 2,
      text: "Check the nightly build",
      message: { scheduledTaskId: ScheduledTaskId.make("schedule:nightly") },
    });
    const helper = yield* session("helper", {
      lineage: { parentThreadId: own, relationshipToParent: "subagent", rootThreadId: own },
    });
    yield* turn({ ...asked, threadId: helper, id: "helper", text: "Read the auth module" });
    yield* bot("bot:ada", "Ada");
    const row = { botId: "bot:ada", status: "done" };
    yield* task({ ...row, id: "task:own", minute: 3, prompt: "Watch the error rate" });
    yield* task({
      ...row,
      id: "task:routine",
      minute: 4,
      prompt: "Morning report",
      row: { routine_id: "routine:morning" },
    });
    yield* task({
      ...row,
      id: "task:part",
      minute: 5,
      prompt: "Check the API part",
      row: { delegated_by_task_id: "task:own" },
    });
    const team = { botId: "bot:ada", minute: 6 };
    yield* swarm({ ...team, id: "swarm:own", goal: "Port the app to Vue" });
    yield* swarm({ ...team, id: "swarm:bot", goal: "Compare both ports", byBot: true });
    assert.deepEqual(
      (yield* read).map((item) => item.instruction),
      ["Port the app to Vue", "Watch the error rate", "Fix the login page"],
    );
  }).pipe(Effect.provide(layer)),
);

it.effect("follows a bot's task through its questions, parts and receipt", () =>
  Effect.gen(function* () {
    const { bot, task } = yield* WorkRecordTestkit.makeConversations;
    const sql = yield* SqlClient.SqlClient;
    yield* bot("bot:ada", "Ada");
    yield* bot("bot:ben", "Ben");
    const state = Effect.map(read, (items) => items.map((item) => [item.state, item.summary]));
    yield* task({
      id: "task:ask",
      botId: "bot:ada",
      minute: 1,
      prompt: "Move the exports to the new API",
      status: "done",
      row: { outcome: "needs_input", reply_excerpt: "Which API version should I target?" },
    });
    assert.deepEqual(yield* state, [["needs_you", "Which API version should I target?"]]);

    yield* task({
      id: "task:answer",
      botId: "bot:ada",
      minute: 2,
      prompt: "Version 3",
      status: "done",
      row: { reply_to_task_id: "task:ask", outcome: "done" },
    });
    yield* task({
      id: "task:part",
      botId: "bot:ben",
      minute: 3,
      prompt: "Move the CSV export",
      status: "active",
      row: { delegated_by_task_id: "task:answer" },
    });
    assert.deepEqual(yield* state, [["working", null]]);

    yield* sql`UPDATE bot_tasks SET status = 'done' WHERE task_id = 'task:part'`;
    yield* task({
      id: "task:report",
      botId: "bot:ada",
      minute: 4,
      prompt: "Ben reports",
      status: "done",
      row: {
        report_for_task_id: "task:part",
        outcome: "verified",
        reply_excerpt: "Both exports use version 3 now.",
      },
    });
    const { items } = yield* (yield* WorkLog.WorkLog).read({ limit: 60 });
    assert.lengthOf(items, 1);
    assert.deepInclude(items[0], {
      state: "done",
      verified: true,
      summary: "Both exports use version 3 now.",
      followUps: 1,
    });

    // A turn its bot had set aside goes on after the report, and then has the last word.
    yield* sql`UPDATE bot_tasks SET status = 'queued' WHERE task_id = 'task:answer'`;
    assert.deepEqual(yield* state, [["working", null]]);
    yield* sql`
      UPDATE bot_tasks
      SET status = 'done', started_at = '2099-01-01T00:00:00.000Z', reply_excerpt = 'All moved.'
      WHERE task_id = 'task:answer'
    `;
    assert.deepEqual(yield* state, [["done", "All moved."]]);
  }).pipe(Effect.provide(layer)),
);

it.effect("tells a subscriber when the work moves on", () =>
  Effect.gen(function* () {
    const { session, turn } = yield* WorkRecordTestkit.makeConversations;
    const threadId = yield* session("live");
    const ask = { threadId, id: "ask", ordinal: 1, minute: 1, text: "Fix the login page" };
    yield* turn({ ...ask, status: "running" });
    const seen = yield* Queue.unbounded<ReadonlyArray<string>>();
    yield* (yield* WorkLog.WorkLog).subscribe({ limit: 60 }).pipe(
      Stream.runForEach(({ items }) =>
        Queue.offer(
          seen,
          items.map((item) => item.state),
        ),
      ),
      Effect.forkScoped({ startImmediately: true }),
    );
    assert.deepEqual(yield* Queue.take(seen), ["working"]);
    yield* TestClock.adjust("1 second");
    yield* turn({ ...ask, status: "completed" });
    assert.deepEqual(yield* Queue.take(seen), ["done"]);
  }).pipe(Effect.provide(layer)),
);

it.effect("names a request in few words, and says what came of it once it has ended", () =>
  Effect.gen(function* () {
    const { deleteSession, session, turn } = yield* WorkRecordTestkit.makeConversations;
    const sql = yield* SqlClient.SqlClient;
    const threadId = yield* session("noted");
    const ask = { threadId, id: "ask", ordinal: 1, minute: 1, text: "Fix the login page please" };
    yield* turn({ ...ask, status: "running" });
    const seen = yield* Queue.unbounded<WorkLogSnapshot>();
    yield* (yield* WorkLog.WorkLog).subscribe({ limit: 60 }).pipe(
      Stream.runForEach((snapshot) => Queue.offer(seen, snapshot)),
      Effect.forkScoped({ startImmediately: true }),
    );
    // The user's own words stand there until the model has answered.
    const first = yield* Queue.take(seen);
    assert.isTrue(first.tidying);
    assert.isUndefined(first.items[0]!.note);
    yield* TestClock.adjust("1 second");
    const named = yield* Queue.take(seen);
    assert.isUndefined(named.tidying);
    assert.deepInclude(named.items[0]!.note, { title: "Login page", summary: "" });

    yield* turn({ ...ask, status: "completed", answer: "People can sign in again." });
    yield* TestClock.adjust("1 second");
    assert.deepInclude((yield* Queue.take(seen)).items[0], { state: "done" });
    yield* TestClock.adjust("1 second");
    assert.deepInclude((yield* Queue.take(seen)).items[0]!.note, { summary: "Sign-in works" });

    yield* deleteSession(threadId);
    assert.deepEqual(yield* sql`SELECT entry_id FROM work_notes`, []);
  }).pipe(
    Effect.provide(
      layerWith((prompt) => ({
        notes: [
          {
            entry: 1,
            title: "Login page",
            summary: prompt.includes("People can sign in again.") ? "Sign-in works" : "",
            question: false,
            steps: [],
          },
        ],
      })),
    ),
  ),
);
