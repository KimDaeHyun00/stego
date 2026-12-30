import type { WorkLogItem } from "@stego-dev/contracts";
import { part, plural, T, useGT, useMessages } from "gt-react";
import { ArrowLeftIcon, ArrowUpRightIcon } from "lucide-react";
import { useId, useState, type RefObject } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { formatCompactDuration, formatDayAwareTimestamp } from "../../timestampFormat";
import { DotMatrix } from "../DotMatrix";
import { doneTaskSteps, TaskProgress, TaskSteps } from "../TaskSteps";
import { Button, InlineButton } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { WORK_STATE_MARKS, workOutcome, workSteps, workTitle } from "./workRecord.logic";
import { SourceName, useWorkStateWord } from "./WorkRecordParts";

/** From here on the user's message starts folded. */
const LONG_MESSAGE_LENGTH = 400;

/** One thing the user asked for in full: how it went, what it consisted of, and their own words. */
export function WorkDetail({
  item,
  projectTitle,
  nowMs,
  backRef,
  onBack,
  onOpenConversation,
}: {
  readonly item: WorkLogItem;
  readonly projectTitle: string | undefined;
  readonly nowMs: number;
  /** Shown only where the list makes way for this, which is how the window knows. */
  readonly backRef: RefObject<HTMLButtonElement | null>;
  readonly onBack: () => void;
  readonly onOpenConversation: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const titleId = useId();
  const stateWord = useWorkStateWord();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [unfolded, setUnfolded] = useState(false);
  const { finishedAt, followUps, instruction, requestedAt, source, state, verified } = item;
  const outcome = workOutcome(item);
  const steps = workSteps(item);
  const live = state === "working" || state === "queued" || state === "needs_you";
  const long = instruction.length > LONG_MESSAGE_LENGTH || instruction.split("\n").length > 8;
  const lasted = (live ? nowMs : Date.parse(finishedAt ?? requestedAt)) - Date.parse(requestedAt);
  return (
    <ScrollArea scrollFade observeContent className="min-h-0 flex-1">
      <article
        aria-labelledby={titleId}
        className="mx-auto flex w-full max-w-2xl min-w-0 flex-col gap-7 px-5 pt-4 pb-10 @4xl:px-10 @4xl:pt-7"
      >
        <header className="flex min-w-0 flex-col gap-3">
          <div className="flex min-h-7 min-w-0 items-center gap-2">
            <Button
              ref={backRef}
              size="icon-sm"
              variant="ghost-muted"
              aria-label={gt`Back to the checklist`}
              className="-ms-1.5 @4xl:hidden"
              onClick={onBack}
            >
              <ArrowLeftIcon aria-hidden />
            </Button>
            <DotMatrix
              mark={WORK_STATE_MARKS[state]}
              // Only a checked result is green: finishing alone proves nothing.
              className={cn(state === "done" && !verified && "text-muted-foreground")}
            />
            <p className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
              <span
                className={cn(
                  "font-medium",
                  state === "needs_you"
                    ? "text-info-foreground"
                    : state === "failed"
                      ? "text-error-foreground"
                      : verified
                        ? "text-success-foreground"
                        : "text-foreground",
                )}
              >
                {stateWord(state, verified)}
              </span>
              <span aria-hidden>·</span>
              <time dateTime={requestedAt} className="tabular-nums">
                {formatDayAwareTimestamp(requestedAt, timestampFormat, nowMs, undefined, m)}
              </time>
              {lasted >= 60_000 ? (
                <>
                  <span aria-hidden>·</span>
                  <span className="tabular-nums">
                    {live
                      ? gt`for ${{ duration: formatCompactDuration(lasted, m) }}`
                      : gt`took ${{ duration: formatCompactDuration(lasted, m) }}`}
                  </span>
                </>
              ) : null}
            </p>
            <Button size="sm" variant="outline" onClick={onOpenConversation}>
              <T>Open conversation</T>
              <ArrowUpRightIcon aria-hidden />
            </Button>
          </div>
          <h2
            id={titleId}
            className="text-lg/6.5 font-semibold text-balance wrap-anywhere text-foreground"
          >
            {workTitle(item) ?? (item.instruction.trim() ? gt`Tasks` : gt`Files without a message`)}
          </h2>
          {outcome === null ? null : (
            <p className="text-sm/6 wrap-anywhere text-foreground/85">{outcome}</p>
          )}
        </header>
        {steps.length === 0 ? null : (
          <section aria-labelledby={`${titleId}-steps`} className="flex min-w-0 flex-col gap-2">
            <div className="flex items-baseline justify-between gap-3">
              <h3 id={`${titleId}-steps`} className="text-xs font-medium text-muted-foreground">
                {live ? gt`Tasks` : gt`What was done`}
              </h3>
              <span className="text-xs text-muted-foreground tabular-nums">
                {doneTaskSteps(steps)}/{steps.length}
              </span>
            </div>
            {live ? <TaskProgress steps={steps} className="mb-1" /> : null}
            <TaskSteps steps={steps} size="md" className="-mx-2.5" />
          </section>
        )}
        <section aria-labelledby={`${titleId}-words`} className="flex min-w-0 flex-col gap-2">
          <h3 id={`${titleId}-words`} className="text-xs font-medium text-muted-foreground">
            <T>What you wrote</T>
          </h3>
          <blockquote
            className={cn(
              "border-s-2 border-foreground/12 ps-3.5 text-sm/6 wrap-anywhere whitespace-pre-wrap text-foreground/85",
              long && !unfolded && "line-clamp-6",
            )}
          >
            {instruction.trim() === "" ? gt`Files without a message` : instruction}
          </blockquote>
          {long ? (
            <div className="ps-4">
              <InlineButton
                tone="muted"
                aria-expanded={unfolded}
                onClick={() => setUnfolded(!unfolded)}
              >
                <span className="text-xs">{unfolded ? gt`Show less` : gt`Show all of it`}</span>
              </InlineButton>
            </div>
          ) : null}
        </section>
        <footer className="flex min-w-0 items-center gap-1.5 border-t pt-4 text-xs text-muted-foreground">
          <SourceName source={source} projectTitle={projectTitle} />
          {followUps === 0 ? null : (
            <>
              <span aria-hidden>·</span>
              <span className="shrink-0">
                {gt`${plural({ count: followUps }, { one: part`${{ count: followUps }} follow-up`, other: part`${{ count: followUps }} follow-ups` })}`}
              </span>
            </>
          )}
        </footer>
      </article>
    </ScrollArea>
  );
}
