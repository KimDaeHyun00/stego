import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// What a bot keeps between turns, as its owner approved it: the text here counts, the file in the
// bot's home mirrors it, and a difference between the two waits for the owner as a suggestion.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`ALTER TABLE bot_suggestions ADD COLUMN learn_json TEXT`;
  yield* sql`
    CREATE TABLE bot_files (
      bot_id TEXT NOT NULL,
      path TEXT NOT NULL,
      content TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (bot_id, path)
    )
  `;
});
