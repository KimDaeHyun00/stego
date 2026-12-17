import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// The review gate parks a finished task in 'reviewing' instead of 'done' and queues a review
// task that a fresh thread of the same bot picks up. review_for_task_id links the review back
// to the work it inspects; review_round counts revision cycles so a looping disagreement ends
// instead of burning tokens forever.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`ALTER TABLE bots ADD COLUMN review_gate INTEGER NOT NULL DEFAULT 0`;
  yield* sql`ALTER TABLE bot_tasks ADD COLUMN review_round INTEGER NOT NULL DEFAULT 0`;
  yield* sql`ALTER TABLE bot_tasks ADD COLUMN review_for_task_id TEXT`;
  yield* sql`CREATE INDEX bot_tasks_review_for ON bot_tasks(review_for_task_id) WHERE review_for_task_id IS NOT NULL`;
});
