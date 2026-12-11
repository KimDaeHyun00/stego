import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// The gate is opt-in per bot; existing bots and tasks keep the direct zero-config path.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`ALTER TABLE bots ADD COLUMN plan_gate INTEGER NOT NULL DEFAULT 0`;
  yield* sql`ALTER TABLE bot_tasks ADD COLUMN plan_text TEXT`;
});
