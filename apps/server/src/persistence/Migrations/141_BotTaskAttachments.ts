import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// A task's attachments are durable task state: claimed at enqueue, they survive the queue wait
// and reach both the initial launch and the approved execution turn byte-identically.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`ALTER TABLE bot_tasks ADD COLUMN attachments_json TEXT`;
});
