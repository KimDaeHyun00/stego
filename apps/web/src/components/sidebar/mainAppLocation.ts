import { useNavigate, useRouter, useRouterState, type AnyRouter } from "@tanstack/react-router";

import { GUEST_PAGE_PATH } from "../../guestPage";
import { withoutAssistantCitationHash } from "../../lib/assistantCitationNavigation";
import { resolveThreadRouteTarget, type ThreadRouteTarget } from "../../threadRoutes";
import { useComposerDraftStore } from "../../composerDraftStore";

/** Settings and Usage open as modals over the last main-app view. */
export function isAppModalPage(pathname: string) {
  return pathname === "/settings" || pathname.startsWith("/settings/") || pathname === "/usage";
}

export function isSidebarUtilityPage(pathname: string) {
  return (
    pathname.startsWith("/projects/") ||
    pathname === "/pull-requests" ||
    pathname === "/issues" ||
    pathname === "/workflows" ||
    pathname === "/marketplace"
  );
}

// Pages the root route always renders without the app shell, so they are never
// a page to return to. Other paths seen before auth or on a prompt-link landing
// are still recorded; they are real app URLs, so returning to one is harmless.
const SHELL_LESS_PATHS = new Set(["/pair", "/connect", "/connect-agent", GUEST_PAGE_PATH]);

let mainAppHref: string | null = null;
let botsHref: string | null = null;
// Each world also remembers its place per environment, so switching between Code and Bots never
// crosses a server boundary: the other world opens where this environment last was.
const mainAppHrefByEnvironment = new Map<string, string>();
const botsHrefByEnvironment = new Map<string, string>();

function selectRouteEnvironmentId(state: {
  readonly matches: ReadonlyArray<{ readonly params?: unknown }>;
  readonly location: { readonly pathname: string; readonly search: unknown };
}): string | null {
  const target = resolveThreadRouteTarget(
    (state.matches.at(-1)?.params ?? {}) as Record<string, string | undefined>,
  );
  if (target?.kind === "draft") {
    return useComposerDraftStore.getState().getDraftSession(target.draftId)?.environmentId ?? null;
  }
  if (target?.kind === "server") return target.threadRef.environmentId;
  if (state.location.pathname === "/bots") {
    const search = state.location.search as { readonly environment?: unknown };
    if (typeof search.environment === "string" && search.environment !== "")
      return search.environment;
  }
  return null;
}

function routeEnvironmentId(router: AnyRouter): string | null {
  return selectRouteEnvironmentId(router.state);
}

/** The bot-thread redirect clears the transient thread address, so Code never returns to a URL
 * that only ever forwarded into the bots world. */
export function dropMainAppHref(href: string) {
  if (mainAppHref === href) mainAppHref = null;
  for (const [environmentId, stored] of mainAppHrefByEnvironment) {
    if (stored === href) mainAppHrefByEnvironment.delete(environmentId);
  }
}
let appModalReturnHref: string | null = null;
let appModalReturnHistoryIndex: number | null = null;
let appModalReturnThreadTarget: ThreadRouteTarget | null = null;
let initialHistoryIndex = 0;
let appModalEntryKeys: string[] = [];
// Modal entries left as forward history when a modal closed on the document's first entry. Kept
// in session storage because going Back past that entry and Forward again reloads the document.
const DISMISSED_APP_MODAL_ENTRIES_KEY = "t3code:dismissed-app-modal-entries";

function readDismissedAppModalEntryKeys(): string[] {
  try {
    const keys: unknown = JSON.parse(
      sessionStorage.getItem(DISMISSED_APP_MODAL_ENTRIES_KEY) ?? "[]",
    );
    return Array.isArray(keys) ? keys.filter((key) => typeof key === "string") : [];
  } catch {
    return [];
  }
}

function dismissAppModalEntries(keys: readonly string[]) {
  const dismissed = [...readDismissedAppModalEntryKeys(), ...keys].slice(-50);
  try {
    sessionStorage.setItem(DISMISSED_APP_MODAL_ENTRIES_KEY, JSON.stringify(dismissed));
  } catch {}
}

/** Remembers where Settings, Usage, and the utility pages lead back to. */
export function startMainAppLocationTracking(router: AnyRouter): () => void {
  initialHistoryIndex = router.state.location.state.__TSR_index;
  const record = () => {
    const { pathname } = router.state.location;
    if (isAppModalPage(pathname)) {
      const key = router.state.location.state.__TSR_key;
      if (key) appModalEntryKeys.push(key);
      return;
    }
    if (SHELL_LESS_PATHS.has(pathname)) return;
    appModalEntryKeys = [];
    const href = withoutAssistantCitationHash(router.state.location.href);
    appModalReturnHref = href;
    // Only an entry that is exactly the return location can be stepped back to.
    appModalReturnHistoryIndex =
      href === router.state.location.href ? router.state.location.state.__TSR_index : null;
    appModalReturnThreadTarget = resolveThreadRouteTarget(
      router.state.matches.at(-1)?.params ?? {},
    );
    const environmentId = routeEnvironmentId(router);
    if (!isSidebarUtilityPage(pathname) && pathname !== "/bots") {
      mainAppHref = href;
      if (environmentId !== null) mainAppHrefByEnvironment.set(environmentId, href);
    }
    // The bots world keeps its own address — which bot was open — so the mode switcher can
    // return there exactly, just as the main app href keeps the last thread.
    if (pathname === "/bots") {
      botsHref = href;
      if (environmentId !== null) botsHrefByEnvironment.set(environmentId, href);
    }
  };
  record();
  // Forward onto a dismissed modal returns to the page it closed to instead of reopening it.
  const unsubscribeLoad = router.subscribe("onBeforeLoad", ({ fromLocation, toLocation }) => {
    const key = toLocation.state.__TSR_key;
    if (fromLocation && key && readDismissedAppModalEntryKeys().includes(key)) {
      router.history.go(fromLocation.state.__TSR_index - toLocation.state.__TSR_index);
    }
  });
  const unsubscribeResolved = router.subscribe("onResolved", record);
  return () => {
    unsubscribeLoad();
    unsubscribeResolved();
  };
}

/** The thread Settings or Usage opened over, for views mounted while the modal is open. */
export function getAppModalReturnThreadTarget() {
  return appModalReturnThreadTarget;
}

function useCurrentRouteEnvironmentId(): string | null {
  return useRouterState({ select: selectRouteEnvironmentId });
}

export function useNavigateToMainApp() {
  const navigate = useNavigate();
  const environmentId = useCurrentRouteEnvironmentId();
  return () => {
    const stored = environmentId !== null ? mainAppHrefByEnvironment.get(environmentId) : undefined;
    // A stored href for another environment would cross servers; home scoped to this one instead.
    if (stored !== undefined) return navigate({ href: stored });
    if (mainAppHref !== null && environmentId === null) return navigate({ href: mainAppHref });
    return navigate({ href: "/" });
  };
}

export function useNavigateToBots() {
  const navigate = useNavigate();
  const environmentId = useCurrentRouteEnvironmentId();
  return () => {
    const stored = environmentId !== null ? botsHrefByEnvironment.get(environmentId) : undefined;
    if (stored !== undefined) return navigate({ href: stored });
    if (botsHref !== null && environmentId === null) return navigate({ href: botsHref });
    if (environmentId !== null) {
      return navigate({ to: "/bots", search: { environment: environmentId } });
    }
    return navigate({ to: "/bots" });
  };
}

/** Leaves Settings or Usage for the page that opened it. */
export function useCloseAppModal() {
  const navigate = useNavigate();
  const router = useRouter();
  return () => {
    const href = appModalReturnHref ?? mainAppHref ?? "/";
    const returnIndex = appModalReturnHistoryIndex ?? Number.NaN;
    const steps = router.state.location.state.__TSR_index - returnIndex;
    // Written as a negated comparison so a missing (NaN) history index also falls back to
    // client navigation.
    if (!(returnIndex >= initialHistoryIndex && steps > 0))
      return navigate({ href, replace: true });
    // Stepping back past this document's first entry reloads the page, so return to that entry
    // itself: the modal stays a forward stop rather than becoming a duplicate back stop.
    if (returnIndex === initialHistoryIndex) {
      dismissAppModalEntries(appModalEntryKeys);
      return router.history.go(-steps);
    }
    // Go back to the entry before the return page and push it again: only a push drops the
    // modal's entries from forward history, and reusing the old entry avoids a duplicate stop.
    const unsubscribe = router.history.subscribe(() => {
      unsubscribe();
      void navigate({ href });
    });
    router.history.go(-(steps + 1));
  };
}
