import type { ScopedThreadRef } from "@stego-dev/contracts";
import { ChevronUpIcon } from "lucide-react";
import { useGT } from "gt-react";
import { useLayoutEffect, useRef, type ReactNode } from "react";

import { observeResize } from "../../lib/observeResize";
import type { TaskListPlan } from "../../session-logic";
import { DotMatrix } from "../DotMatrix";
import { currentTaskStep } from "../TaskSteps";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useChatCanvas } from "./ChatCanvasContext";
import { TaskCount, TaskList } from "./ThreadDetailsTasks";

function TaskListPanel({
  plan,
  action,
  listClassName,
}: {
  readonly plan: TaskListPlan;
  readonly action?: ReactNode;
  readonly listClassName: string;
}) {
  const gt = useGT();
  return (
    <div className="flex min-h-0 flex-col px-2 pt-2 pb-2.5">
      <div className="mb-1 flex min-h-8 shrink-0 items-center gap-2 px-2.5">
        <h3 className="min-w-0 flex-1 truncate text-2xs font-medium text-muted-foreground select-none">
          {gt`Tasks`}
        </h3>
        <TaskCount plan={plan} />
        {action}
      </div>
      <TaskList plan={plan} className={listClassName} />
    </div>
  );
}

/**
 * The agent's task list beside the chat, where the details card stands when it is open. That one
 * holds the list too. Like it, this tells the canvas its height, so a preview keeps clear of it.
 */
export function LiveTasksCard({
  threadRef: { environmentId, threadId },
  plan,
  onFold,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly plan: TaskListPlan;
  readonly onFold: () => void;
}) {
  const gt = useGT();
  const cardRef = useRef<HTMLElement>(null);
  const canvas = useChatCanvas();
  const placement = canvas?.detailsCardPlacement;
  const measureDetailsCard = canvas?.measureDetailsCard;
  const width = placement?.width;
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- measures the card's DOM height via ResizeObserver and reports it to the canvas
  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!card || width === undefined) return;
    const measure = () =>
      measureDetailsCard?.({
        threadRef: { environmentId, threadId },
        width,
        fullContentHeight: card.offsetHeight,
      });
    measure();
    return observeResize(card, measure);
  }, [measureDetailsCard, environmentId, threadId, width]);
  if (!placement) return null;
  return (
    <aside
      ref={cardRef}
      aria-label={gt`Tasks`}
      className="dropdown-glass absolute isolate z-20 grid grid-rows-[minmax(0,1fr)] overflow-hidden rounded-2xl transition-[opacity,translate] duration-200 ease-out contain-paint motion-reduce:transition-none starting:translate-x-2 starting:opacity-0"
      style={{
        right: placement.right,
        top: placement.y,
        width: placement.width,
        maxHeight: placement.height,
      }}
    >
      <TaskListPanel
        plan={plan}
        listClassName="min-h-0 flex-1"
        action={
          <SharedTooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt`Show only the current task`}
                onClick={onFold}
              />
            }
            label={gt`Show only the current task`}
            side="bottom"
          >
            <ChevronUpIcon aria-hidden />
          </SharedTooltipTrigger>
        }
      />
    </aside>
  );
}

/**
 * The same list as one chip in the chat's title row, which names the current step. It opens the
 * card again, or without `onUnfold`, where the canvas has no room for one, the list below itself.
 */
export function LiveTasksChip({
  plan,
  live,
  onUnfold,
}: {
  readonly plan: TaskListPlan;
  /** The agent is on it right now. */
  readonly live: boolean;
  readonly onUnfold: (() => void) | undefined;
}) {
  const gt = useGT();
  const current = currentTaskStep(plan.steps);
  const label = (
    <>
      <DotMatrix mark={current === null ? "done" : live ? "working" : "paused"} />
      <span className="sr-only">{gt`Tasks`}: </span>
      <span className="sr-only @xl/chat-header:not-sr-only @xl/chat-header:max-w-56 @xl/chat-header:truncate">
        {current?.text ?? gt`All done`}
      </span>
      <TaskCount plan={plan} />
    </>
  );
  return onUnfold ? (
    <Button size="sm-pill" variant="outline" aria-expanded={false} onClick={onUnfold}>
      {label}
    </Button>
  ) : (
    <Popover>
      <PopoverTrigger render={<Button size="sm-pill" variant="outline" />}>{label}</PopoverTrigger>
      <PopoverPopup align="end" sideOffset={8} width="md" padding="none" aria-label={gt`Tasks`}>
        <TaskListPanel plan={plan} listClassName="max-h-[min(24rem,60dvh)]" />
      </PopoverPopup>
    </Popover>
  );
}
