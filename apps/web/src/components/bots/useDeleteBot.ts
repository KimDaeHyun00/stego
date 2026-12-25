import { useAtomValue } from "@effect/atom-react";
import { BotError, type Bot, type EnvironmentId } from "@stego-dev/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@stego-dev/client-runtime/state/runtime";
import { useRouter } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";

import { requestConfirmDialog } from "~/confirmDialog";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { toastManager } from "../ui/toast";
import type { BotsSearch } from "./BotsPage";
import { useBotProjectName } from "./useBotProjectName";

const isBotError = Schema.is(BotError);

/** Deletes a bot for good, once its owner has read what goes with it. */
export function useDeleteBot(environmentId: EnvironmentId | null) {
  const gt = useGT();
  const router = useRouter();
  const projectName = useBotProjectName(environmentId);
  const remove = useAtomCommand(serverEnvironment.deleteBot, {
    label: "bot delete",
    reportFailure: false,
  });
  const permitted = useAtomValue(serverEnvironment.deleteBot.permissionAtom(environmentId));
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const canDelete = permitted && config?.environment.capabilities.botDelete === true;

  const deleteBot = async (bot: Bot) => {
    if (environmentId === null) return;
    const { name } = bot;
    const live = appAtomRegistry.get(serverEnvironment.botsLive({ environmentId, input: {} }));
    const { bots, tasks } = live._tag === "Success" ? live.value : { bots: [], tasks: [] };
    const unfinished = tasks.some((task) => task.botId === bot.id && task.completedAt === null);
    // The roster is in the order the server goes by when it gives the seat of a captain away.
    const next =
      bot.role === "master" && bot.archivedAt === null
        ? bots.find(
            (one) =>
              one.role === "teammate" && one.archivedAt === null && one.projectId === bot.projectId,
          )
        : undefined;
    const confirmed = await requestConfirmDialog(
      [
        gt`Delete ${{ name }}?`,
        gt`Its conversations, memory, instructions and routines are gone for good. Files in the project stay.`,
        ...(unfinished ? [gt`It still has unfinished work, which stops.`] : []),
        ...(next === undefined ? [] : [gt`${{ name: next.name }} takes over as captain.`]),
      ].join("\n"),
      {
        variant: "destructive",
        confirmLabel: gt({ context: "verb, remove for good" })`Delete`,
      },
    );
    if (confirmed !== true) return;

    /** Undefined on the home of the bots, null on any other page. */
    const shownBot = () => {
      const { pathname, search } = router.state.location;
      return pathname === "/bots" ? (search as BotsSearch).bot : null;
    };
    const show = (search: BotsSearch) =>
      void router.navigate({ to: "/bots", search, replace: true });
    const { search } = router.state.location;
    const leaves = shownBot() === bot.id;
    // The roster can lose the bot before the answer is here, and then its page finds nothing.
    if (leaves) show({ environment: environmentId });
    const result = await remove({ environmentId, input: { id: bot.id } });
    if (result._tag !== "Success") {
      if (leaves && shownBot() === undefined) show(search);
      if (isAtomCommandInterrupted(result)) return;
      const failure = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not delete the bot.`,
        description: !isBotError(failure)
          ? undefined
          : failure.reason === "busy"
            ? gt`Stop its work first.`
            : failure.reason === "away"
              ? gt`Stop its work first. Part of it runs in a linked environment. If that one stays offline, forget its link.`
              : undefined,
      });
      return;
    }
    const { alsoMoved } = result.value;
    toastManager.add({
      type: "success",
      title: gt`${{ name }} was deleted.`,
      description:
        alsoMoved &&
        gt`${{ name: alsoMoved.name }} is now the captain of ${{ project: projectName(alsoMoved.projectId) }}.`,
    });
  };

  return { canDelete, deleteBot };
}
