import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Null keeps the reviewer on the writer task's frozen selection; a stored selection is pinned
// exactly, so an unavailable reviewer never silently becomes the writer or the server default.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`ALTER TABLE bots ADD COLUMN review_model_selection_json TEXT`;
});
