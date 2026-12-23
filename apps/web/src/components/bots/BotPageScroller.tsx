import type { ComponentProps } from "react";

/**
 * A page of bot mode that scrolls as a whole. It stops below the phone's toolbar, and only what
 * scrolls fades at the top: the pane around it keeps its edge.
 */
export function BotPageScroller({ children, ...props }: Omit<ComponentProps<"div">, "className">) {
  return (
    <div className="flex min-h-0 flex-1 flex-col max-md:pt-(--workspace-topbar-height)" {...props}>
      <div className="topbar-scroll-fade scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
        {children}
      </div>
    </div>
  );
}
