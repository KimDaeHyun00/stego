/** A thread, in SQL as `thread`, where the user talks to a coding agent themselves. */
export const OWN_THREAD_CONDITION = `
  thread.deleted_at IS NULL
  AND json_extract(thread.payload_json, '$.botId') IS NULL
  AND json_extract(thread.payload_json, '$.lineage.relationshipToParent') IS NOT 'subagent'
  AND json_extract(thread.payload_json, '$.lineage.sideChat') IS NOT 1
  AND json_extract(thread.payload_json, '$.lineage.workflowStep') IS NOT 1
  AND json_type(thread.payload_json, '$.delegatedFrom') IS NOT 'object'
`;

/** A run, in SQL as `run`, that only carries on one before it, in words Stego wrote. */
export const CONTINUING_RUN_CONDITION = `
  COALESCE(
    json_extract(run.payload_json, '$.restartContinuationOfRunId'),
    json_extract(run.payload_json, '$.usageLimitContinuationOfRunId'),
    json_extract(run.payload_json, '$.manualContinuationOfRunId')
  ) IS NOT NULL
`;

/** A message, in SQL as `messages`, that the user wrote: no agent, schedule or guest did. */
export const OWN_MESSAGE_CONDITION = `
  messages.role = 'user'
  AND COALESCE(json_extract(messages.payload_json, '$.createdBy'), 'user') = 'user'
  AND json_extract(messages.payload_json, '$.scheduledTaskId') IS NULL
  AND json_type(messages.payload_json, '$.context.guest') IS NOT 'object'
`;
