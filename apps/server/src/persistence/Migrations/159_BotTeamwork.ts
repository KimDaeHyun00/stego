import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** What bots do to each other's work besides handing it on and reporting on it. */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // Who stopped it for good, and why. What carries this must not start any more.
  yield* sql`ALTER TABLE bot_tasks ADD COLUMN stop_json TEXT`;
  // The turn of the same bot that read this one along with its own.
  yield* sql`ALTER TABLE bot_tasks ADD COLUMN joined_task_id TEXT`;
  yield* sql`CREATE INDEX bot_tasks_joined ON bot_tasks(joined_task_id) WHERE joined_task_id IS NOT NULL`;
  // A report from the middle of the work. Its turn still owes the one at the end.
  yield* sql`ALTER TABLE bot_tasks ADD COLUMN interim INTEGER NOT NULL DEFAULT 0`;
  yield* sql`DROP INDEX bot_one_report`;
  yield* sql`
    CREATE UNIQUE INDEX bot_one_report ON bot_tasks(report_for_task_id)
    WHERE report_for_task_id IS NOT NULL AND interim = 0
  `;
});
