import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Per-task burn needs the moment execution actually began, not the enqueue time: a task that
// waited in the queue for an hour would otherwise swallow the previous task's turns. The
// dispatcher stamps started_at in the same atomic claim that flips the status. Rows that ran
// before this column existed backfill to created_at — approximate, but only for history.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`ALTER TABLE bot_tasks ADD COLUMN started_at TEXT`;
  yield* sql`
    UPDATE bot_tasks
    SET started_at = created_at
    WHERE status IN ('planning', 'active', 'awaiting_approval', 'done', 'failed', 'cancelled')
  `;
});
