import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { FolderPlusIcon, LayersIcon, MessageSquareDashedIcon } from "lucide-react";

import { openCommandPalette } from "../commandPaletteBus";
import { isElectron } from "../env";
import { useScratchProject } from "../hooks/useScratchProject";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { usePrimaryEnvironmentId } from "../state/environments";
import { StegoHorizon } from "./StegoHorizon";
import { StegoPixelArtwork } from "./StegoMark";
import { AgentInboxDecisionCue } from "./sidebar/AgentInbox";
import { useAgentInboxGroups } from "./sidebar/AgentInboxData";
import { Button, InlineButton } from "./ui/button";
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
  const inboxGroups = useAgentInboxGroups();

  return (
    <SidebarInset
      {...contentArea}
      data-no-projects-hero
      role="main"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div
        data-no-projects-pane
        className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-background"
      >
        <StegoHorizon variant="hero" />
        {/* The desktop window only moves where CSS opts in, so keep a titlebar strip. */}
        {isElectron ? <WorkspacePageHeader electron /> : null}
        <Empty className="relative z-10 flex-1">
          <div className="w-full max-w-md px-6 py-10">
            <EmptyHeader className="w-full max-w-sm">
              <StegoPixelArtwork compact className="mx-auto mb-6" />
              <EmptyTitle>
                <T>What should we work on?</T>
              </EmptyTitle>
              <EmptyDescription className="break-keep">
                {scratchTargetEnvironmentId === null ? (
                  <T>Add a project to start your first thread.</T>
                ) : (
                  <T>Drop a project, start a scratch thread, or configure your account pools.</T>
                )}
              </EmptyDescription>
            </EmptyHeader>
            <AgentInboxDecisionCue className="mt-5" groups={inboxGroups} />
            <div className="mt-8 flex w-full flex-col items-center gap-3 border-t border-border/70 pt-6 text-sm">
              <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:justify-center">
                <Button
                  className="w-full sm:w-auto"
                  onClick={() => openCommandPalette({ open: "add-project" })}
                >
                  <FolderPlusIcon />
                  <T>Add project</T>
                </Button>
                {scratchTargetEnvironmentId !== null ? (
                  <Button
                    className="w-full sm:w-auto"
                    variant="outline"
                    onClick={() => void startScratchThread(scratchTargetEnvironmentId)}
                  >
                    <MessageSquareDashedIcon />
                    <T>Start without a project</T>
                  </Button>
                ) : null}
              </div>
              <InlineButton
                tone="muted"
                touchTarget="padded"
                onClick={() => void navigate({ to: "/settings/providers" })}
              >
                <LayersIcon className="size-3.5" aria-hidden />
                <T>Account pools</T>
              </InlineButton>
            </div>
          </div>
        </Empty>
      </div>
    </SidebarInset>
  );
}
