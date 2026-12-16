import type { Bot, BotId, BotTask, EnvironmentId } from "@stego-dev/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ArrowUpIcon, ChevronDownIcon, CircleCheckIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { botRuntimeWaits, pendingBotRequests, type BotWaitShell } from "~/state/bots";
import { useQuietThreadShells } from "~/state/entities";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { useAtomValue } from "@effect/atom-react";
import { toastManager } from "../ui/toast";
import { BotAvatar } from "./BotAvatar";
import { readLastBotId, rememberLastBotId } from "./BotsPage";

// "Needs you" mirrors botActivity exactly: the canonical pendingBotRequests set — shared by
// the sidebar, palette, notifications and conversation — plus live turns parked on user input,
// which the sidebar reads off the thread shells. The home must not invent a second truth.
function taskParkedOnUser(
  task: BotTask,
  waits: ReadonlyMap<BotWaitShell["id"], BotWaitShell>,
): boolean {
  if (task.status !== "active" && task.status !== "planning") return false;
  if (task.threadId === null) return false;
  const wait = waits.get(task.threadId);
  return wait !== undefined && wait.botId === task.botId;
}

function homeTaskGroups(
  tasks: readonly BotTask[],
  activeBotIds: ReadonlySet<BotId>,
  waits: ReadonlyMap<BotWaitShell["id"], BotWaitShell>,
) {
  const own = tasks.filter((task) => activeBotIds.has(task.botId));
  const needing = new Set(pendingBotRequests(own).map((task) => task.id));
  const needsYou = own.filter((task) => needing.has(task.id) || taskParkedOnUser(task, waits));
  const needingIds = new Set(needsYou.map((task) => task.id));
  return {
    needsYou,
    inProgress: own.filter(
      (task) =>
        (task.status === "active" || task.status === "planning") && !needingIds.has(task.id),
    ),
    queued: own.filter((task) => task.status === "queued"),
  };
}

function HomeTaskRow({
  task,
  bot,
  statusLabel,
  onOpen,
}: {
  readonly task: BotTask;
  readonly bot: Bot;
  readonly statusLabel: string;
  readonly onOpen: (task: BotTask) => void;
}) {
  return (
    <li className="list-none">
      <button
        type="button"
        onClick={() => onOpen(task)}
        className="flex w-full cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-left outline-hidden ring-ring transition-colors motion-reduce:transition-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-inset"
      >
        <BotAvatar hue={bot.avatarHue} className="size-6" />
        <span className="min-w-0 flex-1 truncate text-sm text-foreground">{task.prompt}</span>
        <span className="hidden max-w-32 truncate text-xs text-muted-foreground sm:inline">
          {bot.name}
        </span>
        <span className="shrink-0 text-xs text-muted-foreground">{statusLabel}</span>
      </button>
    </li>
  );
}

function HomeTaskSection({
  title,
  tasks,
  botsById,
  statusLabel,
  onOpen,
}: {
  readonly title: string;
  readonly tasks: readonly BotTask[];
  readonly botsById: ReadonlyMap<BotId, Bot>;
  readonly statusLabel: (task: BotTask) => string;
  readonly onOpen: (task: BotTask) => void;
}) {
  if (tasks.length === 0) return null;
  const ordered = tasks.toSorted((a, b) => b.createdAt.localeCompare(a.createdAt));
  return (
    <section className="flex flex-col gap-1">
      <div className="flex items-baseline gap-2 px-3">
        <h2 className="text-xs font-medium text-muted-foreground">{title}</h2>
        <span className="text-xs text-muted-foreground/70">{tasks.length}</span>
      </div>
      <ul className="flex flex-col">
        {ordered.flatMap((task) => {
          const bot = botsById.get(task.botId);
          if (bot === undefined) return [];
          return [
            <HomeTaskRow
              key={task.id}
              task={task}
              bot={bot}
              statusLabel={statusLabel(task)}
              onOpen={onOpen}
            />,
          ];
        })}
      </ul>
    </section>
  );
}

/**
 * The bots mode landing: one place to hand work to any bot and to scan everything the team is
 * holding, in the spirit of OpenBot's task home. The URL owns navigation — a home address simply
 * has no bot, and rows deep-link into the owning bot's conversation.
 */
export function BotsHome({
  environmentId,
  bots,
  tasks,
}: {
  readonly environmentId: EnvironmentId;
  readonly bots: readonly Bot[];
  readonly tasks: readonly BotTask[];
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const activeBots = bots.filter((bot) => bot.archivedAt === null);
  const botsById = new Map(bots.map((bot) => [bot.id, bot] as const));
  const activeBotIds = new Set(activeBots.map((bot) => bot.id));

  const [pickedBotId, setPickedBotId] = useState<BotId | null>(() => {
    const remembered = readLastBotId(environmentId);
    return (
      activeBots.find((bot) => bot.id === remembered)?.id ??
      activeBots.find((bot) => bot.role === "master")?.id ??
      activeBots[0]?.id ??
      null
    );
  });
  const [pickerOpen, setPickerOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);

  const enqueueTask = useAtomCommand(serverEnvironment.enqueueBotTask, {
    label: "bots home enqueue",
    reportFailure: false,
  });
  const canEnqueue = useAtomValue(serverEnvironment.enqueueBotTask.permissionAtom(environmentId));

  const pickedBot =
    pickedBotId === null ? undefined : activeBots.find((bot) => bot.id === pickedBotId);
  const pickerBots = activeBots.toSorted(
    (a, b) => (a.role === "master" ? 0 : 1) - (b.role === "master" ? 0 : 1),
  );

  const send = async () => {
    const prompt = draft.trim();
    if (prompt === "" || pickedBot === undefined || sending) return;
    setSending(true);
    try {
      const result = await enqueueTask({
        environmentId,
        input: { botId: pickedBot.id, prompt, kind: "task" },
      });
      if (result._tag === "Success") {
        setDraft("");
      } else {
        toastManager.add({
          type: "error",
          title: gt`Could not hand the work to ${{ bot: pickedBot.name }}.`,
        });
      }
    } finally {
      setSending(false);
    }
  };

  const openTask = (task: BotTask) => {
    void navigate({
      to: "/bots",
      search: { environment: environmentId, bot: task.botId, task: task.id },
    });
  };

  const waits = botRuntimeWaits(useQuietThreadShells(), environmentId);
  const groups = homeTaskGroups(tasks, activeBotIds, waits);
  const inputDisabled = !canEnqueue || pickedBot === undefined || sending;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto scrollbar-gutter-both">
      <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col justify-center gap-8 px-6 py-10">
        <div className="flex flex-col gap-3 text-center">
          <h1 className="text-balance text-3xl font-semibold tracking-tight text-foreground">
            <T>Hand it off.</T>
            <br />
            <span className="text-stego-cobalt">
              <T>Come back to answers.</T>
            </span>
          </h1>
          <p className="text-sm text-muted-foreground">
            <T>Your bots work through their queues in parallel. The answers wait here.</T>
          </p>
        </div>

        <form
          className="flex items-center gap-2 rounded-full border border-border bg-background py-1.5 pl-1.5 pr-1.5 shadow-sm focus-within:ring-2 focus-within:ring-inset focus-within:ring-ring"
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
        >
          <div className="relative">
            <button
              type="button"
              disabled={activeBots.length === 0}
              onClick={() => setPickerOpen((open) => !open)}
              aria-label={gt`Choose the bot to assign`}
              className="flex h-8 cursor-pointer items-center gap-1.5 rounded-full bg-muted/70 pl-1.5 pr-2 text-sm font-medium text-foreground outline-hidden ring-ring transition-colors motion-reduce:transition-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset disabled:cursor-not-allowed disabled:opacity-60"
            >
              {pickedBot !== undefined ? (
                <BotAvatar hue={pickedBot.avatarHue} className="size-5" />
              ) : null}
              <span className="max-w-28 truncate">{pickedBot?.name ?? gt`No bot`}</span>
              <ChevronDownIcon className="size-3.5 text-muted-foreground" aria-hidden />
            </button>
            {pickerOpen ? (
              <>
                <button
                  type="button"
                  aria-label={gt`Close the bot picker`}
                  className="fixed inset-0 z-10 cursor-default"
                  onClick={() => setPickerOpen(false)}
                />
                <ul className="absolute left-0 top-full z-20 mt-1.5 flex w-56 flex-col gap-0.5 rounded-xl border border-border bg-popover p-1 shadow-md">
                  {pickerBots.map((bot) => (
                    <li key={bot.id} className="list-none">
                      <button
                        type="button"
                        onClick={() => {
                          setPickedBotId(bot.id);
                          rememberLastBotId(environmentId, bot.id);
                          setPickerOpen(false);
                        }}
                        className={cn(
                          "flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm outline-hidden ring-ring transition-colors motion-reduce:transition-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-inset",
                          bot.id === pickedBotId && "bg-muted/60 font-medium",
                        )}
                      >
                        <BotAvatar hue={bot.avatarHue} className="size-5" />
                        <span className="min-w-0 flex-1 truncate">{bot.name}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
          </div>
          <input
            type="text"
            value={draft}
            disabled={inputDisabled}
            onChange={(event) => setDraft(event.currentTarget.value)}
            placeholder={gt`What should happen?`}
            aria-label={gt`Describe the work to assign`}
            className="h-8 min-w-0 flex-1 bg-transparent text-sm text-foreground outline-hidden placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-60"
          />
          <button
            type="submit"
            disabled={inputDisabled || draft.trim() === ""}
            aria-label={gt`Assign the work`}
            className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-foreground text-background outline-hidden ring-ring transition-opacity motion-reduce:transition-none hover:opacity-85 focus-visible:ring-2 focus-visible:ring-inset disabled:cursor-not-allowed disabled:opacity-40"
          >
            <ArrowUpIcon className="size-4" aria-hidden />
          </button>
        </form>

        <div className="flex flex-col gap-5">
          <HomeTaskSection
            title={gt`Needs you`}
            tasks={groups.needsYou}
            botsById={botsById}
            statusLabel={(task) =>
              task.status === "awaiting_approval" ? gt`Waiting on approval` : gt`Answer needed`
            }
            onOpen={openTask}
          />
          <HomeTaskSection
            title={gt`In progress`}
            tasks={groups.inProgress}
            botsById={botsById}
            statusLabel={() => gt`Working`}
            onOpen={openTask}
          />
          <HomeTaskSection
            title={gt`Queued`}
            tasks={groups.queued}
            botsById={botsById}
            statusLabel={() => gt`In line`}
            onOpen={openTask}
          />
          {groups.needsYou.length === 0 &&
          groups.inProgress.length === 0 &&
          groups.queued.length === 0 ? (
            <p className="flex items-center justify-center gap-2 text-xs text-muted-foreground/80">
              <CircleCheckIcon className="size-3.5" aria-hidden />
              <T>Nothing in flight. Assign something above.</T>
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}
