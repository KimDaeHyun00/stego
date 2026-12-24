import { useAtomValue } from "@effect/atom-react";
import type { Bot, EnvironmentId } from "@stego-dev/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import type { MouseEvent } from "react";

import { openContextMenu } from "~/contextMenuActions";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { useSidebarMobile } from "../ui/sidebar";
import { toastManager } from "../ui/toast";
import { useMoveBot } from "./useMoveBot";

/** What a right click on a bot offers, wherever it is listed or drawn. */
export function useBotMenu(environmentId: EnvironmentId | null) {
  const gt = useGT();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const updateBot = useAtomCommand(serverEnvironment.updateBot, {
    label: "bot menu update",
    reportFailure: false,
  });
  const canUpdateBot = useAtomValue(serverEnvironment.updateBot.permissionAtom(environmentId));
  const { placeActions } = useMoveBot(environmentId);

  const openSettings = (bot: Bot) => {
    if (isMobile) setOpenMobile(false);
    void navigate({
      to: "/bots",
      search: {
        ...(environmentId !== null ? { environment: environmentId } : {}),
        bot: bot.id,
        settings: true,
      },
    });
  };

  const setArchived = async (bot: Bot, archived: boolean) => {
    if (environmentId === null) return;
    const result = await updateBot({ environmentId, input: { id: bot.id, archived } });
    if (result._tag !== "Success") {
      toastManager.add({
        type: "error",
        title: archived ? gt`Could not archive the bot.` : gt`Could not unarchive the bot.`,
      });
    }
  };

  return (bot: Bot, event: MouseEvent) => {
    const archived = bot.archivedAt !== null;
    openContextMenu(event, [
      { label: gt`Bot settings`, icon: "settings", run: () => openSettings(bot) },
      ...(archived ? [] : placeActions(bot)).map((action, index) =>
        index === 0 ? { ...action, separatorBefore: true } : action,
      ),
      {
        label: archived ? gt`Unarchive bot` : gt`Archive bot`,
        icon: "archive",
        disabled: !canUpdateBot,
        separatorBefore: true,
        run: () => void setArchived(bot, !archived),
      },
    ]);
  };
}
