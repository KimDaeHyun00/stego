import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// At most one active master per project, enforced by the partial index rather than application
// code. Pre-role teams backfill their longest-serving active bot as master. The lineage columns
// report delegated work back to its assigner; one report per delegated task stays unique because
// reconciliation scans insert them and can race or retry.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`ALTER TABLE bots ADD COLUMN role TEXT NOT NULL DEFAULT 'teammate'`;
  yield* sql`
    UPDATE bots
    SET role = 'master'
    WHERE bot_id IN (
      SELECT bot_id
      FROM (
        SELECT
          bot_id,
          ROW_NUMBER() OVER (PARTITION BY project_id ORDER BY created_at ASC, bot_id ASC) AS seniority
        FROM bots
        WHERE archived_at IS NULL
      )
      WHERE seniority = 1
    )
  `;
  yield* sql`CREATE UNIQUE INDEX bots_one_master ON bots(project_id) WHERE role = 'master' AND archived_at IS NULL`;
  yield* sql`ALTER TABLE bot_tasks ADD COLUMN delegated_by_task_id TEXT`;
  yield* sql`ALTER TABLE bot_tasks ADD COLUMN report_for_task_id TEXT`;
  yield* sql`CREATE INDEX bot_tasks_delegated_by ON bot_tasks(delegated_by_task_id) WHERE delegated_by_task_id IS NOT NULL`;
  yield* sql`CREATE UNIQUE INDEX bot_one_report ON bot_tasks(report_for_task_id) WHERE report_for_task_id IS NOT NULL`;
});
