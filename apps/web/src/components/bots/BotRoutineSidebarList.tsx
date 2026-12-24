import { useAtomValue } from "@effect/atom-react";
import type { Bot, BotId, BotRoutine, BotRoutineId, EnvironmentId } from "@stego-dev/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { PlusIcon } from "lucide-react";
import type { MouseEvent } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import { openContextMenu } from "~/contextMenuActions";
import { useClientSettings } from "~/hooks/useSettings";
import { useListMotion } from "~/hooks/useListMotion";
import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";
import { usePanelAnimationSettings } from "~/panelAnimations";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatShortTimestamp, formatUpcomingDayHeading } from "../../timestampFormat";
import { usePageInView } from "../sidebar/mainAppLocation";
import { SlidingHighlight } from "../SlidingHighlight";
import { Button } from "../ui/button";
import { Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarContent, SidebarGroup, useSidebarMobile } from "../ui/sidebar";
import { toastManager } from "../ui/toast";
import { BotAvatar } from "./BotAvatar";
import { reportBotActionFailure } from "./BotDetailHeader";
import { botToneStyle } from "./BotMessage";
import { BotRoutineIdeas } from "./BotRoutineIdeas";
import { BOT_ROUTINE_IDEAS } from "./botRoutineCatalog";
import { useRoutineStatus, useScheduleLabel } from "./BotRoutines";
import { routineAgenda } from "./botRoutines.logic";
import { BotSettingsSheet } from "./BotSettingsSheet";

type BotRoutineEditorTarget = {
  readonly environmentId: EnvironmentId;
  readonly botId: BotId;
  /** Null writes a new routine, filled from `ideaId` when there is one. */
  readonly routineId: BotRoutineId | null;
  readonly ideaId?: string | undefined;
};

declare module "@tanstack/react-router" {
  interface HistoryState {
    botSidebarRoutineEditor?: BotRoutineEditorTarget;
  }
}

function useOpenRoutineEditor(environmentId: EnvironmentId) {
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  return (target: Omit<BotRoutineEditorTarget, "environmentId">) => {
    if (isMobile) setOpenMobile(false);
    void navigate({
      to: "/bots",
      search: { environment: environmentId, bot: target.botId },
      state: { botSidebarRoutineEditor: { environmentId, ...target } },
    });
  };
}

/** Starts a routine from the sidebar, asking which bot it is for when there is a choice. */
export function NewRoutineButton({
  bots,
  environmentId,
}: {
  readonly bots: readonly Bot[];
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const openEditor = useOpenRoutineEditor(environmentId);
  const canWrite = useAtomValue(serverEnvironment.upsertBotRoutine.permissionAtom(environmentId));
  const activeBots = bots.filter((bot) => bot.archivedAt === null);
  const onlyBot = activeBots.length === 1 ? activeBots[0] : undefined;
  const trigger = (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={gt`New routine`}
      className="shrink-0"
      disabled={activeBots.length === 0 || !canWrite}
      {...(onlyBot === undefined
        ? {}
        : { onClick: () => openEditor({ botId: onlyBot.id, routineId: null }) })}
    />
  );
  if (activeBots.length < 2) {
    return (
      <SharedTooltipTrigger label={gt`New routine`} render={trigger}>
        <PlusIcon />
      </SharedTooltipTrigger>
    );
  }
  return (
    <Menu>
      <SharedTooltipTrigger label={gt`New routine`} render={<MenuTrigger render={trigger} />}>
        <PlusIcon />
      </SharedTooltipTrigger>
      <MenuPopup align="end">
        <MenuGroup>
          <MenuGroupLabel>
            <T>Who should do it?</T>
          </MenuGroupLabel>
          {activeBots.map((bot) => (
            <MenuItem key={bot.id} onClick={() => openEditor({ botId: bot.id, routineId: null })}>
              <BotAvatar hue={bot.avatarHue} still className="size-6" />
              <span className="min-w-0 max-w-48 truncate">{bot.name}</span>
            </MenuItem>
          ))}
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}

/** What a right click on a routine offers: what its editor does, without opening it. */
function useRoutineMenu(
  environmentId: EnvironmentId,
  routine: BotRoutine,
  bot: Bot,
  onEdit: () => void,
) {
  const gt = useGT();
  const setEnabled = useAtomCommand(serverEnvironment.setBotRoutineEnabled, {
    label: "bot routine switch",
    reportFailure: false,
  });
  const runNow = useAtomCommand(serverEnvironment.runBotRoutineNow, {
    label: "bot routine run now",
    reportFailure: false,
  });
  const remove = useAtomCommand(serverEnvironment.deleteBotRoutine, {
    label: "bot routine delete",
    reportFailure: false,
  });
  const canWrite = useAtomValue(serverEnvironment.upsertBotRoutine.permissionAtom(environmentId));
  const { enabled, id, name } = routine;

  const run = async () => {
    const result = await runNow({ environmentId, input: { id } });
    if (result._tag !== "Success") {
      reportBotActionFailure(result, gt`Could not run the routine.`);
      return;
    }
    toastManager.add({
      type: "success",
      title: gt`Queued a run`,
      description: gt`The instruction is in ${bot.name}'s queue.`,
    });
  };
  const switchIt = async () => {
    const result = await setEnabled({ environmentId, input: { id, enabled: !enabled } });
    reportBotActionFailure(result, gt`Could not save the routine.`);
  };
  const removeIt = async () => {
    const confirmed = await requestConfirmDialog(gt`Delete the routine ${{ name }}?`, {
      variant: "destructive",
      confirmLabel: gt({ context: "verb, remove for good" })`Delete`,
    });
    if (confirmed !== true) return;
    const result = await remove({ environmentId, input: { id } });
    reportBotActionFailure(result, gt`Could not delete the routine.`);
  };

  return (event: MouseEvent) =>
    openContextMenu(event, [
      { label: gt`Edit`, run: onEdit },
      { label: gt`Run now`, disabled: !canWrite, run: () => void run() },
      {
        label: enabled
          ? gt({ context: "verb, stop a routine from starting by itself" })`Pause`
          : gt({ context: "verb, let a paused routine start by itself again" })`Resume`,
        disabled: !canWrite,
        run: () => void switchIt(),
      },
      {
        label: gt({ context: "verb, remove for good" })`Delete`,
        destructive: true,
        disabled: !canWrite,
        separatorBefore: true,
        run: () => void removeIt(),
      },
    ]);
}

function RoutineRow({
  environmentId,
  routine,
  bot,
  nowMs,
  selected,
  onOpen,
}: {
  readonly environmentId: EnvironmentId;
  readonly routine: BotRoutine;
  readonly bot: Bot;
  readonly nowMs: number;
  readonly selected: boolean;
  readonly onOpen: () => void;
}) {
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const status = useRoutineStatus()(routine, nowMs);
  const recurrence = useScheduleLabel(environmentId)(routine.schedule);
  const scheduled = routine.enabled && routine.nextRunAt !== null;
  const openMenu = useRoutineMenu(environmentId, routine, bot, onOpen);
  return (
    <button
      type="button"
      onContextMenu={openMenu}
      data-active={selected || undefined}
      data-highlight-key={routine.id}
      aria-current={selected ? "true" : undefined}
      aria-label={[routine.name, bot.name, recurrence, status.label].join(", ")}
      onClick={onOpen}
      style={botToneStyle(bot.avatarHue)}
      className="bot-tone relative flex min-h-13 w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-lg px-(--sidebar-row-content-inset) py-2 text-start outline-hidden transition-colors duration-150 not-data-active:hover:bg-sidebar-row-hover/70 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none"
    >
      <span
        className={cn(
          "flex shrink-0 transition-[opacity,filter] duration-300 motion-reduce:transition-none",
          !scheduled && "opacity-50 grayscale",
        )}
      >
        <BotAvatar hue={bot.avatarHue} still className="size-8" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-px">
        <span className="flex min-w-0 items-baseline gap-1.5">
          <span
            className={cn(
              "min-w-0 flex-1 truncate text-sm leading-5",
              scheduled ? "text-sidebar-foreground" : "text-sidebar-muted-foreground",
            )}
          >
            {routine.name}
          </span>
          {scheduled && routine.nextRunAt !== null ? (
            <time
              dateTime={routine.nextRunAt}
              className="shrink-0 text-xs text-sidebar-muted-foreground tabular-nums"
            >
              {formatShortTimestamp(routine.nextRunAt, timestampFormat)}
            </time>
          ) : null}
        </span>
        <span className="truncate text-xs leading-4.5 text-sidebar-muted-foreground">
          {status.tone === "error" ? (
            <span className="text-error-foreground">{`${status.label} · `}</span>
          ) : null}
          {`${bot.name} · ${recurrence}`}
        </span>
      </span>
    </button>
  );
}

/** Every bot's routines as an agenda: the day comes first, then who does what at which hour. */
export function BotRoutineSidebarList({
  bots,
  routines,
  environmentId,
}: {
  readonly bots: readonly Bot[];
  readonly routines: readonly BotRoutine[];
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const { durationMs: settingsAnimationMs } = usePanelAnimationSettings();
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  const openEditor = useOpenRoutineEditor(environmentId);
  const canWrite = useAtomValue(serverEnvironment.upsertBotRoutine.permissionAtom(environmentId));
  const activeBots = bots.filter((bot) => bot.archivedAt === null);
  const ideaBot = activeBots.find((bot) => bot.role === "master") ?? activeBots[0];
  const agenda = routineAgenda(
    routines.flatMap((routine) => {
      const bot = activeBots.find((candidate) => candidate.id === routine.botId);
      return bot === undefined ? [] : [{ routine, bot }];
    }),
    nowMs,
  );
  const layoutKey = JSON.stringify(
    agenda.map((group) => [group.key, ...group.items.map(({ routine }) => routine.id)]),
  );
  const attachListMotion = useListMotion(layoutKey);
  const target = usePageInView((location) => {
    const candidate = location.state.botSidebarRoutineEditor;
    return location.pathname === "/bots" &&
      candidate !== undefined &&
      candidate.environmentId === environmentId &&
      location.search.environment === environmentId &&
      location.search.bot === candidate.botId
      ? candidate
      : null;
  });
  const targetBot = target === null ? undefined : bots.find((bot) => bot.id === target.botId);

  const closeEditor = (closed: BotRoutineEditorTarget) => {
    void navigate({
      to: "/bots",
      search: { environment: closed.environmentId, bot: closed.botId },
      state: {},
      replace: true,
    }).then(() => {
      if (isMobile) setOpenMobile(true);
    });
  };

  return (
    <>
      <SidebarContent className="min-h-full">
        <SidebarGroup className="isolate flex-1" role="presentation">
          <SlidingHighlight
            activeKey={target?.routineId ?? null}
            layoutKey={layoutKey}
            className="-z-10"
          />
          {agenda.length > 0 ? (
            <ul
              ref={attachListMotion}
              aria-label={gt`Routines`}
              className="relative flex flex-col gap-0.5"
            >
              {agenda.flatMap((group) => [
                <li
                  key={group.key}
                  className="flex h-8 list-none items-center px-(--sidebar-row-content-inset) pt-1.5 text-xs font-medium text-sidebar-muted-foreground"
                >
                  {group.at !== null
                    ? formatUpcomingDayHeading(group.at, nowMs, messages)
                    : group.key === "paused"
                      ? gt({ context: "heading over routines that are off" })`Paused`
                      : gt({ context: "heading over one-off routines that ran" })`Finished`}
                </li>,
                ...group.items.map(({ routine, bot }) => (
                  <li key={routine.id} className="list-none">
                    <RoutineRow
                      environmentId={environmentId}
                      routine={routine}
                      bot={bot}
                      nowMs={nowMs}
                      selected={target?.routineId === routine.id}
                      onOpen={() => openEditor({ botId: bot.id, routineId: routine.id })}
                    />
                  </li>
                )),
              ])}
            </ul>
          ) : (
            <div className="flex flex-col gap-4 px-1 pt-2 text-sidebar-foreground">
              <p className="px-1 text-xs leading-5 text-sidebar-muted-foreground">
                <T>A routine is work a bot starts by itself, at the time you pick.</T>
              </p>
              {ideaBot !== undefined && canWrite ? (
                <BotRoutineIdeas
                  environmentId={environmentId}
                  onPick={(idea) =>
                    openEditor({ botId: ideaBot.id, routineId: null, ideaId: idea.id })
                  }
                />
              ) : null}
            </div>
          )}
        </SidebarGroup>
      </SidebarContent>
      {target !== null && targetBot !== undefined ? (
        <BotSettingsSheet
          key={`${environmentId}:${targetBot.id}:${target.routineId ?? "new"}`}
          environmentId={environmentId}
          bot={targetBot}
          initialRoutineId={target.routineId}
          initialRoutineIdea={BOT_ROUTINE_IDEAS.find((idea) => idea.id === target.ideaId)}
          open
          onClose={() => closeEditor(target)}
          animationDurationMs={settingsAnimationMs}
        />
      ) : null}
    </>
  );
}
