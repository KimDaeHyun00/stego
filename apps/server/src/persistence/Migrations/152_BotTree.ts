import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// One bot over every project, held to one active by the index. A suggestion can ask for a new
// bot, and a task remembers which assignment it carries on, so the answer to work that a bot
// handed further down still climbs back to whoever assigned it.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`CREATE UNIQUE INDEX bots_one_chief ON bots(role) WHERE role = 'chief' AND archived_at IS NULL`;
  yield* sql`ALTER TABLE bot_suggestions ADD COLUMN hire_json TEXT`;
  yield* sql`ALTER TABLE bot_tasks ADD COLUMN continues_task_id TEXT`;
  yield* sql`CREATE INDEX bot_tasks_continues ON bot_tasks(continues_task_id) WHERE continues_task_id IS NOT NULL`;
});
