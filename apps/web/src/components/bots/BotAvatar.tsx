import type { Bot } from "@stego-dev/contracts";

import { cn } from "~/lib/utils";

/**
 * The server picks the hue at creation and no bot ever uploads an image, so the avatar is
 * deterministic: the hue's circle behind the name's first letter.
 */
export function BotAvatar({
  bot,
  className,
  textClassName,
}: {
  readonly bot: Pick<Bot, "avatarHue" | "name">;
  readonly className?: string;
  readonly textClassName?: string;
}) {
  const initial = [...bot.name.trim()][0]?.toUpperCase() ?? "?";
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-6 shrink-0 items-center justify-center rounded-full text-white",
        className,
      )}
      style={{ backgroundColor: `hsl(${bot.avatarHue} 65% 55%)` }}
    >
      <span className={cn("text-2xs leading-none font-semibold", textClassName)}>{initial}</span>
    </span>
  );
}
