import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * The user's standing work rules, the instructions waiting to become one, and the links they
 * handed over. Sources point at the conversation instead of copying its title, so a rename shows.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE work_rules (
      rule_id TEXT PRIMARY KEY,
      text TEXT NOT NULL,
      scope_project_id TEXT,
      code INTEGER NOT NULL,
      bots INTEGER NOT NULL,
      grants_json TEXT NOT NULL,
      enabled INTEGER NOT NULL,
      surface TEXT,
      thread_id TEXT,
      message_id TEXT,
      bot_id TEXT,
      bot_task_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE work_rule_suggestions (
      suggestion_id TEXT PRIMARY KEY,
      status TEXT NOT NULL CHECK (status IN ('pending', 'once', 'remembered', 'never')),
      text TEXT NOT NULL,
      text_key TEXT NOT NULL,
      topic TEXT NOT NULL,
      asks_json TEXT NOT NULL,
      surface TEXT NOT NULL,
      thread_id TEXT,
      message_id TEXT NOT NULL,
      bot_id TEXT,
      bot_task_id TEXT,
      created_at TEXT NOT NULL,
      decided_at TEXT,
      UNIQUE (message_id, text_key)
    )
  `;

  // What a conversation said about a link is kept with that conversation, so deleting it takes
  // everything it said along. Only what the user typed in the list itself belongs to the link.
  yield* sql`
    CREATE TABLE work_links (
      link_id TEXT PRIMARY KEY,
      url_key TEXT NOT NULL UNIQUE,
      own_name TEXT,
      own_about TEXT,
      own_kind TEXT,
      hidden_at TEXT
    )
  `;
  yield* sql`
    CREATE TABLE work_link_sources (
      link_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      surface TEXT NOT NULL,
      thread_id TEXT,
      run_id TEXT,
      bot_id TEXT,
      swarm_id TEXT,
      url TEXT NOT NULL,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      excerpt TEXT NOT NULL,
      about TEXT,
      given_at TEXT NOT NULL,
      answer_read INTEGER NOT NULL,
      PRIMARY KEY (link_id, source_id)
    )
  `;
  yield* sql`CREATE INDEX idx_work_link_sources_thread_id ON work_link_sources(thread_id)`;
  yield* sql`
    CREATE TRIGGER work_link_sources_delete
    AFTER DELETE ON work_link_sources
    WHEN NOT EXISTS (SELECT 1 FROM work_link_sources WHERE link_id = old.link_id)
    BEGIN
      DELETE FROM work_links WHERE link_id = old.link_id;
    END
  `;
  // How far each kind of conversation has been read for links; opening the list reads the rest.
  yield* sql`
    CREATE TABLE work_link_cursors (
      written_in TEXT PRIMARY KEY,
      read_at TEXT NOT NULL
    )
  `;

  // A routine's run and an owner's own request look the same in the queue without this.
  yield* sql`ALTER TABLE bot_tasks ADD COLUMN routine_id TEXT`;
  yield* sql`ALTER TABLE bot_tasks ADD COLUMN intent_check_json TEXT`;

  yield* sql`
    CREATE INDEX idx_orchestration_v2_projection_runs_requested_at
      ON orchestration_v2_projection_runs(requested_at)
  `;
  yield* sql`
    CREATE INDEX idx_orchestration_v2_projection_messages_user_updated_at
      ON orchestration_v2_projection_messages(updated_at, message_id) WHERE role = 'user'
  `;
  yield* sql`CREATE INDEX idx_bot_tasks_created_at ON bot_tasks(created_at, task_id)`;
});
