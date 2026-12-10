import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Completion outcomes are separate from queue status: status says where the task is in the queue,
// while the outcome records how the finished turn is allowed to be interpreted.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`ALTER TABLE bot_tasks ADD COLUMN outcome TEXT`;
  yield* sql`ALTER TABLE bot_tasks ADD COLUMN outcome_detail_json TEXT`;
  // Rows completed before receipts existed were never verified: done only meant the turn ended.
  yield* sql`UPDATE bot_tasks SET outcome = 'completed_unverified' WHERE status = 'done'`;
  yield* sql`UPDATE bot_tasks SET outcome = 'failed' WHERE status = 'failed'`;
  yield* sql`UPDATE bot_tasks SET outcome = 'cancelled' WHERE status = 'cancelled'`;
});
