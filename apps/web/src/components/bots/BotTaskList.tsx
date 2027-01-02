import { useAtomValue } from "@effect/atom-react";
import type { Bot, BotTask, EnvironmentId } from "@stego-dev/contracts";
import { useNavigate } from "@tanstack/react-router";
import { part, plural, T, useGT, useMessages } from "gt-react";
import { PlusIcon } from "lucide-react";
import { useState, type MouseEvent } from "react";

import { useListMotion } from "~/hooks/useListMotion";
import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";
import { botRuntimeWaits, pendingBotRequests, type BotWaitShell } from "~/state/bots";
import { useQuietThreadShells } from "~/state/entities";
import { serverEnvironment } from "~/state/server";
import { formatCompactRelativeTime } from "../../timestampFormat";
import { DotMatrix } from "../DotMatrix";
import { usePageInView } from "../sidebar/mainAppLocation";
import { SlidingHighlight } from "../SlidingHighlight";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarContent, SidebarGroup, useSidebarMobile } from "../ui/sidebar";
import { BotAvatar } from "./BotAvatar";
import { isLiveTask, taskTitle } from "./BotConversation.logic";
import { botHomeEditorRef } from "./botHomeEditor";
import { botToneStyle } from "./BotMessage";
import { BotOutcomeMark, useBotOutcome } from "./BotOutcome";
import { BotSidebarSearch } from "./BotSidebarSearch";
import { compactBotPreviewText } from "./BotStatus.logic";
import { useBotTaskMenu } from "./useBotTaskMenu";

type WaitKind = "approval" | "answer";
type TaskSection = "waiting" | "running" | "queued" | "finished";

const SECTIONS: ReadonlyArray<TaskSection> = ["waiting", "running", "queued", "finished"];
const FINISHED_AT_FIRST = 40;

function taskParkedOnUser(
  task: BotTask,
  waits: ReadonlyMap<BotWaitShell["id"], BotWaitShell>,
): boolean {
  if (task.status !== "active" && task.status !== "planning") return false;
  if (task.threadId === null) return false;
  const wait = waits.get(task.threadId);
  return wait !== undefined && wait.botId === task.botId;
}

function taskSection(task: BotTask, waitKind: WaitKind | undefined): TaskSection {
  if (waitKind !== undefined) return "waiting";
  if (task.status === "queued") return "queued";
  return isLiveTask(task) || task.status === "reviewing" || task.status === "awaiting_approval"
    ? "running"
    : "finished";
}

function taskTimestamp(task: BotTask): string {
  return task.completedAt ?? task.startedAt ?? task.createdAt;
}

function BotTaskRow({
  bot,
  task,
  title,
  selected,
  waitKind,
  nowMs,
  onActivate,
  onContextMenu,
}: {
  readonly bot: Bot;
  readonly task: BotTask;
  readonly title: string;
  readonly selected: boolean;
  readonly waitKind: WaitKind | null;
  readonly nowMs: number;
  readonly onActivate: (task: BotTask) => void;
  readonly onContextMenu: (task: BotTask, event: MouseEvent) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const outcome = useBotOutcome(task, waitKind === "answer");
  const paused = isLiveTask(task) && task.failureDetail !== null;
  const status =
    waitKind === "approval"
      ? gt`Needs approval`
      : waitKind === "answer"
        ? gt`Answer needed`
        : outcome !== null
          ? outcome.label
          : paused
            ? gt({ context: "status of a bot that goes on by itself later" })`Waiting`
            : task.status === "queued"
              ? gt({ context: "bot task status" })`Queued`
              : task.status === "planning"
                ? gt({ context: "bot task status" })`Planning`
                : task.status === "reviewing"
                  ? gt({ context: "bot task status" })`In review`
                  : gt({ context: "bot task status" })`Working`;
  const at = taskTimestamp(task);
  const age = formatCompactRelativeTime(at, nowMs, messages);
  return (
    <button
      type="button"
      data-active={selected || undefined}
      data-highlight-key={task.id}
      aria-current={selected ? "page" : undefined}
      aria-label={[title, bot.name, status, age].join(", ")}
      onClick={() => onActivate(task)}
      onContextMenu={(event) => onContextMenu(task, event)}
      style={botToneStyle(bot.avatarHue)}
      className="bot-tone relative flex min-h-13 w-full min-w-0 cursor-pointer items-start gap-2.5 rounded-lg px-(--sidebar-row-content-inset) py-2 text-start outline-hidden transition-colors duration-150 not-data-active:hover:bg-sidebar-row-hover/70 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none"
    >
      {waitKind === null && outcome !== null ? (
        <BotOutcomeMark tone={outcome.tone} className="mt-0.5" />
      ) : (
        <DotMatrix
          mark={
            waitKind === "approval"
              ? "approve"
              : waitKind === "answer"
                ? "answer"
                : paused
                  ? "paused"
                  : task.status === "queued"
                    ? "queued"
                    : task.status === "planning"
                      ? "writing"
                      : task.status === "reviewing"
                        ? "scanning"
                        : "working"
          }
          className="mt-0.5"
        />
      )}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-baseline gap-1.5">
          <span
            className={cn(
              "min-w-0 flex-1 truncate text-sm leading-5",
              outcome === null || waitKind !== null
                ? "text-sidebar-foreground"
                : "text-sidebar-foreground/80",
            )}
          >
            {title}
          </span>
          <time
            dateTime={at}
            className="shrink-0 text-2xs text-sidebar-muted-foreground tabular-nums"
          >
            {age}
          </time>
        </span>
        <span className="flex h-4.5 min-w-0 items-center gap-1.5 text-xs leading-4.5 text-sidebar-muted-foreground">
          <BotAvatar hue={bot.avatarHue} still className="size-4" />
          <span className="min-w-0 truncate">
            {`${bot.name} · `}
            <span
              className={
                waitKind === "approval"
                  ? "text-warning-foreground"
                  : waitKind === "answer"
                    ? "text-info-foreground"
                    : outcome?.tone === "error"
                      ? "text-error-foreground"
                      : undefined
              }
            >
              {status}
            </span>
          </span>
        </span>
      </span>
    </button>
  );
}

/** Every bot's work in one list: what waits for the owner first, then what is moving. */
export function BotTaskList({
  bots,
  tasks,
  environmentId,
}: {
  readonly bots: readonly Bot[];
  readonly tasks: readonly BotTask[];
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const [searchQuery, setSearchQuery] = useState("");
  const [finishedShown, setFinishedShown] = useState(FINISHED_AT_FIRST);
  const canAssignTask = useAtomValue(
    serverEnvironment.enqueueBotTask.permissionAtom(environmentId),
  );
  const selectedTaskId = usePageInView((location) =>
    location.pathname === "/bots" && typeof location.search.task === "string"
      ? location.search.task
      : null,
  );

  const activeBots = new Map(
    bots.filter((bot) => bot.archivedAt === null).map((bot) => [bot.id, bot] as const),
  );
  const teamTasks = tasks.filter((task) => activeBots.has(task.botId));
  const workTasks = teamTasks.filter((task) => task.kind === "task");
  const waits = botRuntimeWaits(useQuietThreadShells(), environmentId);
  const pendingRequestIds = new Set(pendingBotRequests(teamTasks).map((task) => task.id));
  const waitKinds = new Map<BotTask["id"], WaitKind>();
  for (const task of workTasks) {
    const runtimeWait = taskParkedOnUser(task, waits);
    if (!pendingRequestIds.has(task.id) && !runtimeWait) continue;
    if (task.status === "awaiting_approval") {
      waitKinds.set(task.id, "approval");
      continue;
    }
    const wait = task.threadId === null ? undefined : waits.get(task.threadId);
    waitKinds.set(task.id, runtimeWait && wait?.hasPendingApprovals ? "approval" : "answer");
  }

  const query = searchQuery.trim().toLowerCase();
  const rows: Record<TaskSection, Array<{ task: BotTask; bot: Bot; title: string }>> = {
    waiting: [],
    running: [],
    queued: [],
    finished: [],
  };
  for (const task of workTasks) {
    const bot = activeBots.get(task.botId);
    if (bot === undefined) continue;
    const title = taskTitle(task, tasks);
    if (
      query !== "" &&
      !bot.name.toLowerCase().includes(query) &&
      !title.toLowerCase().includes(query)
    ) {
      continue;
    }
    rows[taskSection(task, waitKinds.get(task.id))].push({
      task,
      bot,
      title: compactBotPreviewText(title) ?? title,
    });
  }
  for (const section of SECTIONS) {
    // The queue reads in the order it will run; everything else has its latest first.
    rows[section].sort((a, b) =>
      section === "queued"
        ? a.task.createdAt.localeCompare(b.task.createdAt)
        : taskTimestamp(b.task).localeCompare(taskTimestamp(a.task)),
    );
  }
  const olderFinished = Math.max(0, rows.finished.length - finishedShown);
  const shownSections = SECTIONS.map((section) => ({
    section,
    rows: section === "finished" ? rows.finished.slice(0, finishedShown) : rows[section],
  })).filter((entry) => entry.rows.length > 0);
  const layoutKey = JSON.stringify(
    shownSections.map((entry) => [entry.section, ...entry.rows.map(({ task }) => task.id)]),
  );
  const attachListMotion = useListMotion(layoutKey);

  const sectionTitle: Record<TaskSection, string> = {
    waiting: gt({ context: "bot sidebar section" })`Needs you`,
    running: gt({ context: "bot task list section" })`In progress`,
    queued: gt({ context: "bot task status" })`Queued`,
    finished: gt({ context: "bot task list section" })`Finished`,
  };

  const { openTask, openMenu } = useBotTaskMenu(environmentId);
  /** New work starts on the home: that is where a teammate is picked and the words are written. */
  const assignWork = () => {
    if (isMobile) setOpenMobile(false);
    void navigate({ to: "/bots", search: { environment: environmentId } }).then(() =>
      botHomeEditorRef.current?.focusAtEnd(),
    );
  };

  return (
    <SidebarContent
      className="min-h-full"
      fixedHeader={
        <SidebarGroup className="z-[1] -mb-2">
          <div className="flex items-center gap-1">
            <BotSidebarSearch
              value={searchQuery}
              onChange={setSearchQuery}
              label={gt`Search tasks`}
              clearLabel={gt`Clear task search`}
            />
            <SharedTooltipTrigger
              label={gt`Assign a task`}
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={gt`Assign a task`}
                  className="shrink-0"
                  disabled={activeBots.size === 0 || !canAssignTask}
                  onClick={assignWork}
                />
              }
            >
              <PlusIcon />
            </SharedTooltipTrigger>
          </div>
        </SidebarGroup>
      }
    >
      <SidebarGroup className="isolate flex-1" role="presentation">
        <SlidingHighlight activeKey={selectedTaskId} layoutKey={layoutKey} className="-z-10" />
        {shownSections.length > 0 ? (
          <ul
            ref={attachListMotion}
            aria-label={gt`Tasks`}
            className="relative flex flex-col gap-0.5"
          >
            {shownSections.flatMap((entry) => [
              <li
                key={entry.section}
                className="flex h-8 list-none items-center justify-between gap-1.5 px-(--sidebar-row-content-inset) pt-1.5 text-xs font-medium text-sidebar-muted-foreground"
              >
                {sectionTitle[entry.section]}
                <span className="text-2xs font-normal tabular-nums">
                  {rows[entry.section].length}
                </span>
              </li>,
              ...entry.rows.map(({ task, bot, title }) => (
                <li key={task.id} className="list-none">
                  <BotTaskRow
                    bot={bot}
                    task={task}
                    title={title}
                    selected={selectedTaskId === task.id}
                    waitKind={waitKinds.get(task.id) ?? null}
                    nowMs={nowMs}
                    onActivate={openTask}
                    onContextMenu={openMenu}
                  />
                </li>
              )),
            ])}
          </ul>
        ) : query !== "" ? (
          <p className="px-(--sidebar-row-content-inset) pt-2 text-xs text-sidebar-muted-foreground">
            {gt({ context: "bot task sidebar search empty" })`No tasks match.`}
          </p>
        ) : (
          <div className="flex flex-col items-start gap-2.5 px-(--sidebar-row-content-inset) pt-3 text-xs leading-5 text-sidebar-muted-foreground">
            <p>
              <T>Work you hand to a bot shows up here, with how far it is.</T>
            </p>
            {canAssignTask && activeBots.size > 0 ? (
              <Button variant="outline" size="xs" onClick={assignWork}>
                <PlusIcon aria-hidden />
                <T>Assign a task</T>
              </Button>
            ) : null}
          </div>
        )}
        {olderFinished === 0 ? null : (
          <Button
            variant="ghost-muted"
            size="xs"
            className="mt-1 self-start"
            onClick={() => setFinishedShown((count) => count + FINISHED_AT_FIRST)}
          >
            {gt`${plural(
              { count: olderFinished },
              {
                one: part`Show ${{ count: olderFinished }} older task`,
                other: part`Show ${{ count: olderFinished }} older tasks`,
              },
            )}`}
          </Button>
        )}
      </SidebarGroup>
    </SidebarContent>
  );
}
