import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** Bots set up routines too: the turn that did it last, and whether the instruction is a bot's. */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`ALTER TABLE bot_routines ADD COLUMN changed_in_task_id TEXT`;
  yield* sql`ALTER TABLE bot_routines ADD COLUMN written_by_bot INTEGER NOT NULL DEFAULT 0`;
});
