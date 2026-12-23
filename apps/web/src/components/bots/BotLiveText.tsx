import { cn } from "~/lib/utils";
import { ActivityShimmerOverlay } from "../chat/TimelineRowParts";

/**
 * Words for what a bot does right now: light keeps crossing them while they are on screen. An
 * ancestor has to carry `observeVisibleAnimation`.
 */
export function BotLiveText({
  children,
  className,
}: {
  readonly children: string;
  readonly className?: string;
}) {
  return (
    <span className="relative inline-block max-w-full overflow-hidden align-bottom">
      <span className={cn("block text-secondary-label", className)}>{children}</span>
      <ActivityShimmerOverlay className={cn(className)}>{children}</ActivityShimmerOverlay>
    </span>
  );
}
