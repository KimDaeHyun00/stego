import { msg } from "gt-react";
import type { AnyRouter } from "@tanstack/react-router";
import type { EnvironmentId } from "@stego-dev/contracts";
import type { AtomRegistry } from "effect/reactivity";
import { ShieldQuestionIcon, MessageCircleQuestionIcon } from "lucide-react";

import { m } from "../../i18n/messages";
import { getClientSettings, subscribeClientSettings } from "../../hooks/useSettings";
import { primaryEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { environmentSummaries } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { hasDesktopNotifications } from "../../threadNotifications";
import { toastManager } from "../ui/toast";

/**
 * Tells the owner once when a task starts waiting on them — threads never see bot-level
 * approvals, so the thread coordinator cannot cover this. The routing copies its rules:
 * toast while the app is in use elsewhere, desktop notification when unfocused.
 */
export function startBotNotifications(registry: AtomRegistry.AtomRegistry, router: AnyRouter) {
  // Task ids already announced: each approval or question is told exactly once.
  const notified = new Set<string>();
  let unsubscribeLive: (() => void) | null = null;
  let watchedEnvironmentId: EnvironmentId | null = null;

  const botsEnvironmentId = (): EnvironmentId | null => {
    const primary = registry.get(primaryEnvironmentIdAtom);
    const connected = registry.get(environmentSummaries.connectedEnvironmentIdsAtom);
    if (primary !== null && connected.includes(primary)) return primary;
    return connected[0] ?? null;
  };

  const viewingBot = (botId: string): boolean => {
    const location = router.state.location;
    if (!location.pathname.endsWith("/bots") && location.pathname !== "/bots") return false;
    const search = location.search as { readonly bot?: string };
    return search.bot === botId;
  };

  const announce = (input: {
    readonly environmentId: EnvironmentId;
    readonly botId: string;
    readonly botName: string;
    readonly kind: "approval" | "answer";
  }) => {
    const title = input.kind === "approval" ? m(msg("Approval needed")) : m(msg("Answer needed"));
    const openBot = () => {
      window.focus();
      void window.desktopBridge?.revealWindow().catch(() => undefined);
      void router.navigate({ to: "/bots", search: { bot: input.botId } });
    };
    const { notificationMode, inAppNotificationsEnabled } = getClientSettings();
    const focused = document.visibilityState === "visible" && document.hasFocus();
    if (inAppNotificationsEnabled && focused && !viewingBot(input.botId)) {
      toastManager.add({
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
      return;
    }
    if (
      !hasDesktopNotifications(notificationMode) ||
      focused ||
      typeof Notification === "undefined" ||
      Notification.permission !== "granted"
    )
      return;
    try {
      const notification = new Notification(title, { body: input.botName, silent: true });
      notification.addEventListener("click", () => {
        notification.close();
        openBot();
      });
    } catch {
      // Some browsers expose Notification but reject desktop presentation.
    }
  };

  const watchFrame = (environmentId: EnvironmentId) => {
    const result = registry.get(serverEnvironment.botsLive({ environmentId, input: {} }));
    const snapshot = result._tag === "Success" ? result.value : null;
    if (snapshot === null) return;
    const botNameById = new Map(snapshot.bots.map((bot) => [bot.id as string, bot.name]));
    for (const task of snapshot.tasks) {
      if (notified.has(task.id)) continue;
      const botName = botNameById.get(task.botId as string);
      if (botName === undefined) continue;
      if (task.status === "awaiting_approval") {
        notified.add(task.id);
        announce({ environmentId, botId: task.botId, botName, kind: "approval" });
      } else if (task.status === "done" && task.outcome === "needs_input") {
        notified.add(task.id);
        announce({ environmentId, botId: task.botId, botName, kind: "answer" });
      }
    }
  };

  const sync = () => {
    const next = botsEnvironmentId();
    if (next === watchedEnvironmentId) return;
    unsubscribeLive?.();
    unsubscribeLive = null;
    watchedEnvironmentId = next;
    if (next === null) return;
    unsubscribeLive = registry.subscribe(
      serverEnvironment.botsLive({ environmentId: next, input: {} }),
      () => watchFrame(next),
    );
    watchFrame(next);
  };

  const unsubs = [
    registry.subscribe(environmentSummaries.connectedEnvironmentIdsAtom, sync),
    registry.subscribe(primaryEnvironmentIdAtom, sync),
    subscribeClientSettings(sync),
  ];
  sync();

  return () => {
    for (const unsub of unsubs) unsub();
    unsubscribeLive?.();
  };
}
