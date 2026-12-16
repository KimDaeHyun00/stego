import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Routines are owner-scheduled recurring instructions for one bot. Firing enqueues into the
// bot's own task queue, so the table tracks only the schedule and the dispatch outcome — the
// work itself lives in bot_tasks like any other assignment. The due index mirrors
// scheduled_tasks: enabled rows ordered by their precomputed next run.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE bot_routines (
      routine_id TEXT PRIMARY KEY,
      bot_id TEXT NOT NULL,
      name TEXT NOT NULL,
      instruction TEXT NOT NULL,
      enabled INTEGER NOT NULL,
      schedule_json TEXT NOT NULL,
      next_run_at TEXT,
      last_run_at TEXT,
      last_run_status TEXT NOT NULL DEFAULT 'never',
      last_run_error TEXT,
      run_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX bot_routines_bot ON bot_routines (bot_id)`;
  yield* sql`CREATE INDEX bot_routines_due ON bot_routines (enabled, next_run_at)`;
});
