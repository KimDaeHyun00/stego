import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Null means the bot defines no explicit per-job swarm routes (master swarms still ride the bot's
// default model selection and any active teammates in the same project).
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`ALTER TABLE bots ADD COLUMN swarm_routes_json TEXT`;
});
