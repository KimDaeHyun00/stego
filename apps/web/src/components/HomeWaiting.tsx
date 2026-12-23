import { useGT } from "gt-react";

import { isElectron } from "../env";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { HomeBackdrop } from "./HomeBackdrop";
import { LoadingNote } from "./LoadingNote";
import { SidebarInset } from "./ui/sidebar";
import { WorkspacePageHeader } from "./WorkspacePageHeader";

/** The home while it is not known yet what belongs on it. It says so once that takes a moment. */
export function HomeWaiting() {
  const gt = useGT();
  const contentArea = workspaceAreaProps("home", 1, gt({ context: "the home screen" })`Home`);
  return (
    <SidebarInset
      {...contentArea}
      role="main"
      aria-busy="true"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div
        data-no-projects-pane
        className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-background"
      >
        <HomeBackdrop busy />
        {isElectron ? <WorkspacePageHeader electron /> : null}
        <div className="relative flex flex-1 items-center justify-center p-6">
          <LoadingNote />
        </div>
      </div>
    </SidebarInset>
  );
}
