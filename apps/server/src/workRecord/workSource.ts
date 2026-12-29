import {
  BotId,
  BotTaskId,
  MessageId,
  ProjectId,
  ThreadId,
  type WorkSource,
  type WorkSurface,
} from "@stego-dev/contracts";

export interface WorkSourceRow {
  readonly surface: WorkSurface | null;
  readonly thread_id: string | null;
  readonly message_id: string | null;
  readonly bot_id: string | null;
  readonly bot_task_id: string | null;
  readonly source_title: string | null;
  readonly source_project_id: string | null;
}

/** Reads a `WorkSourceRow` from a table named `row`, with the names the conversation has now. */
export const WORK_SOURCE_COLUMNS = `
  row.surface,
  row.thread_id,
  row.message_id,
  row.bot_id,
  row.bot_task_id,
  CASE row.surface WHEN 'bot' THEN source_bot.name ELSE source_thread.title END AS source_title,
  CASE row.surface
    WHEN 'bot' THEN source_bot.project_id
    ELSE source_thread.project_id
  END AS source_project_id
`;

export const WORK_SOURCE_JOINS = `
  LEFT JOIN orchestration_v2_projection_threads AS source_thread
    ON source_thread.thread_id = row.thread_id AND source_thread.deleted_at IS NULL
  LEFT JOIN bots AS source_bot
    ON source_bot.bot_id = row.bot_id AND source_bot.deleted_at IS NULL
`;

/** The conversation behind a row, or null when it was deleted or there never was one. */
export function workSourceOf(row: WorkSourceRow): WorkSource | null {
  if (row.surface === null || row.source_title === null) return null;
  return {
    surface: row.surface,
    title: row.source_title,
    projectId: row.source_project_id === null ? null : ProjectId.make(row.source_project_id),
    threadId: row.thread_id === null ? null : ThreadId.make(row.thread_id),
    messageId: row.message_id === null ? null : MessageId.make(row.message_id),
    ...(row.bot_id === null ? {} : { botId: BotId.make(row.bot_id) }),
    ...(row.bot_task_id === null ? {} : { botTaskId: BotTaskId.make(row.bot_task_id) }),
  };
}
