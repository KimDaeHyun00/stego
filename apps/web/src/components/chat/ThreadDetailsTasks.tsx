import { ChevronDownIcon } from "lucide-react";
import { useGT } from "gt-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { type TaskListPlan } from "../../session-logic";
import { currentTaskStep, doneTaskSteps, TaskProgress, TaskSteps } from "../TaskSteps";
import { Button } from "../ui/button";
import { ThreadDetailsSection } from "./ThreadDetailsSection";

export function TaskCount({ plan }: { readonly plan: TaskListPlan }) {
  return (
    <span className="shrink-0 text-2xs font-medium text-muted-foreground tabular-nums">
      {doneTaskSteps(plan.steps)}/{plan.steps.length}
    </span>
  );
}

/** How far the agent's list is, and its steps. `className` gives the steps the room to scroll in. */
export function TaskList({
  plan,
  className,
}: {
  readonly plan: TaskListPlan;
  readonly className: string;
}) {
  return (
    <>
      <TaskProgress steps={plan.steps} className="mx-2.5 mb-2 shrink-0" />
      {plan.explanation ? (
        <p className="mx-2.5 mb-1.5 line-clamp-3 shrink-0 text-xs/4.5 wrap-anywhere text-muted-foreground">
          {plan.explanation}
        </p>
      ) : null}
      <TaskSteps steps={plan.steps} className={className} />
    </>
  );
}

/** The agent's task list in the details card; collapsed, or in a short card, only its current step. */
export function ThreadDetailsTasks({
  plan,
  compact,
}: {
  readonly plan: TaskListPlan;
  readonly compact: boolean;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(true);
  const current = currentTaskStep(plan.steps)?.text ?? gt`All done`;

  if (compact) {
    return (
      <ThreadDetailsSection
        headingId="thread-details-tasks-heading"
        title={gt`Tasks`}
        showHeading={false}
        data-thread-details-compact-rows
      >
        <div className="flex h-6 min-w-0 items-center gap-2 px-2.5 text-xs">
          <span className="shrink-0 text-muted-foreground">{gt`Tasks`}</span>
          <span className="min-w-0 flex-1 truncate text-foreground/80">{current}</span>
          <TaskCount plan={plan} />
        </div>
      </ThreadDetailsSection>
    );
  }

  const done = doneTaskSteps(plan.steps);
  return (
    <ThreadDetailsSection
      headingId="thread-details-tasks-heading"
      title={gt`Tasks`}
      actions={
        <Button
          variant="ghost-muted"
          size="micro"
          aria-expanded={expanded}
          aria-label={
            expanded
              ? gt`Collapse tasks, ${{ done }} of ${{ total: plan.steps.length }} completed`
              : gt`Expand tasks, ${{ done }} of ${{ total: plan.steps.length }} completed`
          }
          onClick={() => setExpanded((value) => !value)}
        >
          <TaskCount plan={plan} />
          <ChevronDownIcon
            aria-hidden
            className={cn("size-3 shrink-0 transition-transform", !expanded && "-rotate-90")}
          />
        </Button>
      }
    >
      {/* The card leaves this out when it measures how much it can show. */}
      <div data-thread-details-task-list>
        {expanded ? (
          <TaskList plan={plan} className="max-h-72" />
        ) : (
          <p className="truncate px-2.5 text-xs text-foreground/80">{current}</p>
        )}
      </div>
    </ThreadDetailsSection>
  );
}
