import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** Creates the project_memory_items table and indexes for tiered persistent project memory. */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS project_memory_items (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      tier TEXT NOT NULL CHECK (tier IN ('core', 'recall')),
      kind TEXT NOT NULL CHECK (
        kind IN ('decision', 'failure', 'plan', 'compaction_snapshot', 'guardrail', 'manual')
      ),
      author TEXT NOT NULL CHECK (author IN ('human', 'system')),
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      paths_json TEXT NOT NULL DEFAULT '[]',
      source_thread_id TEXT,
      source_run_id TEXT,
      confidence REAL NOT NULL DEFAULT 1.0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      last_used_at TEXT,
      expires_at TEXT
    )
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_project_memory_items_project_tier_updated
      ON project_memory_items(project_id, tier, updated_at DESC)
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_project_memory_items_expires_at
      ON project_memory_items(expires_at)
      WHERE expires_at IS NOT NULL
  `;
});
