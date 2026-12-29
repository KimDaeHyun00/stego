import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * What the text generation model wrote about the user's requests and links. It is conversation text,
 * so it is kept by conversation and goes with it.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE work_notes (
      entry_id TEXT PRIMARY KEY,
      thread_id TEXT,
      bot_id TEXT,
      swarm_id TEXT,
      basis TEXT NOT NULL,
      note_json TEXT
    )
  `;
  yield* sql`CREATE INDEX idx_work_notes_thread_id ON work_notes(thread_id)`;
  yield* sql`ALTER TABLE work_link_sources ADD COLUMN note_json TEXT`;

  // Names and words beside a link are read better now. The list reads links again that nobody
  // edited or hid.
  yield* sql`
    DELETE FROM work_link_sources
    WHERE link_id IN (
      SELECT link_id FROM work_links
      WHERE own_name IS NULL AND own_about IS NULL AND own_kind IS NULL AND hidden_at IS NULL
    )
  `;
  yield* sql`DELETE FROM work_link_cursors`;
});
