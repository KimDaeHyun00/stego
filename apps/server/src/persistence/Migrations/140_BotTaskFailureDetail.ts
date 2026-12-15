import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Turns can fail for reasons the owner must see — a provider error, a usage limit, a transport
// failure. The provider already reports a structured, redacted failure; the task keeps a copy so
// the conversation renders it without reaching back into execution threads.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`ALTER TABLE bot_tasks ADD COLUMN failure_detail TEXT`;
});
