import {
  WORK_LOG_PAGE_SIZE,
  type EnvironmentId,
  type ProjectId,
  type WorkLogItem,
  type WorkLogSnapshot,
  type WorkLogState,
  type WorkSurface,
} from "@stego-dev/contracts";
import { part, plural, T, useGT, useMessages } from "gt-react";
import { BotIcon, ListChecksIcon, SearchIcon, SquareTerminalIcon } from "lucide-react";
import { useState } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";
import { useProjects } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { formatDayHeading, formatShortTimestamp } from "../../timestampFormat";
import { DotMatrix } from "../DotMatrix";
import { Button } from "../ui/button";
import { useOpenWorkSource } from "./useOpenWorkSource";
import {
  FilterChip,
  ProjectFilter,
  ShowOlder,
  SurfaceFilter,
  WorkRecordEmpty,
  WorkRecordFailure,
  WorkRecordWaiting,
} from "./WorkRecordParts";
import {
  CHECKLIST_FILTERS,
  instructionTitle,
  WORK_STATE_MARKS,
  wordsToFind,
  workDays,
  type ChecklistFilter,
} from "./workRecord.logic";

const LIMIT_MAX = 600;

function useWorkStateWord(): (state: WorkLogState, verified: boolean) => string {
  const gt = useGT();
  return (state, verified) => {
    switch (state) {
      case "queued":
        return gt({ context: "bot task status" })`Queued`;
      case "working":
        return gt`In progress`;
      case "needs_you":
        return gt`Needs you`;
      case "done":
        return verified
          ? gt({ context: "bot task outcome" })`Verified`
          : gt({ context: "bot task status" })`Done`;
      case "failed":
        return gt({ context: "bot task status" })`Failed`;
      case "stopped":
        return gt({ context: "the owner stopped the bot while it was working" })`Stopped`;
    }
  };
}

/** One thing the user asked for, with what came of it. The row opens the conversation. */
function ChecklistRow({
  item,
  projectTitle,
  onOpen,
}: {
  readonly item: WorkLogItem;
  readonly projectTitle: string | undefined;
  readonly onOpen: (item: WorkLogItem) => void;
}) {
  const gt = useGT();
  const stateWord = useWorkStateWord();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const { followUps, requestedAt, source, state, summary, verified } = item;
  const SourceIcon = source.surface === "bot" ? BotIcon : SquareTerminalIcon;
  return (
    <li className="min-w-0">
      <button
        type="button"
        onClick={() => onOpen(item)}
        className="flex w-full min-w-0 cursor-pointer items-start gap-2.5 rounded-lg px-2.5 py-2 text-start outline-hidden transition-colors duration-150 hover:bg-foreground/4 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none"
      >
        <DotMatrix
          mark={WORK_STATE_MARKS[state]}
          // Only a checked result is green: finishing alone proves nothing.
          className={cn("mt-0.5", state === "done" && !verified && "text-muted-foreground")}
        />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-baseline gap-3">
            <span className="min-w-0 flex-1 truncate text-sm leading-5 text-foreground">
              {instructionTitle(item.instruction) ?? gt`Files without a message`}
            </span>
            <time
              dateTime={requestedAt}
              className="shrink-0 text-xs text-muted-foreground tabular-nums"
            >
              {formatShortTimestamp(requestedAt, timestampFormat)}
            </time>
          </span>
          {summary === null ? null : (
            <span className="line-clamp-2 text-xs leading-4.5 wrap-anywhere text-muted-foreground">
              {summary}
            </span>
          )}
          <span className="flex min-w-0 items-center gap-1.5 text-xs leading-4.5 text-muted-foreground">
            <span
              className={cn(
                "shrink-0",
                state === "needs_you" && "text-info-foreground",
                state === "failed" && "text-error-foreground",
              )}
            >
              {stateWord(state, verified)}
            </span>
            <span aria-hidden>·</span>
            <SourceIcon aria-hidden className="size-3.5 shrink-0" />
            <span className="min-w-0 truncate">
              {projectTitle === undefined ? source.title : `${source.title} · ${projectTitle}`}
            </span>
            {followUps === 0 ? null : (
              <>
                <span aria-hidden>·</span>
                <span className="shrink-0">
                  {gt`${plural({ count: followUps }, { one: part`${{ count: followUps }} follow-up`, other: part`${{ count: followUps }} follow-ups` })}`}
                </span>
              </>
            )}
          </span>
        </span>
      </button>
    </li>
  );
}

/** What the user asked of code sessions and bots, day by day, with how each of it stands. */
export function WorkChecklist({
  environmentId,
  search,
  onClearSearch,
}: {
  readonly environmentId: EnvironmentId;
  readonly search: string;
  readonly onClearSearch: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  const [filter, setFilter] = useState<ChecklistFilter>("all");
  const [surface, setSurface] = useState<WorkSurface | null>(null);
  const [projectId, setProjectId] = useState<ProjectId | null>(null);
  const [limit, setLimit] = useState(WORK_LOG_PAGE_SIZE);
  const openSource = useOpenWorkSource(environmentId);
  const projects = useProjects();
  const query = useEnvironmentQuery(
    serverEnvironment.workLog({
      environmentId,
      input: {
        limit,
        ...(surface === null ? {} : { surface }),
        ...(projectId === null ? {} : { projectId }),
        ...(search === "" ? {} : { search }),
      },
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
  const filterLabels: Record<ChecklistFilter, string> = {
    all: gt({ context: "filter that shows every item of a list" })`All`,
    open: gt`In progress`,
    done: gt({ context: "bot task status" })`Done`,
    ended: gt`Failed or stopped`,
  };
  const days =
    shown === null
      ? []
      : workDays(shown.items, {
          filter,
          hasMore: shown.hasMore,
          headingOf: (requestedAt) => formatDayHeading(requestedAt, nowMs, messages),
        });

  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 pb-3">
        <div role="group" aria-label={gt`Show by state`} className="flex flex-wrap gap-1.5">
          {CHECKLIST_FILTERS.map((value) => (
            <FilterChip key={value} picked={filter === value} onPick={() => setFilter(value)}>
              {filterLabels[value]}
            </FilterChip>
          ))}
        </div>
        <SurfaceFilter value={surface} onChange={setSurface} />
        <ProjectFilter environmentId={environmentId} value={projectId} onChange={setProjectId} />
      </div>
      {query.error === null ? null : (
        <WorkRecordFailure message={query.error} onRetry={query.refresh} />
      )}
      {shown === null ? (
        query.error === null ? (
          <WorkRecordWaiting>
            <T>Reading your work…</T>
          </WorkRecordWaiting>
        ) : null
      ) : days.length === 0 ? (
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
        ) : filter !== "all" || surface !== null || projectId !== null ? (
          <WorkRecordEmpty icon={<ListChecksIcon aria-hidden />} title={<T>Nothing matches</T>} />
        ) : (
          <WorkRecordEmpty
            icon={<ListChecksIcon aria-hidden />}
            title={<T>Nothing here yet</T>}
            description={
              <T>What you ask of code sessions and bots shows up here, with how far it is.</T>
            }
          />
        )
      ) : (
        <div className="flex flex-col gap-5">
          {days.map((day) => (
            <section key={day.heading} aria-label={day.heading} className="min-w-0">
              <h2 className="flex items-baseline justify-between gap-3 px-2.5 pb-1 text-xs font-medium text-foreground">
                {day.heading}
                {day.progress === null ? null : (
                  <span className="font-normal text-muted-foreground tabular-nums">
                    {gt`${{ done: day.progress.done }} of ${{ total: day.progress.total }} done`}
                  </span>
                )}
              </h2>
              <ul className="flex min-w-0 flex-col">
                {day.items.map((item) => (
                  <ChecklistRow
                    key={item.id}
                    item={item}
                    projectTitle={
                      item.source.projectId === null
                        ? undefined
                        : projectTitles.get(item.source.projectId)
                    }
                    onOpen={({ instruction, source }) =>
                      void openSource(source, wordsToFind(instruction))
                    }
                  />
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
      {shown?.hasMore === true && limit < LIMIT_MAX ? (
        <ShowOlder
          loading={query.data === null}
          onClick={() => setLimit(Math.min(LIMIT_MAX, limit * 2))}
        />
      ) : null}
    </>
  );
}
