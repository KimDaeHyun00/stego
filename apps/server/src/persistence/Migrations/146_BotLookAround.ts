import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Look-around: a bot's periodic read-only scan for next steps. The config rides the bot row as
// JSON (absent means off, so existing bots change nothing); the bookkeeping columns sit outside
// it because the due scan filters on next_run_at. Suggestions are the scan's output: pending
// ones wait on the home surface, started and dismissed stay as history the next scan is told.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`ALTER TABLE bots ADD COLUMN look_around_json TEXT`;
  yield* sql`ALTER TABLE bots ADD COLUMN look_around_next_run_at TEXT`;
  yield* sql`ALTER TABLE bots ADD COLUMN look_around_last_run_at TEXT`;
  yield* sql`CREATE INDEX bots_look_around_due ON bots (look_around_next_run_at)`;

  yield* sql`
    CREATE TABLE bot_suggestions (
      suggestion_id TEXT PRIMARY KEY,
      bot_id TEXT NOT NULL,
      title TEXT NOT NULL,
      why TEXT NOT NULL,
      ask TEXT NOT NULL,
      link TEXT,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      decided_at TEXT
    )
  `;
  yield* sql`CREATE INDEX bot_suggestions_bot ON bot_suggestions (bot_id, status)`;
});
