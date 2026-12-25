import { useAtomValue } from "@effect/atom-react";
import { BotError, type Bot, type EnvironmentId } from "@stego-dev/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@stego-dev/client-runtime/state/runtime";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";

import type { ContextMenuAction } from "~/contextMenuActions";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useProjects } from "~/state/entities";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { toastManager } from "../ui/toast";
import { captainOf, type BotMove } from "./botPlaces";
import { useBotProjectName } from "./useBotProjectName";

const isBotError = Schema.is(BotError);

/** Only the last move can be taken back: an older one would put bots where others are by now. */
let lastNotice: string | undefined;
const closeLastNotice = () => {
  if (lastNotice !== undefined) toastManager.close(lastNotice);
  lastNotice = undefined;
};

/** Gives bots another place among the others, says where everyone is then, and takes it back. */
export function useMoveBot(environmentId: EnvironmentId | null) {
  const gt = useGT();
  const projects = useProjects();
  const projectName = useBotProjectName(environmentId);
  const updateBot = useAtomCommand(serverEnvironment.updateBot, {
    label: "bot move",
    reportFailure: false,
  });
  const permitted = useAtomValue(serverEnvironment.updateBot.permissionAtom(environmentId));
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const canMove = permitted && config?.environment.capabilities.botPlaces === true;

  const readBots = (): ReadonlyArray<Bot> => {
    if (environmentId === null) return [];
    const live = appAtomRegistry.get(serverEnvironment.botsLive({ environmentId, input: {} }));
    return live._tag === "Success" ? live.value.bots.filter((bot) => bot.archivedAt === null) : [];
  };

  const placeOf = (bot: Bot) => {
    const { name } = bot;
    const project = projectName(bot.projectId);
    if (bot.role === "chief") return gt`${{ name }} is now the master.`;
    return bot.role === "master"
      ? gt`${{ name }} is now the captain of ${{ project }}.`
      : gt`${{ name }} now works in ${{ project }}.`;
  };

  /** One after the other, because the later ones count on the earlier ones. */
  const run = async (moves: ReadonlyArray<BotMove>) => {
    const moved: Bot[][] = [];
    for (const input of environmentId === null ? [] : moves) {
      const result = await updateBot({ environmentId: environmentId!, input });
      if (result._tag !== "Success") {
        if (isAtomCommandInterrupted(result)) break;
        const failure = squashAtomCommandFailure(result);
        const busy =
          isBotError(failure) && failure.reason === "busy"
            ? readBots().find((bot) => bot.id === failure.botId)
            : undefined;
        toastManager.add({
          type: "error",
          title: gt`Could not move the bot.`,
          description:
            busy && gt`${{ name: busy.name }} still has work to finish. Move it when that is done.`,
        });
        break;
      }
      const { alsoMoved, bot } = result.value;
      moved.push(alsoMoved === undefined ? [bot] : [alsoMoved, bot]);
    }
    return moved;
  };

  const move = async (bot: Bot, moves: ReadonlyArray<BotMove>) => {
    closeLastNotice();
    const before = new Map(readBots().map((one) => [one.id, one]));
    const steps = await run(moves);
    if (steps.length === 0) return;
    const now = new Map(steps.flat().map((one) => [one.id, one]));
    const mover = now.get(bot.id) ?? bot;
    const placeBefore = ({ id }: Bot): ReadonlyArray<BotMove> => {
      const was = before.get(id);
      return was === undefined ? [] : [{ id, role: was.role, projectId: was.projectId }];
    };
    const undo = async () => {
      closeLastNotice();
      // Backwards, and first whoever made room or took over: that frees the place it goes back to.
      const back = steps.toReversed().flatMap((step) => step.flatMap(placeBefore));
      const undone = await run(back);
      // A seat that nobody had before goes to somebody once it is left again.
      const seated = undone.flat().filter(({ id }) => !back.some((one) => one.id === id));
      await run(seated.flatMap(placeBefore));
    };
    lastNotice = toastManager.add({
      type: "success",
      timeout: 10_000,
      title: placeOf(mover),
      description: [...now.values()]
        .filter((one) => one.id !== mover.id)
        .map(placeOf)
        .join(" "),
      actionProps: {
        children: gt`Undo`,
        onClick: () => void undo(),
      },
    });
  };

  /** The projects a bot can go to, and what it becomes in each. `bots` are the ones that work. */
  const placesOf = (bot: Bot, bots: ReadonlyArray<Bot>) =>
    projects
      .filter(
        (project) =>
          project.environmentId === environmentId &&
          project.archivedAt == null &&
          (bot.role === "chief" || project.id !== bot.projectId),
      )
      .map(({ id: projectId }) => {
        const captain = captainOf(bots, projectId);
        const role = captain === undefined ? "master" : "teammate";
        return {
          name: projectName(projectId),
          detail: captain === undefined ? gt`as captain` : gt`under ${{ captain: captain.name }}`,
          target: { id: bot.id, role, projectId } satisfies BotMove,
        };
      })
      .toSorted((a, b) => a.name.localeCompare(b.name));

  /** What a menu offers to do with the place of a bot. */
  const placeActions = (bot: Bot): ReadonlyArray<ContextMenuAction> => {
    if (!canMove) return [];
    const chief = bot.role === "chief";
    const places = placesOf(bot, readBots());
    return [
      ...(chief
        ? []
        : [
            {
              label: gt`Make it the master`,
              run: () => void move(bot, [{ id: bot.id, role: "chief" }]),
            },
          ]),
      ...(bot.role === "teammate"
        ? [
            {
              label: gt`Make it the captain`,
              run: () => void move(bot, [{ id: bot.id, role: "master" }]),
            },
          ]
        : []),
      ...(places.length === 0
        ? []
        : [
            {
              label: chief ? gt`Step down as master` : gt`Move to another project`,
              children: places.map(({ name, detail, target }) => ({
                label: name,
                detail,
                run: () => void move(bot, [target]),
              })),
            },
          ]),
    ];
  };

  return { canMove, move, placesOf, placeActions };
}
