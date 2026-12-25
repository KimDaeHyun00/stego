import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@stego-dev/client-runtime/environment";
import type { EnvironmentProject } from "@stego-dev/client-runtime/state/shell";
import { AuthPreviewOperateScope, type ScopedThreadRef } from "@stego-dev/contracts";
import { resolveProjectScripts } from "@stego-dev/shared/projectScripts";
import { use, useEffect, useRef } from "react";

import { usePreviewAvailable } from "~/browser/previewRuntime";
import { previewRuntimeTabId } from "~/browser/previewRuntimeTabId";
import { isCommandPaletteOpen } from "~/commandPaletteBus";
import { isElectron } from "~/env";
import { useRightPanelSurfaceClose } from "~/hooks/useRightPanelSurfaceClose";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { useStableCallback } from "~/hooks/useStableCallback";
import { shortcutLabelForCommand } from "~/keybindings";
import { isPreviewFocused } from "~/lib/previewFocus";
import { isTerminalFocused } from "~/lib/terminalFocus";
import { usePanelAnimationSettings, usePanelPresence } from "~/panelAnimations";
import { useThreadPreviewState } from "~/previewStateStore";
import {
  selectActiveRightPanelSurface,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "~/rightPanelStore";
import { registerCommands, registerMenuAction } from "~/shortcuts/dispatcher";
import { primaryServerKeybindingsAtom, serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { BackgroundThreadContext } from "../chat/backgroundThread";
import { TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR } from "../chat/composerFocusRedirect";
import { PanelLayoutControls, RightPanelMaximizeControl } from "../chat/PanelLayoutControls";
import { RightPanelSurfaceContent } from "../chat/RightPanelSurfaceContent";
import { OPEN_LAYER } from "../chat/useChatShortcuts";
import { useRightPanelActions } from "../chat/useRightPanelActions";
import { RightPanelSheet } from "../RightPanelSheet";
import { RightPanelTabs, type RightPanelTabsHandle } from "../RightPanelTabs";

const NO_TERMINAL_LABELS: ReadonlyMap<string, string> = new Map();
const NO_PENDING_FILES: ReadonlySet<string> = new Set();
const doNothing = () => undefined;

function getShortcutContext() {
  return {
    terminalFocus: isTerminalFocused(),
    terminalOpen: false,
    previewFocus: isPreviewFocused(),
    previewOpen: false,
    modelPickerOpen: false,
    isWeb: !isElectron,
    isDesktop: isElectron,
  };
}

/** Runs once for a press, however long the key is held. */
const onPress = (run: () => void) => (event: KeyboardEvent) => {
  event.preventDefault();
  event.stopPropagation();
  if (!event.repeat) run();
};

/**
 * The files, pictures, PDFs and web pages a bot's messages lead to, beside its conversation or
 * over it. Always mounted, so its shortcuts can open it.
 */
export function BotRightPanel({
  panelRef,
  fileThreadRef,
  project,
  sheet,
  maximized,
  workspaceMutationId,
}: {
  /** Owns the tabs; no thread has this id. */
  readonly panelRef: ScopedThreadRef;
  /** The bot's thread that files are read through; the panel's own id while it has none. */
  readonly fileThreadRef: ScopedThreadRef;
  readonly project: EnvironmentProject | null;
  readonly sheet: boolean;
  readonly maximized: boolean;
  readonly workspaceMutationId: string | null;
}) {
  const { environmentId } = panelRef;
  const panelKey = scopedThreadKey(panelRef);
  const background = use(BackgroundThreadContext);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const settings = useEnvironmentSettings(environmentId);
  const browserAvailable = usePreviewAvailable(environmentId);
  const canOperatePreview = useEnvironmentScope(environmentId, AuthPreviewOperateScope);
  const previewState = useThreadPreviewState(panelRef);
  const { isOpen: open, surfaces } = useRightPanelStore((state) =>
    selectThreadRightPanelState(state.byThreadKey, panelRef),
  );
  const activeSurface = useRightPanelStore((state) =>
    selectActiveRightPanelSurface(state.byThreadKey, panelRef),
  );
  const { active: animated, durationMs } = usePanelAnimationSettings();
  const presenceValue = { activeSurface, surfaces };
  const presence = usePanelPresence(open, presenceValue, animated, panelKey, durationMs);
  const actions = useRightPanelActions({
    activeThreadRef: panelRef,
    activeProject: project,
    activeRightPanelSurface: activeSurface,
    activePreviewState: previewState,
    serverSettings: serverConfig?.settings ?? null,
    pullRequestPanelTarget: null,
    threadPanelPresentation: "inline",
    isServerThread: false,
    embedded: false,
    diffAvailable: false,
    browserAvailable,
    canOperatePreview,
    diffOpen: false,
    previewPanelOpen: activeSurface?.kind === "preview" && browserAvailable,
    rightPanelOpen: open,
    canMaximizeRightPanel: open,
    rightPanelMaximized: maximized,
    supportsPullRequests: false,
    pullRequestsSurfaceAvailable: false,
    gitCwd: null,
    activeProjectCwd: project?.workspaceRoot ?? null,
    onDiffPanelOpen: undefined,
  });
  const { toggleRightPanelStable, toggleRightPanelMaximizedStable } = actions;
  const {
    closeSurface,
    closeSelectedSurfaces,
    closeOtherSurfaces,
    closeSurfacesToRight,
    closeAllSurfaces,
  } = useRightPanelSurfaceClose({ threadRef: panelRef, terminalLabelsById: NO_TERMINAL_LABELS });
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- a closed panel asked to open maximized can only grow once it is open
  useEffect(() => {
    if (!open) return;
    const store = useRightPanelStore.getState();
    if (store.consumeMaximizeRequest(panelRef)) store.setMaximized(panelRef, true);
  }, [open, panelRef]);

  const tabsRef = useRef<RightPanelTabsHandle>(null);
  const hasActiveTab = activeSurface !== null;
  const closeActiveTab = useStableCallback(() => {
    if (activeSurface !== null && !tabsRef.current?.closeSelectedTabs())
      closeSurface(activeSurface);
  });
  // The open sheet is a layer itself, and must not keep its own shortcuts from closing it.
  const takesShortcuts = useStableCallback(
    () =>
      !isCommandPaletteOpen() &&
      document.querySelector(sheet && open ? OPEN_LAYER : TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR) ===
        null,
  );
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- registers the panel's shortcuts, and the same ones a focused desktop browser page forwards, while no modal page covers this one
  useEffect(() => {
    if (background) return;
    const disposers = [
      registerCommands(
        {
          "rightPanel.toggle": onPress(toggleRightPanelStable),
          "rightPanel.toggleMaximized": onPress(toggleRightPanelMaximizedStable),
          ...(hasActiveTab ? { "rightPanel.close": onPress(closeActiveTab) } : {}),
        },
        { when: takesShortcuts },
      ),
      registerMenuAction("rightPanel.toggle", toggleRightPanelStable),
      registerMenuAction("rightPanel.toggleMaximized", toggleRightPanelMaximizedStable),
      registerMenuAction("rightPanel.close", closeActiveTab),
    ];
    return () => {
      for (const dispose of disposers) dispose();
    };
  }, [
    background,
    hasActiveTab,
    closeActiveTab,
    takesShortcuts,
    toggleRightPanelStable,
    toggleRightPanelMaximizedStable,
  ]);

  if (!presence.present) return null;
  const surface = presence.value?.activeSurface ?? null;
  const readsFiles = surface?.kind === "file" || surface?.kind === "files";
  const tabs = (
    <RightPanelTabs
      ref={tabsRef}
      mode={sheet ? "sheet" : "inline"}
      open={open}
      maximized={maximized}
      widthStorageKey="t3code:bot-panel-width"
      keybindings={keybindings}
      getShortcutContext={getShortcutContext}
      layoutControls={
        <div className="mr-px flex items-center gap-1">
          <RightPanelMaximizeControl
            maximized={maximized}
            onToggle={toggleRightPanelMaximizedStable}
            shortcutLabel={shortcutLabelForCommand(keybindings, "rightPanel.toggleMaximized")}
          />
          <PanelLayoutControls
            showThreadPanelControl={false}
            showTerminalControl={false}
            terminalAvailable={false}
            terminalOpen={false}
            terminalShortcutLabel={null}
            threadPanelOpen={false}
            threadPanelPresentation="inline"
            threadPanelShortcutLabel={null}
            rightPanelAvailable
            rightPanelOpen={open}
            rightPanelShortcutLabel={shortcutLabelForCommand(keybindings, "rightPanel.toggle")}
            onToggleTerminal={doNothing}
            onToggleThreadPanel={doNothing}
            onToggleRightPanel={toggleRightPanelStable}
          />
        </div>
      }
      selectionScope={panelKey}
      surfaces={presence.value?.surfaces ?? []}
      environmentId={environmentId}
      activeSurfaceId={surface?.id ?? null}
      pendingSurfaceIds={NO_PENDING_FILES}
      previewSessions={previewState.sessions}
      desktopByTabId={previewState.desktopByTabId}
      previewRuntimeTabId={(tabId) =>
        previewRuntimeTabId(panelRef, previewState.serverEpoch, tabId)
      }
      terminalLabelsById={NO_TERMINAL_LABELS}
      onActivate={actions.activateRightPanelSurfaceStable}
      onKeepFile={actions.keepFileSurfaceStable}
      onCloseSurface={closeSurface}
      onCloseSelectedSurfaces={closeSelectedSurfaces}
      onCloseOtherSurfaces={closeOtherSurfaces}
      onCloseSurfacesToRight={closeSurfacesToRight}
      onCloseAllSurfaces={closeAllSurfaces}
      onMoveSurfaces={actions.moveRightPanelSurfacesStable}
      onCopyFilePath={actions.copyRightPanelFilePathStable}
      onAddBrowser={() => actions.createBrowserSurface()}
      onAddBrowserInProfile={actions.createBrowserSurfaceStable}
      onDuplicateBrowser={actions.duplicateBrowserSurfaceStable}
      onAddFiles={actions.addFilesSurfaceStable}
      onAddTerminal={doNothing}
      onAddDiff={doNothing}
      onAddPullRequest={doNothing}
      onAddPullRequests={doNothing}
      onAddDevice={doNothing}
      browserAvailable={canOperatePreview && browserAvailable}
      filesAvailable={project !== null}
      terminalAvailable={false}
      diffAvailable={false}
      pullRequestAvailable={false}
      pullRequestsAvailable={false}
      deviceAvailable={false}
      hideUnavailable
    >
      <RightPanelSurfaceContent
        surface={surface}
        activeSurfaceId={activeSurface?.id ?? null}
        // The server reads a project's files for a real thread only; other tabs belong to the panel.
        threadRef={readsFiles ? fileThreadRef : panelRef}
        environmentId={environmentId}
        visible={open}
        composerDraftTarget={null}
        keybindings={keybindings}
        previewScripts={project === null ? undefined : resolveProjectScripts(settings, project)}
        workspaceMutationId={workspaceMutationId}
        workspaceRevision={null}
        getShortcutContext={getShortcutContext}
        onCloseSurface={closeSurface}
        pullRequest={{
          capabilityKnown: serverConfig !== null,
          supported: serverConfig !== null,
          projectId: project?.id ?? null,
          pullRequests: [],
          linkedPullRequest: null,
          branchPullRequest: null,
          onBack: undefined,
        }}
        issuesSupported={serverConfig?.environment.capabilities.issues === true}
        files={{
          projectId: project?.id,
          projectName: project?.title ?? null,
          workspaceRoot: project?.workspaceRoot ?? undefined,
          availableEditors: serverConfig?.availableEditors ?? [],
          pendingSurfaceIds: NO_PENDING_FILES,
          onOpenFile: actions.openFileSurfaceStable,
          onPendingChange: doNothing,
        }}
      />
    </RightPanelTabs>
  );
  return sheet ? (
    <RightPanelSheet
      animationDurationMs={animated ? durationMs : 0}
      open={open}
      onClose={actions.closePreviewPanelStable}
    >
      {tabs}
    </RightPanelSheet>
  ) : (
    tabs
  );
}
