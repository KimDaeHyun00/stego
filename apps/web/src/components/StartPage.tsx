import type { ComponentProps } from "react";

import { isElectron } from "../env";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { cn } from "../lib/utils";
import { ScrollArea } from "./ui/scroll-area";
import { WorkspacePageHeader } from "./WorkspacePageHeader";

/**
 * A start page that goes on below: one scroller over the whole pane, so what stands behind the page
 * reaches up behind the window's or the phone's bar while the page starts below it. The pane is a
 * container, which lets the picture measure it.
 */
export function StartPage({
  standalone = false,
  className,
  children,
  ...props
}: ComponentProps<"div"> & {
  /** It has no sidebar, so a phone has no bar over it. */
  readonly standalone?: boolean;
}) {
  const isPhone = useMediaQuery("max-md");
  const hasBar = isElectron || (isPhone && !standalone);
  return (
    <div className={cn("relative flex min-h-0 min-w-0 flex-1 flex-col", className)} {...props}>
      <ScrollArea
        scrollFade
        scrollFadeBar={hasBar ? "var(--workspace-topbar-height)" : undefined}
        focusRing={false}
        radius="none"
        className="@container h-auto flex-1"
      >
        <div className={cn("flex min-h-full flex-col", hasBar && "pt-(--workspace-topbar-height)")}>
          {children}
        </div>
      </ScrollArea>
      {/* The desktop window only moves where CSS opts in, so keep a titlebar strip. */}
      {isElectron ? <WorkspacePageHeader electron className="absolute inset-x-0 top-0" /> : null}
    </div>
  );
}
