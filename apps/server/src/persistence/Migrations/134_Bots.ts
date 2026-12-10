import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Bots are durable agents a user assigns work to; the queue rows of bot_tasks order by their
// per-bot ordinal, which allocation never reuses, so history keeps its place when a task ends.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE bots (
      bot_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      purpose TEXT NOT NULL,
      avatar_seed TEXT NOT NULL,
      avatar_hue INTEGER NOT NULL,
      project_id TEXT NOT NULL,
      model_selection_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      archived_at TEXT
    )
  `;

  yield* sql`
    CREATE TABLE bot_tasks (
      task_id TEXT PRIMARY KEY,
      bot_id TEXT NOT NULL,
      ordinal INTEGER NOT NULL,
      prompt TEXT NOT NULL,
      status TEXT NOT NULL,
      thread_id TEXT,
      created_at TEXT NOT NULL,
      completed_at TEXT
    )
  `;
  yield* sql`CREATE UNIQUE INDEX bot_tasks_ordinal ON bot_tasks (bot_id, ordinal)`;
  yield* sql`CREATE INDEX bot_tasks_bot_status ON bot_tasks (bot_id, status)`;
});
