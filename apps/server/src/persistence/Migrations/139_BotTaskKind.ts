import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Everything written before the chat/task split was tracked work, so existing rows read as
// `task`. The reply excerpt is what lets the owner-facing conversation render from the queue
// alone instead of reaching back into execution threads.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`ALTER TABLE bot_tasks ADD COLUMN kind TEXT NOT NULL DEFAULT 'task'`;
  yield* sql`ALTER TABLE bot_tasks ADD COLUMN reply_excerpt TEXT`;
});
