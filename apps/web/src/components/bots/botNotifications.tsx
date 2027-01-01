import { msg } from "gt-react";
import type { AnyRouter } from "@tanstack/react-router";
import { LIVE_SWARM_LEAD, type EnvironmentId } from "@stego-dev/contracts";
import { truncate } from "@stego-dev/shared/String";
import type { AtomRegistry } from "effect/reactivity";

import { m } from "../../i18n/messages";
import { getClientSettings, subscribeClientSettings } from "../../hooks/useSettings";
import { environmentSummaries } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { isAssigned, openHireRequests, pendingBotRequests } from "../../state/bots";
import { environmentLiveSwarmsAtom } from "../../state/liveSwarms";
import {
  hasDesktopNotifications,
  hasNotificationSound,
  playNotificationSound,
  setNotificationBadge,
} from "../../threadNotifications";
import { isOver, liveSwarmPhase, needsOwner, type LiveSwarmPhase } from "../swarm/liveSwarm.logic";
import { toastManager } from "../ui/toast";
import { BotAvatar, type BotFace } from "./BotAvatar";
import { isLiveTask, taskTitle } from "./BotConversation.logic";
import { compactBotPreviewText } from "./BotStatus.logic";

interface Announcement {
  /** Told once for as long as it holds. */
  readonly key: ReadonlyArray<string | number>;
  readonly bot: { readonly id: string; readonly name: string; readonly avatarHue: number };
  readonly face: BotFace;
  readonly tone: "warning" | "info" | "success" | "error";
  /** What happened, said after the bot's name. */
  readonly headline: string;
  readonly title: string;
  readonly target: { readonly task: string } | { readonly swarm: string };
  /** The master, whose chat has everything its owner can approve. It is answered there then. */
  readonly chiefId?: string | undefined;
}

/** What a swarm has to say to its owner in each phase that is worth a word. */
function swarmHeadline(phase: LiveSwarmPhase): Pick<Announcement, "face" | "tone" | "headline"> {
  switch (phase) {
    case "approval":
      return { face: "asking", tone: "warning", headline: m(msg("Approval needed")) };
    case "stalled":
      return { face: "asking", tone: "warning", headline: m(msg("The swarm is stuck")) };
    case "done":
      return { face: "happy", tone: "success", headline: m(msg("The swarm is done")) };
    case "partial":
      return { face: "idle", tone: "warning", headline: m(msg("The swarm is partly done")) };
    case "blocked":
      return {
        face: "failed",
        tone: "warning",
        headline: m(msg("The swarm could not reach its goal")),
      };
    case "failed":
      return { face: "failed", tone: "error", headline: m(msg("The swarm failed")) };
    case "asking":
    case "planning":
    case "working":
    case "stopped":
      return { face: "asking", tone: "info", headline: m(msg("Answer needed")) };
  }
}

/**
 * Tells the owner once when a task or a swarm starts waiting on them, when a swarm is over, and when
 * work is out of usage or failed for good. The thread coordinator cannot: threads never see bot-level
 * approvals, and bots see to a turn that failed themselves. Each announcement is keyed by what it is
 * about, and clears only when that resolves.
 */
export function startBotNotifications(registry: AtomRegistry.AtomRegistry, router: AnyRouter) {
  // identity -> dismiss handle: each approval or question is told exactly once per resolution.
  const announced = new Map<string, () => void>();
  const unsubscribes = new Map<EnvironmentId, () => void>();
  // Swarms and tasks seen at work in here. The end of any other one is old news.
  const seenAtWork = new Set<string>();

  /** The owner looks at it already: at the task, the bot's chat, or the page that tells of its swarm. */
  const viewing = (environmentId: EnvironmentId, { bot, chiefId, target }: Announcement) => {
    const location = router.state.location;
    if (location.pathname !== "/bots") return false;
    const search = location.search as {
      readonly environment?: string;
      readonly bot?: string;
      readonly task?: string;
      readonly swarm?: string;
    };
    if (search.environment !== environmentId || search.bot === undefined) return false;
    if (search.bot === chiefId) return true;
    if (search.bot !== bot.id) return false;
    return "task" in target
      ? search.swarm === undefined && (search.task ?? target.task) === target.task
      : search.swarm === undefined || search.swarm === target.swarm;
  };

  // One badge count per live desktop notification, keyed so a manual close, a click, a
  // resolution and a disconnect each remove exactly their own contribution.
  const desktopBadgeKeys = new Set<string>();
  const dropBadgeKey = (key: string) => {
    if (!desktopBadgeKeys.delete(key)) return;
    setNotificationBadge(desktopBadgeKeys.size, "bots");
  };

  const announce = (
    environmentId: EnvironmentId,
    identity: string,
    announcement: Announcement,
  ): (() => void) => {
    const { bot, chiefId, face, headline, target, title, tone } = announcement;
    const heading = `${bot.name} · ${headline}`;
    const open = () => {
      window.focus();
      void window.desktopBridge?.revealWindow().catch(() => undefined);
      void router.navigate({
        to: "/bots",
        search: {
          environment: environmentId,
          ...(chiefId === undefined ? { bot: bot.id, ...target } : { bot: chiefId }),
        },
      });
    };
    const { notificationMode, inAppNotificationsEnabled } = getClientSettings();
    const focused = document.visibilityState === "visible" && document.hasFocus();
    const looking = focused && viewing(environmentId, announcement);
    // A swarm goes on for long enough that its owner is likely to be somewhere else by then.
    if ("swarm" in target && !looking && hasNotificationSound(notificationMode)) {
      void playNotificationSound(face === "asking" ? "input" : "completion", () =>
        hasNotificationSound(getClientSettings().notificationMode),
      );
    }
    if (inAppNotificationsEnabled && focused && !looking) {
      const toastId = toastManager.add({
        type: tone,
        title: heading,
        description: title,
        data: {
          hideCopyButton: true,
          leadingIcon: (
            <BotAvatar hue={bot.avatarHue} face={face} className="size-6 shrink-0 -translate-x-1" />
          ),
        },
        actionProps: {
          children: "swarm" in target ? m(msg("Open the swarm")) : m(msg("Open bot")),
          onClick: open,
        },
      });
      return () => toastManager.close(toastId);
    }
    if (
      !hasDesktopNotifications(notificationMode) ||
      focused ||
      typeof Notification === "undefined" ||
      Notification.permission !== "granted"
    ) {
      return () => {};
    }
    try {
      const notification = new Notification(heading, { body: title, silent: true });
      desktopBadgeKeys.add(identity);
      setNotificationBadge(desktopBadgeKeys.size, "bots");
      const dismiss = () => {
        window.removeEventListener("focus", dismiss);
        notification.close();
        dropBadgeKey(identity);
      };
      notification.addEventListener("click", () => {
        dismiss();
        open();
      });
      // A manual close drops the badge but not the announcement: re-notifying for the same
      // unanswered request would nag, so only resolution reopens the slot.
      notification.addEventListener("close", () => dropBadgeKey(identity));
      // Nothing resolves an ending, so whoever comes back to the app has been told.
      if (face !== "asking") window.addEventListener("focus", dismiss);
      return dismiss;
    } catch {
      // Some browsers expose Notification but reject desktop presentation.
      return () => {};
    }
  };

  /** Says what is new among all that holds now, and takes back what no longer does. */
  const settle = (
    environmentId: EnvironmentId,
    source: "tasks" | "swarms",
    due: ReadonlyArray<Announcement>,
  ) => {
    const identities = new Set<string>();
    for (const announcement of due) {
      const identity = JSON.stringify([environmentId, source, ...announcement.key]);
      identities.add(identity);
      if (announced.has(identity)) continue;
      announced.set(identity, announce(environmentId, identity, announcement));
    }
    const own = `[${JSON.stringify(environmentId)},${JSON.stringify(source)},`;
    for (const [identity, dismiss] of announced) {
      if (!identity.startsWith(own) || identities.has(identity)) continue;
      dismiss();
      announced.delete(identity);
    }
  };

  const reconcileTasks = (environmentId: EnvironmentId) => {
    const result = registry.get(serverEnvironment.botsLive({ environmentId, input: {} }));
    const snapshot = result._tag === "Success" ? result.value : null;
    if (snapshot === null) return;
    const activeBots = new Map(
      snapshot.bots.filter((bot) => bot.archivedAt === null).map((bot) => [bot.id as string, bot]),
    );
    const chiefId = snapshot.bots.find(
      (bot) => bot.role === "chief" && bot.archivedAt === null,
    )?.id;
    const due: Array<Announcement> = [];
    for (const { botId, hire, id } of openHireRequests(snapshot.suggestions)) {
      const bot = activeBots.get(botId);
      if (bot === undefined) continue;
      due.push({
        key: [botId, id, "hire"],
        bot,
        face: "asking",
        tone: "warning",
        headline: m(msg("Approval needed")),
        title: truncate(m(msg`Wants to add ${{ bot: hire.name }}`), 120),
        target: { task: hire.forTaskId },
        chiefId,
      });
    }
    const tasksByBot = new Map<string, (typeof snapshot.tasks)[number][]>();
    for (const task of snapshot.tasks) {
      const list = tasksByBot.get(task.botId as string);
      if (list) list.push(task);
      else tasksByBot.set(task.botId as string, [task]);
    }
    for (const [botId, tasks] of tasksByBot) {
      const bot = activeBots.get(botId);
      if (bot === undefined) continue;
      // Resolution is per-bot truth: an answered question or decided plan never lingers.
      for (const task of pendingBotRequests(tasks)) {
        const approval = task.status === "awaiting_approval";
        due.push({
          key: [task.botId, task.id, approval ? "approval" : "answer"],
          bot,
          face: "asking",
          tone: approval ? "warning" : "info",
          headline: approval ? m(msg("Approval needed")) : m(msg("Answer needed")),
          title: truncate(taskTitle(task, snapshot.tasks), 120),
          target: { task: task.id },
          chiefId: approval ? chiefId : undefined,
        });
      }
      for (const task of tasks) {
        if (isLiveTask(task) || task.status === "reviewing") seenAtWork.add(task.id);
        const about = {
          bot,
          title: truncate(taskTitle(task, snapshot.tasks), 120),
          target: { task: task.id },
        };
        if (isLiveTask(task) && task.failureDetail?.class === "usage_limit") {
          // One notice for all work that waits for the same accounts.
          const account = task.modelSelection?.poolId ?? task.modelSelection?.instanceId ?? botId;
          due.push({
            ...about,
            key: [account, "limit"],
            face: "cooldown",
            tone: "warning",
            headline: m(msg("Usage limit reached")),
          });
        }
        // Whoever handed the work on hears of it first, and a review goes back to what it reviews.
        if (
          (task.status === "failed" || (task.status === "done" && task.outcome === "failed")) &&
          task.kind !== "review" &&
          !isAssigned(task) &&
          seenAtWork.has(task.id)
        ) {
          due.push({
            ...about,
            key: [botId, task.id, "failed"],
            face: "failed",
            tone: "error",
            headline: m(msg({ context: "bot sidebar row status" })`Failed`),
          });
        }
      }
    }
    settle(environmentId, "tasks", due);
  };

  const reconcileSwarms = (environmentId: EnvironmentId) => {
    const swarms = registry.get(environmentLiveSwarmsAtom(environmentId));
    if (swarms === null) return;
    const due: Array<Announcement> = [];
    for (const swarm of swarms) {
      const phase = liveSwarmPhase(swarm);
      const over = isOver(phase);
      if (!over) seenAtWork.add(swarm.id);
      // A member that waits for a permission is told of by its thread, which leads to the swarm.
      const asks = needsOwner(phase) && (phase !== "asking" || swarm.question !== null);
      if (!asks && !(over && seenAtWork.has(swarm.id))) continue;
      const lead = swarm.faces.find((face) => face.handle === LIVE_SWARM_LEAD);
      if (lead === undefined) continue;
      const question = phase === "asking" ? swarm.question : null;
      due.push({
        key: [swarm.botId, swarm.id, over ? "over" : phase, question?.seq ?? 0],
        bot: { id: swarm.botId, name: lead.name, avatarHue: lead.avatarHue },
        ...swarmHeadline(phase),
        title: truncate(compactBotPreviewText(question?.body) ?? swarm.title, 120),
        target: { swarm: swarm.id },
      });
    }
    settle(environmentId, "swarms", due);
  };

  const sync = () => {
    const connected = registry.get(environmentSummaries.connectedEnvironmentIdsAtom);
    for (const environmentId of connected) {
      if (unsubscribes.has(environmentId)) continue;
      const stopTasks = registry.subscribe(
        serverEnvironment.botsLive({ environmentId, input: {} }),
        () => reconcileTasks(environmentId),
      );
      const stopSwarms = registry.subscribe(environmentLiveSwarmsAtom(environmentId), () =>
        reconcileSwarms(environmentId),
      );
      unsubscribes.set(environmentId, () => {
        stopTasks();
        stopSwarms();
      });
      reconcileTasks(environmentId);
      reconcileSwarms(environmentId);
    }
    for (const [environmentId, unsubscribe] of unsubscribes) {
      if (connected.includes(environmentId)) continue;
      unsubscribe();
      unsubscribes.delete(environmentId);
      for (const [identity, dismiss] of announced) {
        if (!identity.startsWith(`[${JSON.stringify(environmentId)},`)) continue;
        dismiss();
        announced.delete(identity);
      }
    }
  };

  const unsubs = [
    registry.subscribe(environmentSummaries.connectedEnvironmentIdsAtom, sync),
    subscribeClientSettings(sync),
  ];
  sync();

  return () => {
    for (const unsub of unsubs) unsub();
    for (const unsubscribe of unsubscribes.values()) unsubscribe();
    for (const dismiss of announced.values()) dismiss();
    announced.clear();
  };
}
