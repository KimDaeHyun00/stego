import type { Bot, BotId, EnvironmentId } from "@stego-dev/contracts";
import { useGT } from "gt-react";
import { PlusIcon } from "lucide-react";

import type { BotActivity } from "~/state/bots";
import { ScrollArea } from "../ui/scroll-area";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { BotAvatar } from "./BotAvatar";
import { useBotMenu } from "./useBotMenu";

const buttonClassName =
  "group/bot flex size-13 shrink-0 cursor-pointer items-center justify-center rounded-full outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

/** Who the composer below talks to. The others stand back until they are picked. */
export function BotTeamPicker({
  environmentId,
  bots,
  activityByBotId,
  pickedBotId,
  onPick,
  onCreate,
}: {
  readonly environmentId: EnvironmentId;
  readonly bots: ReadonlyArray<Bot>;
  readonly activityByBotId: ReadonlyMap<BotId, BotActivity>;
  readonly pickedBotId: BotId | null;
  readonly onPick: (botId: BotId) => void;
  readonly onCreate: (() => void) | undefined;
}) {
  const gt = useGT();
  const openMenu = useBotMenu(environmentId);
  return (
    <ScrollArea
      hideScrollbars
      scrollFade
      chainVerticalScroll
      focusRing={false}
      radius="none"
      className="h-auto"
    >
      <div
        role="group"
        aria-label={gt`Choose the bot to assign`}
        className="mx-auto flex w-max items-center"
      >
        {bots.map((bot) => (
          <SharedTooltipTrigger
            key={bot.id}
            render={
              <button
                type="button"
                aria-pressed={bot.id === pickedBotId}
                aria-label={bot.name}
                onContextMenu={(event) => openMenu(bot, event)}
                onClick={(event) => {
                  onPick(bot.id);
                  event.currentTarget.scrollIntoView({ block: "nearest", inline: "center" });
                }}
                className={buttonClassName}
              />
            }
            label={bot.name}
          >
            <span className="flex origin-[50%_90%] scale-65 transition-[scale] duration-350 ease-spring-pop group-hover/bot:scale-75 group-aria-pressed/bot:scale-100 motion-reduce:transition-none">
              <BotAvatar
                hue={bot.avatarHue}
                activity={activityByBotId.get(bot.id)}
                className="size-12"
                large
              />
            </span>
          </SharedTooltipTrigger>
        ))}
        {onCreate === undefined ? null : (
          <SharedTooltipTrigger
            render={
              <button
                type="button"
                aria-label={gt`Create a bot`}
                onClick={onCreate}
                className={buttonClassName}
              />
            }
            label={gt`Create a bot`}
          >
            <span className="glass-control flex size-8 items-center justify-center rounded-full border text-icon-muted transition-colors duration-150 group-hover/bot:text-foreground motion-reduce:transition-none">
              <PlusIcon aria-hidden className="size-4" />
            </span>
          </SharedTooltipTrigger>
        )}
      </div>
    </ScrollArea>
  );
}
