import {
  WORK_LOG_PAGE_SIZE,
  type EnvironmentId,
  type WorkLogItem,
  type WorkLogSnapshot,
} from "@stego-dev/contracts";
import { T, useGT, useMessages } from "gt-react";
import { ChevronRightIcon, ListChecksIcon, SearchIcon } from "lucide-react";
import { useId, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";
import { useProjects } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import {
  formatDayHeading,
  formatElapsedDurationLabel,
  formatShortTimestamp,
} from "../../timestampFormat";
import { DotMatrix } from "../DotMatrix";
import { currentTaskStep, doneTaskSteps, TaskProgress } from "../TaskSteps";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { useOpenWorkSource } from "./useOpenWorkSource";
import { WorkDetail } from "./WorkDetail";
import {
  FilterChip,
  PlaceFilter,
  ShowOlder,
  SourceName,
  useWorkStateWord,
  WorkRecordEmpty,
  WorkRecordFailure,
  WorkRecordTidying,
  WorkRecordWaiting,
  type WorkPlace,
} from "./WorkRecordParts";
import {
  CHECKLIST_FILTERS,
  WORK_STATE_MARKS,
  wordsToFind,
  workSubtitle,
  workOverview,
  workSteps,
  workTitle,
  type ChecklistFilter,
} from "./workRecord.logic";

const LIMIT_MAX = 600;

const ROW_CLASS =
  "flex w-full min-w-0 cursor-pointer items-start gap-2.5 rounded-lg px-2.5 text-start outline-hidden transition-colors duration-150 hover:bg-foreground/4 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none @4xl:aria-[current=true]:bg-foreground/8";

/** One entry of the list. What it came to is one line here, and the rest stands beside the list. */
function WorkRow({
  item,
  nowMs,
  picked,
  onPick,
}: {
  readonly item: WorkLogItem;
  readonly nowMs: number;
  readonly picked: boolean;
  readonly onPick: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const stateWord = useWorkStateWord();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const { requestedAt, state, verified } = item;
  const open = state === "working" || state === "queued" || state === "needs_you";
  const steps = open ? workSteps(item) : [];
  const step = state === "working" ? currentTaskStep(steps) : null;
  const title = workTitle(item);
  const line = step ? (step.text === title ? null : step.text) : workSubtitle(item, title);
  return (
    <button
      type="button"
      data-work-row
      aria-current={picked}
      onClick={onPick}
      className={cn(ROW_CLASS, "py-2")}
    >
      <DotMatrix
        mark={WORK_STATE_MARKS[state]}
        // Only a checked result is green: finishing alone proves nothing.
        className={cn("mt-0.5", state === "done" && !verified && "text-muted-foreground")}
      />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 items-baseline gap-3">
          <span className="min-w-0 flex-1 truncate text-sm/5 font-medium text-foreground">
            {title ?? (item.instruction.trim() ? gt`Tasks` : gt`Files without a message`)}
          </span>
          <time
            dateTime={requestedAt}
            className="shrink-0 text-xs text-muted-foreground tabular-nums"
          >
            {open
              ? formatElapsedDurationLabel(requestedAt, nowMs, m)
              : formatShortTimestamp(requestedAt, timestampFormat)}
          </time>
        </span>
        <span className="flex min-w-0 items-baseline gap-1.5 text-xs/4.5 text-muted-foreground">
          {/* A tick says that something is done. Everything else is said in words. */}
          <span
            className={cn(
              "shrink-0",
              state === "done" && "sr-only",
              state === "working" && step !== null && "sr-only",
              state === "needs_you" && "font-medium text-info-foreground",
              state === "failed" && "font-medium text-error-foreground",
            )}
          >
            {stateWord(state, verified)}
          </span>
          {line === null ? null : <span className="min-w-0 flex-1 truncate">{line}</span>}
          {steps.length === 0 ? null : (
            <span className="ms-auto shrink-0 tabular-nums">
              {doneTaskSteps(steps)}/{steps.length}
            </span>
          )}
        </span>
        {steps.length === 0 ? null : <TaskProgress steps={steps} className="mt-1.5 mb-0.5" />}
      </span>
    </button>
  );
}

/** What was only asked. It takes one line until somebody looks for it. */
function Questions({
  items,
  open,
  children,
}: {
  readonly items: ReadonlyArray<WorkLogItem>;
  /** Something in here is what the user is looking at or for. */
  readonly open: boolean;
  readonly children: (item: WorkLogItem) => ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  const shown = expanded || open;
  return (
    <div className="min-w-0">
      <button
        type="button"
        data-work-row
        aria-expanded={shown}
        aria-controls={listId}
        onClick={() => setExpanded(!shown)}
        className={cn(ROW_CLASS, "items-center py-1.5 text-xs/4.5 text-muted-foreground")}
      >
        <span className="flex size-4 shrink-0 items-center justify-center">
          <ChevronRightIcon
            aria-hidden
            className={cn(
              "size-3.5 transition-[rotate] duration-150 motion-reduce:transition-none",
              shown && "rotate-90",
            )}
          />
        </span>
        <T>Questions</T>
        <span className="tabular-nums">{items.length}</span>
      </button>
      <ul id={listId} className="flex min-w-0 flex-col">
        {shown ? items.map((item) => <li key={item.id}>{children(item)}</li>) : null}
      </ul>
    </div>
  );
}

/** Up and down go from row to row, and beside the list the entry follows along. */
function moveBetweenRows(event: KeyboardEvent<HTMLElement>, follows: boolean) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-work-row]")];
  const at = rows.indexOf(document.activeElement as HTMLElement);
  const next = at === -1 ? undefined : rows[at + (event.key === "ArrowDown" ? 1 : -1)];
  if (next === undefined) return;
  event.preventDefault();
  next.focus();
  if (follows && !next.hasAttribute("aria-expanded")) next.click();
}

/** What the user asked of code sessions and bots, day by day, and one of it in full beside that. */
export function WorkChecklist({
  environmentId,
  search,
  onClearSearch,
  openId,
  backRef,
  onOpen,
}: {
  readonly environmentId: EnvironmentId;
  readonly search: string;
  readonly onClearSearch: () => void;
  /** The entry the address names. Beside the list the newest one shows without being named. */
  readonly openId: string | undefined;
  readonly backRef: RefObject<HTMLButtonElement | null>;
  readonly onOpen: (id: string | undefined) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  const [filter, setFilter] = useState<ChecklistFilter>("all");
  const [place, setPlace] = useState<WorkPlace>({});
  const [limit, setLimit] = useState(WORK_LOG_PAGE_SIZE);
  const detailRef = useRef<HTMLDivElement>(null);
  const openSource = useOpenWorkSource(environmentId);
  const projects = useProjects();
  const query = useEnvironmentQuery(
    serverEnvironment.workLog({
      environmentId,
      input: { limit, ...place, ...(search === "" ? {} : { search }) },
    }),
    messages,
  );
  // A new filter or search leaves the list as it was until its own answer is there.
  const [shown, setShown] = useState<WorkLogSnapshot | null>(query.data);
  if (query.data !== null && query.data !== shown) setShown(query.data);

  const projectTitles = new Map(
    projects
      .filter((project) => project.environmentId === environmentId && project.isScratch !== true)
      .map((project) => [project.id, project.title]),
  );
  const projectOf = ({ source }: Pick<WorkLogItem, "source">) =>
    source.projectId === null ? undefined : projectTitles.get(source.projectId);
  const filterLabels: Record<ChecklistFilter, string> = {
    all: gt({ context: "filter that shows every item of a list" })`All`,
    open: gt`In progress`,
    done: gt({ context: "bot task status" })`Done`,
    ended: gt`Failed or stopped`,
  };
  const { days, now } = workOverview(shown?.items ?? [], {
    filter,
    hasMore: shown?.hasMore === true,
    headingOf: (requestedAt) => formatDayHeading(requestedAt, nowMs, messages),
  });
  const listed = [
    ...now,
    ...days.flatMap((day) => [...day.groups.flatMap(({ items }) => items), ...day.questions]),
  ];
  const opened = listed.find(({ id }) => id === openId);
  const picked = opened ?? listed[0];
  const row = (item: WorkLogItem) => (
    <WorkRow item={item} nowMs={nowMs} picked={item === picked} onPick={() => onOpen(item.id)} />
  );

  return (
    <div className="flex min-h-0 flex-1">
      <div
        className={cn(
          "min-h-0 min-w-0 flex-1 flex-col @4xl:flex",
          opened === undefined ? "flex" : "hidden",
          picked !== undefined && "@4xl:w-120 @4xl:flex-none",
        )}
      >
        <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-2 px-5 pt-3 pb-2">
          <div role="group" aria-label={gt`Show by state`} className="flex flex-wrap gap-1.5">
            {CHECKLIST_FILTERS.map((value) => (
              <FilterChip key={value} picked={filter === value} onPick={() => setFilter(value)}>
                {filterLabels[value]}
              </FilterChip>
            ))}
          </div>
          <div className="ms-auto flex min-w-0">
            <PlaceFilter
              environmentId={environmentId}
              value={place}
              withProjects
              onChange={setPlace}
            />
          </div>
        </div>
        <ScrollArea scrollFade observeContent className="min-h-0 flex-1">
          <div
            className="flex min-w-0 flex-col gap-5 px-2.5 pt-1 pb-6"
            onKeyDown={(event) =>
              moveBetweenRows(event, (detailRef.current?.getClientRects().length ?? 0) > 0)
            }
          >
            {query.error === null ? null : (
              <WorkRecordFailure message={query.error} onRetry={query.refresh} />
            )}
            {shown === null ? (
              query.error === null ? (
                <WorkRecordWaiting>
                  <T>Reading your work…</T>
                </WorkRecordWaiting>
              ) : null
            ) : listed.length === 0 ? (
              search !== "" ? (
                <WorkRecordEmpty
                  icon={<SearchIcon aria-hidden />}
                  title={gt`No results for "${{ query: search }}"`}
                  action={
                    <Button size="sm" variant="outline" onClick={onClearSearch}>
                      <T>Clear search</T>
                    </Button>
                  }
                />
              ) : filter !== "all" || Object.keys(place).length > 0 ? (
                <WorkRecordEmpty
                  icon={<ListChecksIcon aria-hidden />}
                  title={<T>Nothing matches</T>}
                />
              ) : (
                <WorkRecordEmpty
                  icon={<ListChecksIcon aria-hidden />}
                  title={<T>Nothing here yet</T>}
                  description={
                    <T>What you ask of code sessions and bots shows up here, with how far it is.</T>
                  }
                />
              )
            ) : null}
            {now.length === 0 ? null : (
              <section aria-label={gt({ context: "heading over work that is going on" })`Now`}>
                <h2 className="px-2.5 pb-1 text-xs font-medium text-foreground">
                  {gt({ context: "heading over work that is going on" })`Now`}
                </h2>
                <ul className="flex min-w-0 flex-col gap-0.5">
                  {now.map((item) => (
                    <li key={item.id} className="min-w-0">
                      {row(item)}
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {days.map((day) => (
              <section key={day.heading} aria-label={day.heading} className="min-w-0">
                <h2 className="flex items-baseline justify-between gap-3 px-2.5 pb-1 text-xs font-medium text-foreground">
                  {day.heading}
                  {day.done ? (
                    <span className="font-normal text-muted-foreground tabular-nums">
                      {gt`${{ count: day.done }} done`}
                    </span>
                  ) : null}
                </h2>
                <div className="flex min-w-0 flex-col gap-2">
                  {day.groups.map(({ items, source }) => (
                    <div key={items[0]!.id} className="min-w-0">
                      <h3 className="px-2.5 py-1 text-2xs text-muted-foreground">
                        <SourceName source={source} projectTitle={projectOf({ source })} />
                      </h3>
                      <ul className="flex min-w-0 flex-col">
                        {items.map((item) => (
                          <li key={item.id} className="min-w-0">
                            {row(item)}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                  {day.questions.length === 0 ? null : (
                    <Questions
                      items={day.questions}
                      open={search !== "" || day.questions.some((item) => item === opened)}
                    >
                      {row}
                    </Questions>
                  )}
                </div>
              </section>
            ))}
            {shown?.hasMore === true && limit < LIMIT_MAX ? (
              <ShowOlder
                loading={query.data === null}
                onClick={() => setLimit(Math.min(LIMIT_MAX, limit * 2))}
              />
            ) : null}
          </div>
        </ScrollArea>
        {shown?.tidying === true ? (
          <WorkRecordTidying>
            <T>Writing a short title and outcome for each…</T>
          </WorkRecordTidying>
        ) : null}
      </div>
      {picked === undefined ? null : (
        <div
          ref={detailRef}
          className={cn(
            "min-h-0 min-w-0 flex-1 flex-col @4xl:flex @4xl:border-s",
            opened === undefined ? "hidden" : "flex",
          )}
        >
          <WorkDetail
            key={picked.id}
            item={picked}
            projectTitle={projectOf(picked)}
            nowMs={nowMs}
            backRef={backRef}
            onBack={() => onOpen(undefined)}
            onOpenConversation={() =>
              void openSource(picked.source, wordsToFind(picked.instruction))
            }
          />
        </div>
      )}
    </div>
  );
}
