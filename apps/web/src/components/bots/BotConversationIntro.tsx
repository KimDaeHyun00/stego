import type { Bot } from "@stego-dev/contracts";
import { useGT, useMessages } from "gt-react";

import { BotAvatar } from "./BotAvatar";
import { botLine } from "./botRecipes";

/** The top of the history: whose conversation this is, once there is nothing older to scroll to. */
export function BotConversationIntro({ bot }: { readonly bot: Bot }) {
  const gt = useGT();
  const resolve = useMessages();
  return (
    <div className="flex flex-col items-center gap-1.5 pt-6 pb-2 text-center">
      <BotAvatar hue={bot.avatarHue} still className="size-12" />
      <p className="text-sm font-medium text-foreground">{bot.name}</p>
      <p className="max-w-md text-xs leading-5 text-pretty text-muted-foreground">
        {botLine(bot, resolve) ??
          gt`This is where your conversation with ${{ bot: bot.name }} starts.`}
      </p>
    </div>
  );
}
