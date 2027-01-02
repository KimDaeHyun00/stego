import { useAtomValue } from "@effect/atom-react";
import type { BotTask, EnvironmentId } from "@stego-dev/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import type { MouseEvent } from "react";

import { openContextMenu } from "~/contextMenuActions";
import { useCopyMessageMenu } from "~/hooks/useCopyMessageMenu";
import { botPanelRef, useRightPanelStore } from "~/rightPanelStore";
import { serverEnvironment } from "~/state/server";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { useSidebarMobile } from "../ui/sidebar";
import { firstWorkPanel, isLiveTask, isSetAside, settledReplyText } from "./BotConversation.logic";
import { reportBotActionFailure } from "./BotDetailHeader";

/** Opening a bot's task, and what a right click on one offers, wherever it is listed. */
export function useBotTaskMenu(environmentId: EnvironmentId) {
  const gt = useGT();
  const navigate = useNavigate();
  const copyMenu = useCopyMessageMenu();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  // Missing where this connection may only read.
  const canStop = useAtomValue(serverEnvironment.enqueueBotTask.permissionAtom(environmentId));
  const cancelTask = useAtomCommand(serverEnvironment.cancelBotTask, {
    label: "bot task list cancel",
    reportFailure: false,
  });
  const interruptTurn = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });

  const openTask = (task: BotTask) => {
    if (isMobile) setOpenMobile(false);
    // Files left open beside the conversation would cover the work.
    useRightPanelStore.getState().close(botPanelRef(environmentId, task.botId));
    void navigate({
      to: "/bots",
      search: {
        environment: environmentId,
        bot: task.botId,
        task: task.id,
        panel: firstWorkPanel(task),
      },
    });
  };
  const stopTask = async (task: BotTask) => {
    if (task.status === "queued") {
      const result = await cancelTask({ environmentId, input: { id: task.id } });
      reportBotActionFailure(result, gt`Could not cancel the task.`);
    } else if (task.threadId !== null) {
      const result = await interruptTurn({ environmentId, input: { threadId: task.threadId } });
      reportBotActionFailure(result, gt`Could not stop the work.`);
    }
  };

  const openMenu = (task: BotTask, event: MouseEvent) =>
    openContextMenu(event, [
      {
        label: gt({ context: "opens the work a bot did" })`View work`,
        run: () => openTask(task),
      },
      ...copyMenu(isLiveTask(task) ? "" : settledReplyText(task)),
      ...(canStop && (task.status === "queued" || (isLiveTask(task) && task.threadId !== null))
        ? [
            {
              label:
                task.status === "queued" && !isSetAside(task)
                  ? gt`Take it out of the line`
                  : gt`Stop this work`,
              separatorBefore: true,
              run: () => void stopTask(task),
            },
          ]
        : []),
    ]);

  return { openTask, openMenu };
}
