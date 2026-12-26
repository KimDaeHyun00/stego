import { useAtomValue } from "@effect/atom-react";
import type { Bot, EnvironmentId } from "@stego-dev/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import type { MouseEvent } from "react";

import { openContextMenu } from "~/contextMenuActions";
import { botPanelRef, useRightPanelStore } from "~/rightPanelStore";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { useSidebarMobile } from "../ui/sidebar";
import { toastManager } from "../ui/toast";
import type { BotsSearch } from "./BotsPage";
import { useDeleteBot } from "./useDeleteBot";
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
  const canCreateBot = useAtomValue(serverEnvironment.createBot.permissionAtom(environmentId));
  const { placeActions } = useMoveBot(environmentId);
  const { canDelete, deleteBot } = useDeleteBot(environmentId);

  const open = (bot: Bot, what: Pick<BotsSearch, "settings" | "action">) => {
    if (isMobile) setOpenMobile(false);
    // Files left open beside the conversation would cover the settings in a narrow window.
    if (environmentId !== null) {
      useRightPanelStore.getState().close(botPanelRef(environmentId, bot.id));
    }
    void navigate({
      to: "/bots",
      search: {
        ...(environmentId !== null ? { environment: environmentId } : {}),
        bot: bot.id,
        ...what,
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
      { label: gt`Bot settings`, icon: "settings", run: () => open(bot, { settings: true }) },
      ...(archived
        ? []
        : [
            {
              label: gt`Rename bot`,
              icon: "pencil",
              disabled: !canUpdateBot,
              run: () => open(bot, { settings: true, action: "rename" }),
            },
          ]),
      ...(bot.role === "chief"
        ? []
        : [
            {
              label: gt`Copy to another project`,
              icon: "copy",
              disabled: !canCreateBot,
              run: () => open(bot, { action: "copy" }),
            },
          ]),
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
      ...(canDelete
        ? [
            {
              label: gt`Delete bot`,
              icon: "trash",
              destructive: true,
              run: () => void deleteBot(bot),
            },
          ]
        : []),
    ]);
  };
}
