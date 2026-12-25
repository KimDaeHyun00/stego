import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// A deleted bot keeps its row, archived as well: work it was handed still has to report back to
// whoever assigned it, and a file call must not find the bot and create its home again.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`ALTER TABLE bots ADD COLUMN deleted_at TEXT`;
});
