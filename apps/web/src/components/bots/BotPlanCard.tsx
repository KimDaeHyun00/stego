import { BOT_PLAN_MAX_LENGTH, type BotTask } from "@stego-dev/contracts";
import { T, useGT } from "gt-react";
import { ChevronDownIcon, ClipboardListIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import ChatMarkdown from "../ChatMarkdown";
import { DotMatrix } from "../DotMatrix";
import { Button, InlineButton } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { arriveClassName } from "./BotMessage";

const LONG_PLAN_LENGTH = 700;

export function BotPlanText({ plan }: { readonly plan: string }) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const long = plan.length > LONG_PLAN_LENGTH;
  return (
    <div className="flex min-w-0 flex-col items-start gap-1.5">
      <div
        className={cn(
          "w-full min-w-0 text-sm leading-relaxed text-foreground/95",
          long && !expanded && "max-h-56 overflow-hidden mask-b-from-60%",
        )}
      >
        <ChatMarkdown text={plan} cwd={undefined} lineBreaks />
      </div>
      {long ? (
        <span className="text-xs">
          <InlineButton
            tone="muted"
            aria-expanded={expanded}
            onClick={() => setExpanded((current) => !current)}
          >
            {expanded ? gt`Show less` : gt`Show the whole plan`}
          </InlineButton>
        </span>
      ) : null}
    </div>
  );
}

/**
 * The plan a gated task wrote before touching anything. While it waits, the decision sits right
 * under it; once made, the card folds into one line above the work and opens again on request.
 */
export function BotPlanCard({
  task,
  deciding,
  canDecide,
  onApprove,
  onReject,
}: {
  readonly task: BotTask;
  readonly deciding: "approve" | "reject" | null;
  readonly canDecide: boolean;
  readonly onApprove: (task: BotTask, editedPlan: string | undefined) => void;
  readonly onReject: (task: BotTask) => void;
}) {
  const gt = useGT();
  const plan = task.plan ?? "";
  const pending = task.status === "awaiting_approval";
  const [reopened, setReopened] = useState(false);
  const [editedPlan, setEditedPlan] = useState<string | null>(null);
  const open = pending || reopened;
  const busy = deciding !== null || !canDecide || !pending;
  const editing = pending && editedPlan !== null;
  const trimmedEdit = editedPlan?.trim() ?? plan;

  return (
    <section className={cn("w-full max-w-2xl min-w-0 starting:translate-y-2", arriveClassName)}>
      <Collapsible open={open} onOpenChange={setReopened}>
        <div
          className={cn(
            "min-w-0 rounded-xl border transition-[border-color,background-color,padding] duration-200 motion-reduce:transition-none",
            pending
              ? "border-border/60 bg-card px-3.5 py-3"
              : open
                ? "border-border/60 bg-card px-3.5 py-2.5"
                : "border-transparent",
          )}
        >
          {pending ? (
            <h3 className="flex min-h-5 items-center gap-2 text-xs font-medium text-foreground">
              <DotMatrix mark={plan.length === 0 ? "problem" : "approve"} />
              {plan.length === 0 ? (
                gt`The bot did not return a usable plan. No execution was started.`
              ) : (
                <T>Plan ready for approval</T>
              )}
            </h3>
          ) : (
            <CollapsibleTrigger
              render={
                <button
                  type="button"
                  className="group/plan flex min-h-5 items-center gap-2 rounded-md text-xs text-muted-foreground outline-hidden transition-colors duration-150 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none"
                />
              }
            >
              <ClipboardListIcon aria-hidden className="mx-0.25 size-3.5 shrink-0" />
              {task.status === "cancelled" ? (
                <T context="a plan whose work was called off">Plan</T>
              ) : (
                <T context="the plan the owner let the bot carry out">Approved plan</T>
              )}
              <ChevronDownIcon
                aria-hidden
                className="size-3 shrink-0 transition-transform duration-200 group-data-panel-open/plan:rotate-180 motion-reduce:transition-none"
              />
            </CollapsibleTrigger>
          )}
          <div className="-mx-1">
            <CollapsiblePanel>
              <div className="flex min-w-0 flex-col gap-3 px-1 pt-3 pb-1">
                {editing ? (
                  <Textarea
                    autoFocus
                    value={editedPlan}
                    onChange={(event) => setEditedPlan(event.target.value)}
                    aria-label={gt`Edit plan`}
                    rows={10}
                    maxLength={BOT_PLAN_MAX_LENGTH}
                  />
                ) : plan.length === 0 ? null : (
                  <BotPlanText plan={plan} />
                )}
                {reopened ? null : (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {editing ? (
                      <Button
                        variant="ghost"
                        size="xs"
                        className="-ms-2 me-auto"
                        disabled={busy}
                        onClick={() => setEditedPlan(null)}
                      >
                        <T>Discard edits</T>
                      </Button>
                    ) : (
                      <Button
                        variant="ghost"
                        size="xs"
                        className="-ms-2 me-auto"
                        disabled={busy || plan.length === 0}
                        onClick={() => setEditedPlan(plan)}
                      >
                        <T>Edit plan</T>
                      </Button>
                    )}
                    {/* The two answers stay side by side when the row has to wrap. */}
                    <span className="ms-auto flex items-center gap-1.5">
                      <Button
                        variant="outline"
                        size="xs"
                        disabled={busy}
                        onClick={() => onReject(task)}
                      >
                        {deciding === "reject" ? <Spinner size="sm" /> : null}
                        <T>Reject</T>
                      </Button>
                      <Button
                        size="xs"
                        disabled={busy || plan.length === 0 || trimmedEdit.length === 0}
                        onClick={() =>
                          onApprove(task, trimmedEdit === plan ? undefined : trimmedEdit)
                        }
                      >
                        {deciding === "approve" ? <Spinner size="sm" /> : null}
                        <T>Approve plan</T>
                      </Button>
                    </span>
                  </div>
                )}
              </div>
            </CollapsiblePanel>
          </div>
        </div>
      </Collapsible>
    </section>
  );
}
