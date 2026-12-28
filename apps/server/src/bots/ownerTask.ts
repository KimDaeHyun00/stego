/**
 * A task, in SQL as `task`, that the owner asked for: not one another bot handed on or reported,
 * not a review, and not a routine's run.
 */
export const OWNER_TASK_CONDITION = `
  task.kind <> 'review'
  AND task.delegated_by_task_id IS NULL
  AND task.report_for_task_id IS NULL
  AND task.review_for_task_id IS NULL
  AND task.routine_id IS NULL
`;
