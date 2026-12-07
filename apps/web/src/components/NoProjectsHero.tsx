import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { FolderPlusIcon, LayersIcon, MessageSquareDashedIcon } from "lucide-react";

import { openCommandPalette } from "../commandPaletteBus";
import { isElectron } from "../env";
import { useScratchProject } from "../hooks/useScratchProject";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { usePrimaryEnvironmentId } from "../state/environments";
import { StegoPixelArtwork } from "./StegoMark";
import { Button } from "./ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "./ui/empty";
import { SidebarInset } from "./ui/sidebar";
import { WorkspacePageHeader } from "./WorkspacePageHeader";

export function NoProjectsHero() {
  const gt = useGT();
  const navigate = useNavigate();
  const contentArea = workspaceAreaProps("home", 1, gt`Home`);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { scratchEnvironmentId, startScratchThread } = useScratchProject();
  const scratchTargetEnvironmentId = scratchEnvironmentId(primaryEnvironmentId);

  return (
    <SidebarInset
      {...contentArea}
      role="main"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-background">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 stego-hero-backdrop"
        />
        {/* The desktop window only moves where CSS opts in, so keep a titlebar strip. */}
        {isElectron ? <WorkspacePageHeader electron /> : null}
        <Empty size="hero" className="relative flex-1">
          <div className="w-full max-w-xl px-8 py-12">
            <EmptyHeader className="max-w-none">
              <StegoPixelArtwork className="mx-auto mb-6" />
              <EmptyTitle>
                <T>What should we work on?</T>
              </EmptyTitle>
              <EmptyDescription>
                {scratchTargetEnvironmentId === null ? (
                  <T>Add a project to start your first thread.</T>
                ) : (
                  <T>Drop a project, start a scratch thread, or configure your account pools.</T>
                )}
              </EmptyDescription>
            </EmptyHeader>
            <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
              <Button size="sm" onClick={() => openCommandPalette({ open: "add-project" })}>
                <FolderPlusIcon />
                <T>Add project</T>
              </Button>
              {scratchTargetEnvironmentId !== null ? (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void startScratchThread(scratchTargetEnvironmentId)}
                >
                  <MessageSquareDashedIcon />
                  <T>Start without a project</T>
                </Button>
              ) : null}
              <Button
                size="sm"
                variant="outline"
                onClick={() => void navigate({ to: "/settings/providers" })}
              >
                <LayersIcon />
                <T>Account pools</T>
              </Button>
            </div>
          </div>
        </Empty>
      </div>
    </SidebarInset>
  );
}
