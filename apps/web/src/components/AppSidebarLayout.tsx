import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react";
import * as Schema from "effect/Schema";
import {
  useEffect,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from "react";
import { useLocation, useMatches, useRouter, type AnyRouter } from "@tanstack/react-router";

import { moveWorkspaceFocus, workspaceAreaProps } from "../lib/workspaceFocus";
import { isCommandPaletteOpen } from "../commandPaletteBus";
import { isElectron } from "../env";
import {
  releaseThreadUndoShortcut,
  threadUndoClaimsShortcut,
  undoLatestThreadAction,
} from "../hooks/showThreadUndoNotice";
import {
  getLocalStorageItem,
  removeLocalStorageItem,
  useLocalStorage,
} from "../hooks/useLocalStorage";
import {
  isRichTextBoldShortcut,
  isSidebarToggleShortcut,
  resolveShortcutCommand,
  shortcutLabelForCommand,
} from "../keybindings";
import { isEditableFocused } from "../lib/editableFocus";
import { isPreviewFocused } from "../lib/previewFocus";
import { isTerminalFocused } from "../lib/terminalFocus";
import { isModelPickerOpen } from "../modelPickerVisibility";
import { isRightPanelOpen, selectActiveRightPanel, useRightPanelStore } from "../rightPanelStore";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "../terminalUiStateStore";
import { cn, isMacPlatform } from "../lib/utils";
import { useBotsEnvironmentId } from "../state/bots";
import { primaryServerKeybindingsAtom } from "../state/server";
import { useClientSettings, useEnvironmentIdentificationMode } from "../hooks/useSettings";
import {
  PanelAnimationSuppressionProvider,
  usePanelAnimationSettings,
  usePanelNavigationSuppression,
} from "../panelAnimations";
import { BackgroundThreadAnnouncer } from "./BackgroundThreadAnnouncer";
import { HistorySwipeNavigation } from "./HistorySwipeNavigation";
import ThreadSidebar from "./Sidebar";
import { BotSidebar } from "./bots/BotSidebar";
import { SidebarBrandWidthProbe } from "./sidebar/SidebarChrome";
import {
  GLOBAL_NAVIGATION_RAIL_WIDTH,
  GLOBAL_NAVIGATION_RAIL_WIDTH_PX,
  GlobalNavigationRail,
  type BotSidebarSection,
} from "./sidebar/GlobalNavigationRail";
import { isAppModalPage } from "./sidebar/mainAppLocation";
import type { SidebarRouteReveal } from "./sidebar/routeReveal";
import { useSidebarStageBackdropVariant } from "./SidebarStageBackdrop";
import {
  clampThreadSidebarWidth,
  resolveInitialThreadSidebarWidth,
  resolveThreadSidebarMaximumWidth,
  resolveThreadSidebarMinimumWidth,
  THREAD_MAIN_CONTENT_MIN_WIDTH,
  THREAD_SIDEBAR_WIDTH_STORAGE_KEY,
} from "./threadSidebarWidth";
import {
  Sidebar,
  SidebarProvider,
  SidebarRail,
  SidebarTrigger,
  useMobileSidebarSheetMounted,
  useSidebar,
  useSidebarVisibility,
} from "./ui/sidebar";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { registerCommands, registerMenuAction } from "../shortcuts/dispatcher";
import { resolveThreadRouteRef } from "../threadRoutes";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";

const MACOS_TRAFFIC_LIGHTS_LEFT_INSET = "var(--desktop-window-controls-inset, 90px)";
const BOT_SIDEBAR_SECTION_STORAGE_KEY = "t3code:bot-sidebar:section";
const BotSidebarSectionSchema = Schema.Literals(["bots", "tasks", "routines"]);

function subscribeToViewportWidth(onChange: () => void): () => void {
  window.addEventListener("resize", onChange);
  return () => window.removeEventListener("resize", onChange);
}

function readViewportWidth(): number {
  return window.innerWidth;
}

const SHEET_POPUP_SELECTOR = '[data-slot="sheet-popup"]:not([data-mobile="true"])';
const INTERACTIVE_MODAL_SHEET_SELECTOR = `${SHEET_POPUP_SELECTOR}:is([data-open],[data-ending-style])`;

function readInteractiveModalSheetOpen(): boolean {
  return document.querySelector(INTERACTIVE_MODAL_SHEET_SELECTOR) !== null;
}

function elementContainsSheetPopup(element: Element): boolean {
  return (
    element.matches(SHEET_POPUP_SELECTOR) || element.querySelector(SHEET_POPUP_SELECTOR) !== null
  );
}

function mutationTouchesSheetPopup(mutation: MutationRecord): boolean {
  if (mutation.type === "attributes") {
    return mutation.target instanceof Element && mutation.target.matches(SHEET_POPUP_SELECTOR);
  }
  return [...mutation.addedNodes, ...mutation.removedNodes].some(
    (node) => node instanceof Element && elementContainsSheetPopup(node),
  );
}

function subscribeToInteractiveModalSheetOpen(onChange: () => void): () => void {
  const observer = new MutationObserver((mutations) => {
    if (mutations.some(mutationTouchesSheetPopup)) onChange();
  });
  observer.observe(document.body, {
    attributes: true,
    attributeFilter: ["data-open", "data-ending-style"],
    childList: true,
    subtree: true,
  });
  return () => observer.disconnect();
}

function useInteractiveModalSheetOpen(): boolean {
  return useSyncExternalStore(subscribeToInteractiveModalSheetOpen, readInteractiveModalSheetOpen);
}

// Cache the synchronous fullscreen IPC read until subscription.
let windowFullscreenSnapshot: boolean | null = null;

function macosDesktopBridge() {
  if (!isElectron || !isMacPlatform(navigator.platform)) return null;
  return window.desktopBridge ?? null;
}

function subscribeToWindowFullscreen(onChange: () => void): () => void {
  const bridge = macosDesktopBridge();
  if (
    typeof bridge?.getWindowFullscreenState !== "function" ||
    typeof bridge.onWindowFullscreenStateChange !== "function"
  ) {
    return () => {};
  }
  const unsubscribe = bridge.onWindowFullscreenStateChange((fullscreen) => {
    windowFullscreenSnapshot = fullscreen;
    onChange();
  });
  // The window may have changed state between the first render and this subscription.
  windowFullscreenSnapshot = bridge.getWindowFullscreenState();
  return () => {
    unsubscribe();
    windowFullscreenSnapshot = null;
  };
}

function readWindowFullscreen(): boolean {
  if (windowFullscreenSnapshot === null) {
    const getWindowFullscreenState = macosDesktopBridge()?.getWindowFullscreenState;
    windowFullscreenSnapshot =
      typeof getWindowFullscreenState === "function" ? getWindowFullscreenState() : false;
  }
  return windowFullscreenSnapshot;
}

function readInitialThreadSidebarWidth(): number {
  try {
    return resolveInitialThreadSidebarWidth(
      getLocalStorageItem(THREAD_SIDEBAR_WIDTH_STORAGE_KEY, Schema.Finite),
    );
  } catch (error) {
    console.error("Could not read persisted thread sidebar width.", error);
    return resolveInitialThreadSidebarWidth(null);
  }
}

function readUsagePageOpen(router: AnyRouter) {
  return router.state.location.pathname === "/usage";
}

function isKeybindingCaptureTarget(event: KeyboardEvent) {
  return event.target instanceof HTMLElement && event.target.closest("[data-keybinding-capture]");
}

function readRoutePanelsOpen(router: AnyRouter) {
  const routeThreadRef = resolveThreadRouteRef(router.state.matches.at(-1)?.params ?? {});
  if (!routeThreadRef) return { terminalOpen: false, previewOpen: false, rightPanelOpen: false };
  return {
    terminalOpen: selectThreadTerminalUiState(
      useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
      routeThreadRef,
    ).terminalOpen,
    previewOpen:
      selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, routeThreadRef) ===
      "preview",
    rightPanelOpen: isRightPanelOpen(routeThreadRef),
  };
}

function registerNavigationHistoryCommands(router: AnyRouter): () => void {
  return registerCommands(
    {
      "navigation.back": (event) => {
        event.preventDefault();
        event.stopPropagation();
        window.history.back();
      },
      "navigation.forward": (event) => {
        event.preventDefault();
        event.stopPropagation();
        window.history.forward();
      },
    },
    {
      capture: true,
      when: (event) => !isKeybindingCaptureTarget(event) && !readInteractiveModalSheetOpen(),
      context: () => ({
        ...readRoutePanelsOpen(router),
        usagePageOpen: readUsagePageOpen(router),
      }),
    },
  );
}

// Capture phase, so F6 also leaves widgets that swallow keys, such as the terminal.
function registerWorkspaceFocusCommands(router: AnyRouter): () => void {
  const move = (direction: 1 | -1) => (event: KeyboardEvent) => {
    if (event.isComposing) return false;
    // Inside a dialog the move is refused, but the key is still consumed.
    event.preventDefault();
    event.stopPropagation();
    moveWorkspaceFocus(direction);
  };
  const disposers = [
    registerCommands(
      { "workspace.focusNext": move(1), "workspace.focusPrevious": move(-1) },
      {
        capture: true,
        when: (event) => !isKeybindingCaptureTarget(event),
        context: () => readRoutePanelsOpen(router),
      },
    ),
    // A focused desktop browser forwards the keys; its renderer focus is stale.
    registerMenuAction("workspace.focusNext", () => moveWorkspaceFocus(1, "panel")),
    registerMenuAction("workspace.focusPrevious", () => moveWorkspaceFocus(-1, "panel")),
  ];
  return () => {
    for (const dispose of disposers) dispose();
  };
}

// Escape leaves the pull requests page when no scope (a selection, a dialog,
// a drag) claimed it, so it observes after every other scope.
function registerPullRequestsEscapeCommand(router: AnyRouter): () => void {
  return registerCommands(
    {},
    {
      observe: (event, consumed) => {
        if (consumed || event.repeat || event.isComposing || event.key !== "Escape") return;
        if (router.state.location.pathname !== "/pull-requests") return;
        event.preventDefault();
        const activeElement = document.activeElement;
        if (activeElement instanceof HTMLElement) activeElement.blur();
        if (router.state.location.state.__TSR_index !== 0) {
          window.history.back();
          return;
        }
        void router.navigate({ to: "/" });
      },
    },
  );
}

const MODIFIER_KEYS = new Set(["Alt", "Control", "Meta", "Shift"]);

// A held key undoes once. Module state: undoing an archive navigates, and the
// hold must survive whatever that re-renders.
let heldUndoKey: string | null = null;

// Undoes the thread actions in the sidebar's notice. Settings and Usage own
// mod+z while open. Captured so mod+z reaches it before the composer's own
// undo handler consumes the key.
function registerThreadUndoCommands(
  router: AnyRouter,
  readSidebarVisible: () => boolean,
): () => void {
  const threadSidebarShown = () => !isAppModalPage(router.state.location.pathname);
  const unregister = registerCommands(
    {},
    {
      capture: true,
      when: threadSidebarShown,
      onKeyDown: (event) => {
        // Cancel a held key's repeats so they cannot fall through to the
        // editor's own undo, even after the last notice is gone.
        if (event.repeat) {
          if (event.code !== heldUndoKey) return false;
          event.preventDefault();
          event.stopPropagation();
          return true;
        }
        // A modifier tapped mid-hold leaves the held key repeating.
        if (!MODIFIER_KEYS.has(event.key)) heldUndoKey = null;
        const command = resolveShortcutCommand(
          event,
          appAtomRegistry.get(primaryServerKeybindingsAtom),
          {
            matchCommand: (candidate) => candidate === "thread.undo",
            readContext: () => ({
              terminalFocus: isTerminalFocused(),
              previewFocus: isPreviewFocused(),
              ...readRoutePanelsOpen(router),
              // A collapsed sidebar hides the notice, so text fields keep their own undo.
              editableFocus:
                isEditableFocused(event.target) &&
                !(readSidebarVisible() && threadUndoClaimsShortcut()),
              modelPickerOpen: isModelPickerOpen(),
            }),
          },
        );
        if (command !== "thread.undo") {
          if (!MODIFIER_KEYS.has(event.key)) releaseThreadUndoShortcut();
          return false;
        }
        if (isCommandPaletteOpen() || isModelPickerOpen()) return false;
        if (!undoLatestThreadAction()) return false;
        heldUndoKey = event.code;
        event.preventDefault();
        event.stopPropagation();
        return true;
      },
    },
  );
  // Pastes from a menu, dictation and drops edit text without a keypress.
  const onInput = () => {
    if (threadSidebarShown()) releaseThreadUndoShortcut();
  };
  window.addEventListener("input", onInput, true);
  return () => {
    unregister();
    window.removeEventListener("input", onInput, true);
  };
}

/** Keyboard and menu commands that live as long as the app shell. */
function registerAppShellCommands(router: AnyRouter, shellElement: Element): () => void {
  // The provider mirrors the visibility it renders onto its wrapper, so the
  // committed state is readable when a key arrives.
  const readSidebarVisible = () =>
    shellElement.closest('[data-slot="sidebar-wrapper"]')?.getAttribute("data-sidebar-state") ===
    "expanded";
  const disposers = [
    registerThreadUndoCommands(router, readSidebarVisible),
    registerNavigationHistoryCommands(router),
    registerWorkspaceFocusCommands(router),
    registerPullRequestsEscapeCommand(router),
    registerMenuAction("open-settings", () => {
      if (!/^\/settings(\/|$)/.test(router.state.location.pathname))
        void router.navigate({ to: "/settings" });
    }),
  ];
  return () => {
    for (const dispose of disposers) dispose();
  };
}

function SidebarControl({
  showSidebar,
  modalSheetInteractive,
}: {
  readonly showSidebar: boolean;
  readonly modalSheetInteractive: boolean;
}) {
  const gt = useGT();
  const router = useRouter();
  const usagePageOpen = useLocation({ select: (location) => location.pathname === "/usage" });
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const { toggleSidebar } = useSidebar();
  const mobileSidebarSheetMounted = useMobileSidebarSheetMounted();
  const isSidebarVisible = useSidebarVisibility();
  const environmentIdentificationMode = useEnvironmentIdentificationMode();
  const stageBackdropVariant = useSidebarStageBackdropVariant(environmentIdentificationMode);
  const shortcutLabel = shortcutLabelForCommand(keybindings, "sidebar.toggle", {
    context: { usagePageOpen },
  });

  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- window keydown listener that toggles the sidebar on its shortcut
  useEffect(() => {
    // A hidden sidebar would still save the toggle, so the shortcut does nothing without one.
    if (!showSidebar) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (readInteractiveModalSheetOpen()) return;
      if (
        event.target instanceof HTMLElement &&
        event.target.closest("[data-keybinding-capture]")
      ) {
        return;
      }
      if (
        isRichTextBoldShortcut(event, window.getSelection()) &&
        event.target instanceof HTMLElement &&
        event.target.closest('[data-composer-rich-text="true"]')
      ) {
        // The rich-text composer claims Mod+B only to bold selected text;
        // the toggle stays available everywhere else.
        return;
      }
      if (
        !isSidebarToggleShortcut(event, keybindings, {
          readContext: () => ({
            terminalFocus: isTerminalFocused(),
            previewFocus: isPreviewFocused(),
            ...readRoutePanelsOpen(router),
            usagePageOpen,
          }),
        })
      )
        return;

      event.preventDefault();
      event.stopPropagation();
      toggleSidebar();
    };

    window.addEventListener("keydown", onKeyDown, true);
    const unsubscribe = window.desktopBridge?.onMenuAction((action) => {
      if (action === "sidebar.toggle" && !readInteractiveModalSheetOpen()) toggleSidebar();
    });
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      unsubscribe?.();
    };
  }, [keybindings, router, showSidebar, toggleSidebar, usagePageOpen]);

  // The control lives as long as the shell, so it carries the shell's commands. Created
  // once so re-renders never re-register them.
  const [appShellCommandsRef] = useState(
    () => (node: HTMLDivElement | null) =>
      node === null ? undefined : registerAppShellCommands(router, node),
  );

  return (
    <div
      ref={appShellCommandsRef}
      className={cn(
        "pointer-events-none fixed left-[calc(var(--workspace-controls-left)_+_var(--global-navigation-rail-width))] top-[var(--workspace-controls-top)] z-50 flex h-[var(--workspace-topbar-height)] items-center",
        (mobileSidebarSheetMounted || modalSheetInteractive) && "hidden",
      )}
      data-sidebar-control=""
    >
      {showSidebar ? (
        <SharedTooltipTrigger
          render={
            <SidebarTrigger
              variant={isSidebarVisible && stageBackdropVariant ? "media-navigation" : "ghost"}
              className={cn(
                "pointer-events-auto",
                isSidebarVisible && stageBackdropVariant && "relative top-auto translate-y-0",
              )}
              aria-label={gt`Toggle main sidebar`}
            />
          }
          label={
            shortcutLabel
              ? gt`Toggle main sidebar (${{ shortcut: shortcutLabel }})`
              : gt`Toggle main sidebar`
          }
          side="bottom"
        />
      ) : null}
    </div>
  );
}

export function AppSidebarLayout({
  children,
  showSidebar = true,
}: {
  children: ReactNode;
  showSidebar?: boolean;
}) {
  const gt = useGT();
  const worldPathname = useMatches({ select: (matches) => matches.at(-1)?.pathname ?? "" });
  const sidebarWorld = worldPathname === "/bots" ? "bots" : "code";
  const marketplacePageOpen = worldPathname === "/marketplace";
  const showSecondarySidebar = showSidebar && !marketplacePageOpen;
  const botsEnvironmentId = useBotsEnvironmentId();
  const routeBotWorkPanelSelected = useLocation({
    select: (location) =>
      location.pathname === "/bots" &&
      typeof (location.search as { readonly panel?: unknown }).panel === "string",
  });
  const [botSidebarSection, setPreferredBotSidebarSection] = useLocalStorage<
    BotSidebarSection,
    BotSidebarSection
  >(BOT_SIDEBAR_SECTION_STORAGE_KEY, "bots", BotSidebarSectionSchema);
  const effectiveBotSidebarSection: BotSidebarSection =
    botsEnvironmentId === null
      ? "bots"
      : routeBotWorkPanelSelected && botSidebarSection !== "routines"
        ? "tasks"
        : botSidebarSection;
  const sidebarArea = workspaceAreaProps(
    "sidebar",
    0,
    sidebarWorld === "bots" ? gt`Bots` : gt`Threads`,
  );
  const [sidebarRouteReveal] = useState<SidebarRouteReveal>(() => ({
    observedKey: null,
    pendingKey: null,
  }));
  const { active: panelAnimationsActive, durationMs: panelAnimationDurationMs } =
    usePanelAnimationSettings();
  // The rendered route, not the location: a navigation moves the location one commit before
  // its route renders, and suppressing from there rendered the outgoing thread once more.
  const renderedPathname = worldPathname;
  const panelAnimationsSuppressed = usePanelNavigationSuppression(
    renderedPathname,
    panelAnimationsActive,
  );
  const routePanelAnimationsActive = panelAnimationsActive && !panelAnimationsSuppressed;
  const isMacosDesktop = isElectron && isMacPlatform(navigator.platform);
  const [sidebarWidth, setSidebarWidth] = useState(readInitialThreadSidebarWidth);
  // A clamped drag may not change width, so viewport changes need a separate subscription.
  const viewportWidth = useSyncExternalStore(subscribeToViewportWidth, readViewportWidth);
  const [brandWidth, setBrandWidth] = useState(0);
  const interfaceFontSize = useClientSettings((settings) => settings.fontSizeInterface);
  const sidebarMinimumWidth = resolveThreadSidebarMinimumWidth(brandWidth, interfaceFontSize);
  const sidebarMaximumWidth = resolveThreadSidebarMaximumWidth(
    Math.max(0, viewportWidth - GLOBAL_NAVIGATION_RAIL_WIDTH_PX),
    sidebarMinimumWidth,
  );
  const resetSidebarWidth = () => {
    try {
      removeLocalStorageItem(THREAD_SIDEBAR_WIDTH_STORAGE_KEY);
    } catch (error) {
      console.error("Could not clear persisted thread sidebar width.", error);
    }
    setSidebarWidth(resolveInitialThreadSidebarWidth(null));
  };
  const isWindowFullscreen = useSyncExternalStore(
    subscribeToWindowFullscreen,
    readWindowFullscreen,
  );
  const windowControlsInsetStyle = (
    isMacosDesktop && !isWindowFullscreen
      ? { "--workspace-controls-left": MACOS_TRAFFIC_LIGHTS_LEFT_INSET }
      : {}
  ) as CSSProperties;
  const sidebarStyle = {
    "--global-navigation-rail-width": GLOBAL_NAVIGATION_RAIL_WIDTH,
    ...windowControlsInsetStyle,
  } as CSSProperties;
  const sidebarProviderStyle = {
    "--sidebar-width": `${clampThreadSidebarWidth(sidebarWidth, sidebarMinimumWidth, sidebarMaximumWidth)}px`,
    "--global-navigation-rail-width": GLOBAL_NAVIGATION_RAIL_WIDTH,
    "--panel-animation-duration": `${panelAnimationDurationMs}ms`,
    ...windowControlsInsetStyle,
  } as CSSProperties;
  const modalSheetInteractive = useInteractiveModalSheetOpen();

  return (
    <PanelAnimationSuppressionProvider value={panelAnimationsSuppressed}>
      <SidebarProvider
        className={cn(
          "h-dvh! min-h-0!",
          "[&_[data-slot=sidebar-restore-edge]]:left-[calc(var(--global-navigation-rail-width)_+_0.5rem)]",
        )}
        data-panel-animations={routePanelAnimationsActive ? "true" : "false"}
        storageKey="chat_thread_sidebar_open"
        style={sidebarProviderStyle}
      >
        {showSidebar ? (
          <>
            <SidebarBrandWidthProbe isElectron={isElectron} onWidthChange={setBrandWidth} />
            <GlobalNavigationRail
              botSection={effectiveBotSidebarSection}
              tasksAvailable={botsEnvironmentId !== null}
              reserveNativeControls={isMacosDesktop && !isWindowFullscreen}
              onBotSectionChange={setPreferredBotSidebarSection}
            />
            {showSecondarySidebar ? (
              <Sidebar
                side="left"
                collapsible="offcanvas"
                className="ml-[var(--global-navigation-rail-width,0px)] max-md:w-[calc(100vw_-_var(--global-navigation-rail-width,0px))]"
                data-app-sidebar=""
                {...sidebarArea}
                role="navigation"
                aria-label={sidebarWorld === "bots" ? gt`Bots` : gt`Threads`}
                resizable={{
                  collapseOnResize: true,
                  maxWidth: sidebarMaximumWidth,
                  minWidth: sidebarMinimumWidth,
                  shouldAcceptWidth: ({ currentWidth, nextWidth, wrapper }) =>
                    nextWidth <= currentWidth ||
                    wrapper.clientWidth - GLOBAL_NAVIGATION_RAIL_WIDTH_PX - nextWidth >=
                      THREAD_MAIN_CONTENT_MIN_WIDTH,
                  storageKey: THREAD_SIDEBAR_WIDTH_STORAGE_KEY,
                  onResize: setSidebarWidth,
                }}
                style={sidebarStyle}
              >
                {sidebarWorld === "bots" ? (
                  <BotSidebar
                    section={effectiveBotSidebarSection}
                    onSectionChange={setPreferredBotSidebarSection}
                  />
                ) : (
                  <ThreadSidebar routeReveal={sidebarRouteReveal} />
                )}
                <SidebarRail onDoubleClick={resetSidebarWidth} />
              </Sidebar>
            ) : null}
          </>
        ) : null}
        {children}
        <BackgroundThreadAnnouncer />
        <SidebarControl
          showSidebar={showSecondarySidebar}
          modalSheetInteractive={modalSheetInteractive}
        />
        {isElectron && !modalSheetInteractive ? <HistorySwipeNavigation /> : null}
      </SidebarProvider>
    </PanelAnimationSuppressionProvider>
  );
}
