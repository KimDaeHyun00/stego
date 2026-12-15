import { msg } from "gt-react";
import type { AnyRouter } from "@tanstack/react-router";
import type { EnvironmentId } from "@stego-dev/contracts";
import type { AtomRegistry } from "effect/reactivity";
import { ShieldQuestionIcon, MessageCircleQuestionIcon } from "lucide-react";

import { m } from "../../i18n/messages";
import { getClientSettings, subscribeClientSettings } from "../../hooks/useSettings";
import { environmentSummaries } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { pendingBotRequests } from "../../state/bots";
import { hasDesktopNotifications, setNotificationBadge } from "../../threadNotifications";
import { toastManager } from "../ui/toast";

type RequestKind = "approval" | "answer";

const requestKind = (task: { readonly status: string }): RequestKind =>
  task.status === "awaiting_approval" ? "approval" : "answer";

/**
 * Tells the owner once when a task starts waiting on them — threads never see bot-level
 * approvals, so the thread coordinator cannot cover this. Every connected environment gets its
 * own subscription, each request one announcement keyed by environment, bot, task and kind, and
 * the toast or desktop notification clears only when that exact request resolves.
 */
export function startBotNotifications(registry: AtomRegistry.AtomRegistry, router: AnyRouter) {
  // identity -> dismiss handle: each approval or question is told exactly once per resolution.
  const announced = new Map<string, () => void>();
  const unsubscribes = new Map<EnvironmentId, () => void>();

  const identityOf = (
    environmentId: EnvironmentId,
    task: { readonly botId: string; readonly id: string },
    kind: RequestKind,
  ) => JSON.stringify([environmentId, task.botId, task.id, kind]);

  const viewingExactTask = (environmentId: EnvironmentId, botId: string, taskId: string) => {
    const location = router.state.location;
    if (location.pathname !== "/bots") return false;
    const search = location.search as {
      readonly environment?: string;
      readonly bot?: string;
      readonly task?: string;
    };
    return search.bot === botId && search.task === taskId && search.environment === environmentId;
  };

  // One badge count per live desktop notification, keyed so a manual close, a click, a
  // resolution and a disconnect each remove exactly their own contribution.
  const desktopBadgeKeys = new Set<string>();
  const dropBadgeKey = (key: string) => {
    if (!desktopBadgeKeys.delete(key)) return;
    setNotificationBadge(desktopBadgeKeys.size, "bots");
  };

  const announce = (input: {
    readonly environmentId: EnvironmentId;
    readonly botId: string;
    readonly taskId: string;
    readonly botName: string;
    readonly kind: RequestKind;
  }): (() => void) => {
    const title = input.kind === "approval" ? m(msg("Approval needed")) : m(msg("Answer needed"));
    const openBot = () => {
      window.focus();
      void window.desktopBridge?.revealWindow().catch(() => undefined);
      void router.navigate({
        to: "/bots",
        search: { environment: input.environmentId, bot: input.botId, task: input.taskId },
      });
    };
    const { notificationMode, inAppNotificationsEnabled } = getClientSettings();
    const focused = document.visibilityState === "visible" && document.hasFocus();
    if (
      inAppNotificationsEnabled &&
      focused &&
      !viewingExactTask(input.environmentId, input.botId, input.taskId)
    ) {
      const toastId = toastManager.add({
        type: "warning",
        title,
        description: input.botName,
        data: {
          hideCopyButton: true,
          leadingIcon:
            input.kind === "approval" ? (
              <ShieldQuestionIcon aria-hidden className="size-4 text-warning-foreground" />
            ) : (
              <MessageCircleQuestionIcon aria-hidden className="size-4 text-info-foreground" />
            ),
        },
        actionProps: {
          children: m(msg("Open bot")),
          onClick: openBot,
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
      const notification = new Notification(title, { body: input.botName, silent: true });
      const badgeKey = JSON.stringify([input.environmentId, input.botId, input.taskId, input.kind]);
      desktopBadgeKeys.add(badgeKey);
      setNotificationBadge(desktopBadgeKeys.size, "bots");
      notification.addEventListener("click", () => {
        dropBadgeKey(badgeKey);
        notification.close();
        openBot();
      });
      // A manual close drops the badge but not the announcement: re-notifying for the same
      // unanswered request would nag, so only resolution reopens the slot.
      notification.addEventListener("close", () => dropBadgeKey(badgeKey));
      return () => {
        notification.close();
        dropBadgeKey(badgeKey);
      };
    } catch {
      // Some browsers expose Notification but reject desktop presentation.
      return () => {};
    }
  };

  const reconcile = (environmentId: EnvironmentId) => {
    const result = registry.get(serverEnvironment.botsLive({ environmentId, input: {} }));
    const snapshot = result._tag === "Success" ? result.value : null;
    if (snapshot === null) return;
    const archivedBotIds = new Set(
      snapshot.bots.filter((bot) => bot.archivedAt !== null).map((bot) => bot.id as string),
    );
    const botNameById = new Map(snapshot.bots.map((bot) => [bot.id as string, bot.name]));
    const liveIdentities = new Set<string>();
    const tasksByBot = new Map<string, (typeof snapshot.tasks)[number][]>();
    for (const task of snapshot.tasks) {
      const list = tasksByBot.get(task.botId as string);
      if (list) list.push(task);
      else tasksByBot.set(task.botId as string, [task]);
    }
    for (const [botId, tasks] of tasksByBot) {
      if (archivedBotIds.has(botId)) continue;
      const botName = botNameById.get(botId);
      if (botName === undefined) continue;
      // Resolution is per-bot truth: an answered question or decided plan never lingers.
      for (const task of pendingBotRequests(tasks)) {
        const kind = requestKind(task);
        const identity = identityOf(environmentId, task, kind);
        liveIdentities.add(identity);
        if (announced.has(identity)) continue;
        const dismiss = announce({
          environmentId,
          botId,
          taskId: task.id,
          botName,
          kind,
        });
        announced.set(identity, dismiss);
      }
    }
    for (const [identity, dismiss] of announced) {
      if (!identity.startsWith(`[${JSON.stringify(environmentId)},`)) continue;
      if (liveIdentities.has(identity)) continue;
      dismiss();
      announced.delete(identity);
    }
  };

  const sync = () => {
    const connected = registry.get(environmentSummaries.connectedEnvironmentIdsAtom);
    for (const environmentId of connected) {
      if (unsubscribes.has(environmentId)) continue;
      unsubscribes.set(
        environmentId,
        registry.subscribe(serverEnvironment.botsLive({ environmentId, input: {} }), () =>
          reconcile(environmentId),
        ),
      );
      reconcile(environmentId);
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
