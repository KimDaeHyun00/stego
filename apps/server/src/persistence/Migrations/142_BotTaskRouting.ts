import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Answers to a bot's open question are tasks themselves: the reply link and the model selection
// frozen at enqueue keep queued work immune to later settings edits and double answers.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`ALTER TABLE bot_tasks ADD COLUMN reply_to_task_id TEXT`;
  yield* sql`CREATE UNIQUE INDEX bot_one_reply ON bot_tasks(reply_to_task_id) WHERE reply_to_task_id IS NOT NULL AND status <> 'cancelled'`;
  yield* sql`ALTER TABLE bot_tasks ADD COLUMN model_selection_json TEXT`;
});
