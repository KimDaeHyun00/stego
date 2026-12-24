import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// A live swarm and what belongs to it: its members, board, tasks and work groups. Rows hold their
// record as JSON, as thread projections do, because a swarm is only ever read whole.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE live_swarms (
      swarm_id TEXT PRIMARY KEY,
      bot_id TEXT NOT NULL,
      status TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX live_swarms_created ON live_swarms (created_at)`;
  yield* sql`
    CREATE TABLE live_swarm_rows (
      swarm_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      row_id TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      PRIMARY KEY (swarm_id, kind, row_id)
    )
  `;
});
