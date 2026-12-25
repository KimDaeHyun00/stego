import { useAtomValue } from "@effect/atom-react";
import { parseScopedThreadKey, scopedThreadKey } from "@stego-dev/client-runtime/environment";
import { parseThreadKey, threadKey } from "@stego-dev/client-runtime/state/entities";
import { threadErrorText, visibilityParentKey } from "@stego-dev/client-runtime/state/threads";
import type { LiveSwarmThreadMember, ScopedThreadRef } from "@stego-dev/contracts";
import * as Option from "effect/Option";
import { Link, Navigate, useNavigate, useRouterState } from "@tanstack/react-router";
import { T, useMessages } from "gt-react";
import { useEffect, useState } from "react";

import ChatView from "./ChatView";
import { BackgroundThreadContext, HiddenThreadContext } from "./chat/backgroundThread";
import { Button } from "./ui/button";
import { dropMainAppHref } from "./sidebar/mainAppLocation";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "./ui/empty";
import { SidebarInset } from "./ui/sidebar";
import { useComposerDraftStore } from "../composerDraftStore";
import { useEnvironmentQuery } from "../state/query";
import { serverEnvironment } from "../state/server";
import { useSidebarPendingFileDropStore } from "../sidebarPendingFileDropStore";
import { useAnyEnvironmentHiding, useQuietThreadShell } from "../state/entities";
import { environmentUnreachableAtom } from "../state/presentation";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useEnvironmentShellStatus } from "../state/shell";
import { environmentThreadShells, threadFamilies, useEnvironmentThread } from "../state/threads";
import {
  buildThreadRouteParams,
  isThreadRouteSnapshotAuthoritative,
  resolveThreadRouteRenderState,
  type ThreadRouteRenderState,
  type ThreadRouteTarget,
} from "../threadRoutes";

/**
 * Keeps the family of an open thread the shell leaves out (an older settled thread) in the shell
 * rows until the route leaves it, so every reader of its shell row finds it.
 */
export function useOpenThreadFamily(threadRef: ScopedThreadRef | null, missing: boolean) {
  const key = threadRef === null ? null : scopedThreadKey(threadRef);
  // Sticks to the route thread, so the row the family brings in does not release it.
  const [mountedKey, setMountedKey] = useState<string | null>(null);
  const nextKey = missing || mountedKey === key ? key : null;
  if (nextKey !== mountedKey) setMountedKey(nextKey);
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- holds the open thread's family in the thread family registry until the route leaves it
  useEffect(() => {
    const ref = mountedKey === null ? null : parseScopedThreadKey(mountedKey);
    if (ref === null) return;
    return threadFamilies.mount(appAtomRegistry, ref.environmentId, ref.threadId);
  }, [mountedKey]);
}

/**
 * The load error of an unloaded thread, or null. Each retry clears the error while it runs, so
 * the failure stays until a retry succeeds or the thread changes.
 */
export function useThreadLoadFailure(
  threadRef: ScopedThreadRef | null,
  renderState: ThreadRouteRenderState,
  error: Option.Option<string>,
): string | null {
  const key = threadRef === null ? null : scopedThreadKey(threadRef);
  const [last, setLast] = useState<{ key: string; error: string } | null>(null);
  const next =
    renderState === "failed" && key !== null && Option.isSome(error)
      ? last?.key === key && last.error === error.value
        ? last
        : { key, error: error.value }
      : renderState === "loading" && last?.key === key
        ? last
        : null;
  if (next !== last) setLast(next);
  return next?.error ?? null;
}

/**
 * A bot's own thread never opens as a raw conversation: the queue would be bypassed. The redirect
 * lands on the bot's home instead, pointed at the newest task running in exactly this thread so
 * deep links keep their context — or at the bot alone when the thread answers no task.
 */
function BotThreadRedirect({
  environmentId,
  botId,
  threadId,
  swarm,
}: {
  readonly environmentId: Parameters<typeof serverEnvironment.botsLive>[0]["environmentId"];
  readonly botId: string;
  readonly threadId: string;
  /** Set when the thread is a swarm member's: it opens in its swarm, which its master leads. */
  readonly swarm: LiveSwarmThreadMember | undefined;
}) {
  const query = useEnvironmentQuery(serverEnvironment.botsLive({ environmentId, input: {} }));
  const swarms = useEnvironmentQuery(
    swarm === undefined ? null : serverEnvironment.liveSwarms({ environmentId, input: {} }),
  );
  // A cold snapshot decides before the redirect does: without it, every bot thread would
  // flash its bot home before the task list arrives.
  const locationHref = useRouterState({ select: (state) => state.location.href });
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- clears the transient thread address in the external href registry once the snapshot arrives
  useEffect(() => {
    if (query.data !== null) dropMainAppHref(locationHref);
  }, [query.data, locationHref]);
  if (query.data === null && query.error === null) return null;
  if (swarm !== undefined) {
    if (swarms.data === null && swarms.error === null) return null;
    const led = swarms.data?.find((candidate) => candidate.id === swarm.swarmId);
    if (led !== undefined) {
      return (
        <Navigate
          to="/bots"
          search={{
            environment: environmentId,
            bot: led.botId,
            swarm: led.id,
            member: swarm.handle,
          }}
          replace
        />
      );
    }
  }
  const tasks = query.data?.tasks ?? [];
  const match = tasks
    .filter((task) => task.botId === botId && task.threadId === threadId)
    .sort((left, right) => right.ordinal - left.ordinal)[0];
  return (
    <Navigate
      to="/bots"
      search={{
        environment: environmentId,
        bot: botId,
        ...(match !== undefined ? { task: match.id } : {}),
      }}
      replace
    />
  );
}

/**
 * Unkeyed so navigating between server threads reuses one ChatView. Rendered by the `_chat`
 * layout, since an element only survives a route swap when the same parent renders it. Draft
 * promotion runs in the draft store; this only follows the redirect it leaves behind.
 * `background` keeps the thread mounted, inert and in place under a modal page.
 */
export function ThreadRouteView({
  target,
  background = false,
}: {
  target: ThreadRouteTarget;
  background?: boolean;
}) {
  const navigate = useNavigate();
  // Matches still name the thread being left while a navigation away from it loads.
  const navigating = useRouterState({ select: (state) => state.isLoading });
  const draftId = target.kind === "draft" ? target.draftId : null;
  const draftSession = useComposerDraftStore((store) =>
    draftId === null ? null : store.getDraftSession(draftId),
  );
  const draftRedirect = useComposerDraftStore((store) =>
    draftId === null ? null : store.getPromotedDraftRedirect(draftId),
  );
  const serverThreadRef = target.kind === "server" ? target.threadRef : null;
  const serverThreadShell = useQuietThreadShell(serverThreadRef);
  const shellStatus = useEnvironmentShellStatus(serverThreadRef?.environmentId ?? null);
  const environmentUnreachable = useAtomValue(
    environmentUnreachableAtom(serverThreadRef?.environmentId ?? null),
  );
  const bootstrapComplete = isThreadRouteSnapshotAuthoritative(shellStatus);
  const draftThread = useComposerDraftStore((store) =>
    serverThreadRef ? store.getDraftThreadByRef(serverThreadRef) : null,
  );
  // Reached from the sidebar before finalize, the thread still has its draft.
  const serverThreadDraftId = useComposerDraftStore((store) =>
    serverThreadRef ? store.getDraftIdByRef(serverThreadRef) : null,
  );
  // The ChatView that carried a draft keeps its key through the redirect to its thread, and only
  // until the route leaves that thread, so later visits reuse the shared unkeyed ChatView.
  const [handoffKey, setHandoffKey] = useState<{ threadKey: string; key: string } | null>(null);
  const nextHandoffKey =
    draftId !== null && draftSession === null && draftRedirect
      ? handoffKey?.key === draftId
        ? handoffKey
        : { threadKey: scopedThreadKey(draftRedirect), key: draftId }
      : serverThreadRef && handoffKey?.threadKey === scopedThreadKey(serverThreadRef)
        ? handoffKey
        : serverThreadRef && serverThreadDraftId
          ? { threadKey: scopedThreadKey(serverThreadRef), key: serverThreadDraftId }
          : null;
  if (nextHandoffKey !== handoffKey) {
    setHandoffKey(nextHandoffKey);
  }
  // Until the shell lists the thread, its own load (HTTP, then the socket)
  // decides whether it exists. Read only then: once listed, ChatView keeps
  // this stream open and its updates need not re-render the route.
  const unlistedThreadRef =
    target.kind === "server" && serverThreadShell === null && draftThread === null
      ? target.threadRef
      : null;
  const unlistedThreadDetail = useEnvironmentThread(
    unlistedThreadRef?.environmentId ?? null,
    unlistedThreadRef?.threadId ?? null,
  );
  useOpenThreadFamily(serverThreadRef, bootstrapComplete && unlistedThreadRef !== null);
  const hiddenKeys = useAtomValue(environmentThreadShells.hiddenThreadKeysAtom);
  const unlistedThread = Option.getOrNull(Option.map(unlistedThreadDetail.data, (p) => p.thread));
  const routeThread = serverThreadShell ?? unlistedThread;
  const unlistedParentKey =
    unlistedThreadRef === null || unlistedThread === null
      ? null
      : visibilityParentKey(unlistedThreadRef.environmentId, unlistedThread);
  const unlistedParentShell = useQuietThreadShell(
    unlistedParentKey === null ? null : parseThreadKey(unlistedParentKey),
  );
  const hidingAnywhere = useAnyEnvironmentHiding();
  const draftRedirectShell = useQuietThreadShell(draftRedirect ?? null);
  const hiddenByTagFilter = serverThreadRef !== null && hiddenKeys.has(threadKey(serverThreadRef));
  // Cached detail can predate a tag or an archive, so while hiding an off-shell thread opens only
  // as the child of a loaded, visible parent (lineage never changes); anything else stays closed.
  const offShellBlocked =
    hidingAnywhere &&
    unlistedThreadRef !== null &&
    !(
      unlistedParentKey !== null &&
      unlistedParentShell !== null &&
      !hiddenKeys.has(unlistedParentKey)
    );
  const renderState = resolveThreadRouteRenderState({
    bootstrapComplete,
    serverThreadExists: serverThreadShell !== null,
    serverThreadDeleted: serverThreadShell?.deletedAt != null,
    unlistedThreadDetail,
    draftThreadExists: draftThread !== null,
    environmentUnreachable,
  });
  const loadFailure = useThreadLoadFailure(
    unlistedThreadRef,
    renderState,
    unlistedThreadDetail.error,
  );

  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- clears pending file drops and navigates the router home once a server thread is confirmed missing
  useEffect(() => {
    if (target.kind !== "server" || !bootstrapComplete) {
      return;
    }
    if (renderState === "missing") {
      const { clearPendingFileDropsForThread } = useSidebarPendingFileDropStore.getState();
      clearPendingFileDropsForThread(target.threadRef);
      // A navigation under way, such as archive opening the project's draft, is not replaced.
      if (!background && !navigating) {
        void navigate({ to: "/", replace: true });
      }
    }
  }, [background, bootstrapComplete, navigate, navigating, renderState, target]);

  let view: React.ReactNode = null;
  let redirect: React.ReactNode = null;
  if (target.kind === "draft") {
    if (
      draftSession &&
      hiddenKeys.has(
        threadKey({ environmentId: draftSession.environmentId, threadId: draftSession.threadId }),
      )
    ) {
      // A draft whose thread is already live and hidden (mid-promotion): never mount it.
      redirect = <Navigate to="/" replace />;
    } else if (draftSession) {
      view = (
        <ChatView
          key={target.draftId}
          draftId={target.draftId}
          environmentId={draftSession.environmentId}
          threadId={draftSession.threadId}
          routeKind="draft"
          forceExpandedMobileComposer
        />
      );
    } else if (draftRedirect && hiddenKeys.has(threadKey(draftRedirect))) {
      // Back to a promoted draft whose thread is now hidden: never mount it.
      redirect = <Navigate to="/" replace />;
    } else if (draftRedirect && hidingAnywhere && draftRedirectShell === null) {
      // While hiding, a thread outside the live list is judged by the server route, unmounted here.
      redirect = (
        <Navigate
          to="/$environmentId/$threadId"
          params={buildThreadRouteParams(draftRedirect)}
          replace
        />
      );
    } else if (draftRedirect) {
      // Same slot and key as the server route renders, so the swap keeps this instance.
      view = (
        <ChatView
          key={target.draftId}
          environmentId={draftRedirect.environmentId}
          threadId={draftRedirect.threadId}
          routeKind="server"
        />
      );
      redirect = (
        <Navigate
          to="/$environmentId/$threadId"
          params={buildThreadRouteParams(draftRedirect)}
          replace
        />
      );
    } else {
      redirect = <Navigate to="/" replace />;
    }
  } else if (
    routeThread?.botId != null &&
    // A bot's helper has no queue: it opens like any subagent, on a page that takes no messages.
    (routeThread.swarm != null || routeThread.lineage.relationshipToParent !== "subagent")
  ) {
    redirect = (
      <BotThreadRedirect
        environmentId={target.threadRef.environmentId}
        botId={routeThread.botId}
        threadId={target.threadRef.threadId}
        swarm={routeThread.swarm ?? undefined}
      />
    );
  } else if (renderState === "unreachable") {
    view = <UnreachableEnvironmentState />;
  } else if (hiddenByTagFilter) {
    redirect = <Navigate to="/" replace />;
  } else if (loadFailure !== null) {
    view = <ThreadLoadFailedState error={loadFailure} />;
  } else if (offShellBlocked) {
    // Before the shell bootstraps, a listed visible thread can still look off-shell.
    if (bootstrapComplete && unlistedThread !== null) redirect = <Navigate to="/" replace />;
  } else if (renderState === "ready" || (renderState === "loading" && serverThreadShell !== null)) {
    view = (
      <ChatView
        key={nextHandoffKey?.key}
        environmentId={target.threadRef.environmentId}
        threadId={target.threadRef.threadId}
        routeKind="server"
      />
    );
  }

  return (
    <SidebarInset
      className="h-svh min-h-0 overflow-hidden overscroll-y-none md:h-dvh"
      inert={background}
    >
      <BackgroundThreadContext value={background}>
        <HiddenThreadContext value={background}>{view}</HiddenThreadContext>
      </BackgroundThreadContext>
      {background ? null : redirect}
    </SidebarInset>
  );
}

function ThreadLoadFailedState({ error }: { error: string }) {
  const messages = useMessages();
  return (
    <Empty className="flex-1">
      <EmptyHeader>
        <EmptyTitle>
          <T>Could not load this thread</T>
        </EmptyTitle>
        <EmptyDescription>{threadErrorText(error, messages)}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

function UnreachableEnvironmentState() {
  return (
    <Empty className="flex-1">
      <EmptyHeader>
        <EmptyTitle>
          <T>Thread unavailable</T>
        </EmptyTitle>
        <EmptyDescription>
          <T>This thread is on an environment this app is not connected to.</T>
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button render={<Link to="/settings/connections" />} size="sm">
          <T>Open Environments</T>
        </Button>
      </EmptyContent>
    </Empty>
  );
}
