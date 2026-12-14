import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// The model input a bot turn carries is server-owned operating text, not conversation. Keeping it
// out of the thread's message log is what lets the owner's request stay the only user-visible
// message while retries still replay byte-identical input. Keyed by the dispatch's deterministic
// message id, which the run already retains as `userMessageId`.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE bot_task_inputs (
      message_id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      phase TEXT NOT NULL,
      rendered_input TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX bot_task_inputs_task ON bot_task_inputs (task_id)`;
});
