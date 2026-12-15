import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Threads a bot worked in before ownership markers existed must behave as owned. Both stores
// take the stamp because a rebuild replays the events; the latest binding wins.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    UPDATE orchestration_v2_projection_threads
    SET payload_json = json_set(
      payload_json,
      '$.botId',
      (
        SELECT bot_id FROM bot_tasks
        WHERE bot_tasks.thread_id = orchestration_v2_projection_threads.thread_id
        ORDER BY ordinal DESC
        LIMIT 1
      )
    )
    WHERE json_valid(payload_json)
      AND json_type(payload_json, '$.botId') IS NULL
      AND EXISTS (
        SELECT 1 FROM bot_tasks
        WHERE bot_tasks.thread_id = orchestration_v2_projection_threads.thread_id
      )
  `;

  yield* sql`
    UPDATE orchestration_events
    SET payload_json = json_set(
      payload_json,
      '$.botId',
      (
        SELECT bot_id FROM bot_tasks
        WHERE bot_tasks.thread_id = orchestration_events.stream_id
        ORDER BY ordinal DESC
        LIMIT 1
      )
    )
    WHERE application_event_version = 2
      AND aggregate_kind = 'thread'
      AND event_type = 'thread.created'
      AND json_valid(payload_json)
      AND json_type(payload_json, '$.botId') IS NULL
      AND EXISTS (
        SELECT 1 FROM bot_tasks
        WHERE bot_tasks.thread_id = orchestration_events.stream_id
      )
  `;
});
