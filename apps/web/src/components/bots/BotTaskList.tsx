import type { Bot, BotId, BotTask, EnvironmentId } from "@stego-dev/contracts";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useGT, useLocale } from "gt-react";
import { PlusIcon, SearchIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { botRuntimeWaits, pendingBotRequests, type BotWaitShell } from "~/state/bots";
import { useQuietThreadShells } from "~/state/entities";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { useAtomValue } from "@effect/atom-react";
import { Button } from "../ui/button";
import { SidebarContent, SidebarGroup, SidebarInput, useSidebarMobile } from "../ui/sidebar";
import { toastManager } from "../ui/toast";
import { BotAvatar } from "./BotAvatar";

type WaitKind = "approval" | "answer";

function taskParkedOnUser(
  task: BotTask,
  waits: ReadonlyMap<BotWaitShell["id"], BotWaitShell>,
): boolean {
  if (task.status !== "active" && task.status !== "planning") return false;
  if (task.threadId === null) return false;
  const wait = waits.get(task.threadId);
  return wait !== undefined && wait.botId === task.botId;
}

function taskRank(task: BotTask, waitingTaskIds: ReadonlySet<BotTask["id"]>): number {
  if (waitingTaskIds.has(task.id)) return 0;
  if (task.status === "active" || task.status === "planning") return 1;
  if (task.status === "queued") return 2;
  return 3;
}

function taskTimestamp(task: BotTask): string {
  return task.completedAt ?? task.createdAt;
}

function BotTaskRow({
  bot,
  task,
  selected,
  waitKind,
  date,
  onActivate,
}: {
  readonly bot: Bot;
  readonly task: BotTask;
  readonly selected: boolean;
  readonly waitKind: WaitKind | null;
  readonly date: string;
  readonly onActivate: (task: BotTask) => void;
}) {
  const gt = useGT();
  const status = (() => {
    if (waitKind === "approval") return gt`Waiting on approval`;
    if (waitKind === "answer") return gt`Answer needed`;
    switch (task.status) {
      case "queued":
        return gt({ context: "bot task status" })`Queued`;
      case "planning":
        return gt({ context: "bot task status" })`Planning`;
      case "active":
        return gt({ context: "bot task status" })`Working`;
      case "awaiting_approval":
        return gt({ context: "bot task status" })`Awaiting approval`;
      case "reviewing":
        return gt({ context: "bot task status" })`In review`;
      case "done":
        return gt({ context: "bot task status" })`Done`;
      case "failed":
        return gt({ context: "bot task status" })`Failed`;
      case "cancelled":
        return gt({ context: "bot task status" })`Cancelled`;
    }
  })();
  const label = [bot.name, task.prompt, status, date].join(", ");

  return (
    <li className="list-none">
      <button
        type="button"
        data-active={selected || undefined}
        aria-current={selected ? "page" : undefined}
        aria-label={label}
        onClick={() => onActivate(task)}
        className={cn(
          "flex w-full cursor-pointer items-start gap-2 rounded-lg px-2 py-2 text-left outline-hidden ring-ring transition-colors motion-reduce:transition-none",
          "hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset",
          "data-[active=true]:bg-sidebar-row-active dark:data-[active=true]:bg-sidebar-foreground/10 data-[active=true]:text-sidebar-foreground",
        )}
      >
        <BotAvatar hue={bot.avatarHue} still className="mt-0.5 size-6" />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-baseline gap-2">
            <span className="min-w-0 flex-1 truncate text-xs font-semibold text-sidebar-foreground">
              {bot.name}
            </span>
            <span className="shrink-0 text-3xs text-sidebar-muted-foreground/70 tabular-nums">
              {date}
            </span>
          </span>
          <span className="mt-0.5 flex min-w-0 items-center gap-1.5">
            <span className="min-w-0 flex-1 truncate text-2xs text-sidebar-muted-foreground">
              {task.prompt}
            </span>
            <span
              className={cn(
                "shrink-0 text-3xs",
                waitKind !== null
                  ? "text-warning"
                  : task.status === "active" || task.status === "planning"
                    ? "text-primary"
                    : "text-sidebar-muted-foreground/70",
              )}
            >
              {status}
            </span>
          </span>
        </span>
      </button>
    </li>
  );
}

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
  const locale = useLocale();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const [searchQuery, setSearchQuery] = useState("");
  const [assigning, setAssigning] = useState(false);
  const [assignmentPrompt, setAssignmentPrompt] = useState("");
  const [selectedBotId, setSelectedBotId] = useState<BotId | null>(null);
  const [submittingAssignment, setSubmittingAssignment] = useState(false);
  const selectedTaskId = useLocation({
    select: (location) =>
      location.pathname === "/bots" && typeof location.search.task === "string"
        ? location.search.task
        : null,
  });

  const activeBots = bots.filter((bot) => bot.archivedAt === null);
  const activeBotIds = new Set(activeBots.map((bot) => bot.id));
  const botById = new Map(activeBots.map((bot) => [bot.id, bot] as const));
  const activeBotTasks = tasks.filter((task) => activeBotIds.has(task.botId));
  const visibleWorkTasks = activeBotTasks.filter((task) => task.kind === "task");
  const waits = botRuntimeWaits(useQuietThreadShells(), environmentId);
  const pendingRequestIds = new Set(pendingBotRequests(activeBotTasks).map((task) => task.id));
  const waitKinds = new Map<BotTask["id"], WaitKind>();
  for (const task of visibleWorkTasks) {
    const runtimeWait = taskParkedOnUser(task, waits);
    if (!pendingRequestIds.has(task.id) && !runtimeWait) continue;
    if (task.status === "awaiting_approval") {
      waitKinds.set(task.id, "approval");
      continue;
    }
    const wait = task.threadId === null ? undefined : waits.get(task.threadId);
    waitKinds.set(task.id, runtimeWait && wait?.hasPendingApprovals ? "approval" : "answer");
  }
  const waitingTaskIds = new Set(waitKinds.keys());

  const dateFormatter = new Intl.DateTimeFormat(locale, { month: "numeric", day: "numeric" });
  const query = searchQuery.trim().toLowerCase();
  const workTasks = visibleWorkTasks
    .filter((task) => {
      if (query === "") return true;
      const bot = botById.get(task.botId);
      return (
        bot?.name.toLowerCase().includes(query) === true ||
        task.prompt.toLowerCase().includes(query)
      );
    })
    .toSorted((a, b) => {
      const rank = taskRank(a, waitingTaskIds) - taskRank(b, waitingTaskIds);
      if (rank !== 0) return rank;
      return taskTimestamp(b).localeCompare(taskTimestamp(a)) || a.id.localeCompare(b.id);
    });
  const assignmentBot =
    activeBots.find((bot) => bot.id === selectedBotId) ??
    activeBots.find((bot) => bot.role === "master") ??
    activeBots[0];

  const assignTask = useAtomCommand(serverEnvironment.enqueueBotTask, {
    label: "bot task assignment",
    reportFailure: false,
  });
  const canAssignTask = useAtomValue(
    serverEnvironment.enqueueBotTask.permissionAtom(environmentId),
  );

  const openTask = (task: BotTask) => {
    if (isMobile) setOpenMobile(false);
    void navigate({
      to: "/bots",
      search: {
        environment: environmentId,
        bot: task.botId,
        task: task.id,
        panel: "work",
      },
    });
  };

  const submitAssignment = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const prompt = assignmentPrompt.trim();
    if (!assignmentBot || prompt === "" || submittingAssignment) return;
    setSubmittingAssignment(true);
    try {
      const result = await assignTask({
        environmentId,
        input: { botId: assignmentBot.id, prompt, kind: "task" },
      });
      if (result._tag !== "Success") {
        toastManager.add({
          type: "error",
          title: gt`Could not hand the work to ${{ bot: assignmentBot.name }}.`,
        });
        return;
      }
      setAssignmentPrompt("");
      setAssigning(false);
    } finally {
      setSubmittingAssignment(false);
    }
  };

  return (
    <SidebarContent
      className="min-h-full"
      fixedHeader={
        <SidebarGroup className="z-[1]">
          <div className="flex items-center gap-1">
            <div className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg border border-sidebar-border/70 bg-transparent px-2 py-1.5 text-sm font-medium text-sidebar-muted-foreground transition-colors hover:border-sidebar-border hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-within:border-primary/60 focus-within:bg-sidebar-row-hover focus-within:text-sidebar-foreground focus-within:ring-1 focus-within:ring-inset focus-within:ring-ring/70">
              <SearchIcon className="size-4 shrink-0 text-(--sidebar-icon-color)" />
              <SidebarInput
                nativeInput
                type="search"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.currentTarget.value)}
                placeholder={gt({ context: "search field placeholder" })`Search`}
                aria-label={gt`Search tasks`}
                className="min-w-0 flex-1"
              />
              {searchQuery !== "" ? (
                <Button
                  type="button"
                  size="icon-micro"
                  variant="ghost-muted"
                  className="shrink-0"
                  aria-label={gt`Clear task search`}
                  onClick={() => setSearchQuery("")}
                >
                  <XIcon className="size-3" />
                </Button>
              ) : null}
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={gt`Assign a task`}
              aria-expanded={assigning}
              disabled={activeBots.length === 0 || !canAssignTask}
              onClick={() => setAssigning((value) => !value)}
            >
              <PlusIcon className="size-3.5" />
            </Button>
          </div>
          {assigning ? (
            <form className="mt-1.5 flex flex-col gap-1.5" onSubmit={submitAssignment}>
              <select
                aria-label={gt`Choose the bot to assign`}
                value={assignmentBot?.id ?? ""}
                disabled={submittingAssignment}
                onChange={(event) => {
                  const bot = activeBots.find(
                    (candidate) => candidate.id === event.currentTarget.value,
                  );
                  setSelectedBotId(bot?.id ?? null);
                }}
                className="h-8 w-full rounded-lg border border-sidebar-border/70 bg-sidebar px-2 text-xs text-sidebar-foreground outline-hidden ring-ring focus-visible:border-primary/60 focus-visible:ring-2 focus-visible:ring-inset disabled:opacity-64"
              >
                {activeBots.map((bot) => (
                  <option key={bot.id} value={bot.id}>
                    {bot.name}
                  </option>
                ))}
              </select>
              <input
                aria-label={gt`Describe the work to assign`}
                value={assignmentPrompt}
                disabled={submittingAssignment}
                onChange={(event) => setAssignmentPrompt(event.currentTarget.value)}
                placeholder={gt`What should happen?`}
                className="h-8 w-full rounded-lg border border-sidebar-border/70 bg-sidebar px-2 text-xs text-sidebar-foreground outline-hidden ring-ring placeholder:text-sidebar-muted-foreground/70 focus-visible:ring-2 focus-visible:ring-inset disabled:opacity-64"
              />
              <Button
                type="submit"
                size="xs"
                disabled={
                  !assignmentBot ||
                  !canAssignTask ||
                  assignmentPrompt.trim() === "" ||
                  submittingAssignment
                }
              >
                {submittingAssignment ? gt`Assigning…` : gt`Assign the work`}
              </Button>
            </form>
          ) : null}
        </SidebarGroup>
      }
    >
      <SidebarGroup className="flex-1" role="presentation">
        {workTasks.length > 0 ? (
          <ul aria-label={gt`Tasks`} className="flex flex-col gap-px">
            {workTasks.map((task) => {
              const bot = botById.get(task.botId);
              if (!bot) return null;
              return (
                <BotTaskRow
                  key={task.id}
                  bot={bot}
                  task={task}
                  selected={selectedTaskId === task.id}
                  waitKind={waitKinds.get(task.id) ?? null}
                  date={dateFormatter.format(new Date(taskTimestamp(task)))}
                  onActivate={openTask}
                />
              );
            })}
          </ul>
        ) : (
          <p className="px-2 pt-1 text-2xs text-sidebar-muted-foreground">
            {query !== ""
              ? gt({ context: "bot task sidebar search empty" })`No tasks match.`
              : gt({ context: "bot task sidebar empty" })`No tasks yet.`}
          </p>
        )}
      </SidebarGroup>
    </SidebarContent>
  );
}
