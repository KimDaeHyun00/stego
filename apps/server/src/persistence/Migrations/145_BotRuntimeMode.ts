import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// How far one bot's unattended work may go before a human approves. The default matches what
// task dispatch always used, so existing bots change nothing until the owner chooses otherwise.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`ALTER TABLE bots ADD COLUMN runtime_mode TEXT NOT NULL DEFAULT 'full-access'`;
});
