import type { LiveSwarmView } from "@stego-dev/client-runtime/state/live-swarms";
import {
  LIVE_SWARM_LEAD,
  type EnvironmentId,
  type LiveSwarm,
  type LiveSwarmId,
} from "@stego-dev/contracts";
import { formatDuration } from "@stego-dev/shared/orchestrationTimingCopy";
import { part, plural, T, useGT, useMessages } from "gt-react";
import {
  ArrowLeftIcon,
  EllipsisIcon,
  LayoutListIcon,
  MessagesSquareIcon,
  PauseIcon,
  Trash2Icon,
  UsersRoundIcon,
  WaypointsIcon,
} from "lucide-react";
import {
  lazy,
  Suspense,
  useEffect,
  useId,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";

import { openContextMenu } from "~/contextMenuActions";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useStableCallback } from "~/hooks/useStableCallback";
import { usePanelAnimationSettings, usePanelPresence } from "~/panelAnimations";
import { useKeepsLiveSwarm } from "~/state/liveSwarms";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { WorkElapsed } from "../bots/BotLiveTurn";
import { botToneStyle, enableMotionAfterPaint } from "../bots/BotMessage";
import { RightPanelSheet } from "../RightPanelSheet";
import { SegmentedTabs } from "../Segmented";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Spinner } from "../ui/spinner";
import {
  isOver,
  isRunning,
  liveSwarmPhase,
  NO_BOARD_SEARCH,
  postsOnTheirWay,
  shownSwarm,
  swarmHitch,
  type LiveSwarmPhase,
} from "./liveSwarm.logic";
import { LiveSwarmBoard, type LiveSwarmBoardHandle } from "./LiveSwarmBoard";
import { LiveSwarmComposer, useSwarmLetter } from "./LiveSwarmComposer";
import { LiveSwarmMemberPanel } from "./LiveSwarmMemberPanel";
import { LiveSwarmMembers } from "./LiveSwarmMembers";
import { LiveSwarmOverview } from "./LiveSwarmOverview";
import { PhaseMark, PhaseWord } from "./LiveSwarmPeople";
import { useLiveSwarmActions, type LiveSwarmActions } from "./useLiveSwarmActions";
import { useLiveSwarmWords, type LiveSwarmWords } from "./useLiveSwarmWords";
import { peopleKey, useSwarmPeople } from "./useSwarmPeople";

const LiveSwarmGraph = lazy(() =>
  import("./LiveSwarmGraph").then((module) => ({ default: module.LiveSwarmGraph })),
);

type Tab = "overview" | "board" | "members" | "graph";

/** The tab a swarm was left on, for as long as the app is open. */
const lastTabs = new Map<LiveSwarmId, Tab>();

const MEMBER_PANEL_WIDTH = 348;
/** From this width on a member opens beside the swarm; below it, over it. */
const BESIDE_FROM = MEMBER_PANEL_WIDTH + 470;

const pageScrollerClassName =
  "composer-scroll-fade scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto overscroll-y-contain";

/** The frame of the page while there is nothing to put in it yet. */
function EmptyFrame({
  narrow,
  onBack,
  children,
}: {
  readonly narrow: boolean;
  readonly onBack: () => void;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {narrow ? (
        <header className="flex shrink-0 px-4 pt-3 sm:px-6">
          <Button
            size="icon-sm"
            variant="ghost-muted"
            aria-label={gt`Back to the list of swarms`}
            onClick={onBack}
            className="-ms-2"
          >
            <ArrowLeftIcon aria-hidden />
          </Button>
        </header>
      ) : null}
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 py-10 text-center">
        {children}
      </div>
    </div>
  );
}

function PageHeading({
  swarm,
  teamSize,
  phase,
  environmentId,
  narrow,
  words,
  actions,
  onBack,
  onRemoved,
}: {
  readonly swarm: LiveSwarm;
  readonly teamSize: number;
  readonly phase: LiveSwarmPhase;
  readonly environmentId: EnvironmentId;
  readonly narrow: boolean;
  readonly words: LiveSwarmWords;
  readonly actions: LiveSwarmActions;
  readonly onBack: () => void;
  readonly onRemoved: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  const underWay = isRunning(swarm);
  return (
    <div className="flex min-w-0 items-start gap-1.5">
      {narrow ? (
        <Button
          size="icon-sm"
          variant="ghost-muted"
          aria-label={gt`Back to the list of swarms`}
          onClick={onBack}
          className="-ms-2"
        >
          <ArrowLeftIcon aria-hidden />
        </Button>
      ) : null}
      <div className="min-w-0 flex-1">
        <h2 className="truncate text-base leading-6 font-medium text-foreground">{swarm.title}</h2>
        <p className="flex min-h-5 min-w-0 flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
          <PhaseMark phase={phase} />
          <PhaseWord phase={phase} words={words} />
          {underWay ? (
            <WorkElapsed startedAt={swarm.createdAt} environmentId={environmentId} />
          ) : (
            <>
              {swarm.endedAt === null ? null : (
                <span className="tabular-nums">
                  {formatDuration(
                    Math.max(0, Date.parse(swarm.endedAt) - Date.parse(swarm.createdAt)),
                    messages,
                  )}
                </span>
              )}
              <span className="tabular-nums">
                {formatRelativeTimeLabel(swarm.endedAt ?? swarm.updatedAt, nowMs)}
              </span>
            </>
          )}
          {teamSize < 2 ? null : (
            <span className="tabular-nums">
              {gt`${plural(
                { count: teamSize },
                {
                  one: part`${{ count: teamSize }} member`,
                  other: part`${{ count: teamSize }} members`,
                },
              )}`}
            </span>
          )}
        </p>
      </div>
      {actions.canOperate ? (
        <div className="flex shrink-0 items-center gap-1">
          {underWay || phase === "approval" ? (
            <Button
              size="sm-touch"
              variant="outline"
              disabled={actions.busy !== null}
              onClick={() => void actions.stop()}
            >
              {actions.busy === "stop" ? <Spinner size="xs" /> : <PauseIcon aria-hidden />}
              <T context="button that halts a whole swarm">Pause</T>
            </Button>
          ) : (
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    size="icon-sm"
                    variant="ghost-muted"
                    aria-label={gt`More for this swarm`}
                  />
                }
              >
                <EllipsisIcon aria-hidden />
              </MenuTrigger>
              <MenuPopup align="end">
                <MenuItem
                  variant="destructive"
                  onClick={() => {
                    void actions.remove(swarm.title).then((removed) => {
                      if (removed) onRemoved();
                    });
                  }}
                >
                  <Trash2Icon aria-hidden />
                  <T context="verb, remove for good">Delete</T>
                </MenuItem>
              </MenuPopup>
            </Menu>
          )}
        </div>
      ) : null}
    </div>
  );
}

function LoadedSwarm({
  view,
  environmentId,
  narrow,
  width,
  workspaceRoot,
  pickedHandle,
  onPickMember,
  onBack,
  onRemoved,
}: {
  readonly view: LiveSwarmView;
  readonly environmentId: EnvironmentId;
  readonly narrow: boolean;
  readonly width: number;
  readonly workspaceRoot: string | undefined;
  readonly pickedHandle: string | null;
  readonly onPickMember: (handle: string | null) => void;
  readonly onBack: () => void;
  readonly onRemoved: () => void;
}) {
  const gt = useGT();
  const id = useId();
  const { groups, members, posts, swarm, tasks } = view;
  const words = useLiveSwarmWords();
  const everyone = peopleKey(members);
  const people = useSwarmPeople(everyone);
  const readers = useSwarmPeople(peopleKey(members.filter((member) => member.retiredAt === null)));
  const shown = shownSwarm(view);
  const teamSize = shown.members.filter((member) => member.state !== "retired").length;
  const actions = useLiveSwarmActions(environmentId, swarm.id);
  const [tab, setTab] = useState<Tab>(() => lastTabs.get(swarm.id) ?? "overview");
  const [search, setSearch] = useState(NO_BOARD_SEARCH);
  const [letter, write] = useSwarmLetter(swarm.id);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const boardRef = useRef<LiveSwarmBoardHandle | null>(null);
  const phase = liveSwarmPhase(swarm);
  const underWay = isRunning(swarm);
  const question = isOver(phase) ? null : swarm.question;
  const beside = width >= BESIDE_FROM;

  const showTab = (next: Tab) => {
    lastTabs.set(swarm.id, next);
    setTab(next);
  };
  const openPerson = useStableCallback((handle: string) => {
    if (members.some((member) => member.handle === handle)) onPickMember(handle);
  });
  const openPost = useStableCallback((seq: number) => {
    if (!beside && pickedHandle !== null) onPickMember(null);
    // The board has to be there before it can bring a post into view.
    if (tab !== "board") flushSync(() => showTab("board"));
    boardRef.current?.showPost(seq);
  });
  const writeTo = useStableCallback((to: string) => {
    if (!beside && pickedHandle !== null) onPickMember(null);
    write({ to });
    inputRef.current?.focus();
  });
  const showPostsOf = (handle: string) => {
    if (!beside) onPickMember(null);
    setSearch({ ...NO_BOARD_SEARCH, handle });
    showTab("board");
  };

  /** The same for a member's row, its card in the graph and its place in the overview. */
  const openMemberMenu = (event: MouseEvent<HTMLElement>) => {
    const card = (event.target as Element).closest<HTMLElement>("[data-swarm-member]");
    const member = shown.members.find(({ handle }) => handle === card?.dataset.swarmMember);
    if (member === undefined) return;
    const { handle, name, state } = member;
    const present = member.retiredAt === null;
    const disabled = actions.busy !== null;
    openContextMenu(event, [
      ...(actions.canOperate && present
        ? [
            {
              label: gt({ context: "verb, send a message to a swarm member" })`Write`,
              run: () => writeTo(handle),
            },
          ]
        : []),
      { label: gt`Show its posts`, run: () => showPostsOf(handle) },
      ...(actions.canOperate && (state === "working" || state === "needs_owner")
        ? [{ label: gt`Stop`, disabled, run: () => void actions.interrupt(handle) }]
        : []),
      ...(actions.canOperate && present && handle !== LIVE_SWARM_LEAD
        ? [
            {
              label: gt`Take off the team`,
              destructive: true,
              disabled,
              separatorBefore: true,
              run: () => void actions.retire(handle, name),
            },
          ]
        : []),
    ]);
  };

  const { active: panelMotion, durationMs } = usePanelAnimationSettings();
  const wanted = members.some((member) => member.handle === pickedHandle) ? pickedHandle : null;
  const { value: shownHandle } = usePanelPresence(
    wanted !== null,
    wanted,
    panelMotion,
    swarm.id,
    durationMs,
  );
  const shownMember = shown.members.find((member) => member.handle === shownHandle);
  const closePanel = useStableCallback(() => onPickMember(null));
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- subscribes a window key listener while a member is open beside the swarm
  useEffect(() => {
    if (wanted === null || !beside) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.repeat) return;
      if (event.isComposing || event.keyCode === 229) return;
      // A dialog or a menu above it owns Escape first.
      if (document.querySelector('[role="dialog"], [role="menu"]') !== null) return;
      closePanel();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [wanted, beside, closePanel]);

  const panel =
    shownMember === undefined ? null : (
      <LiveSwarmMemberPanel
        key={shownMember.handle}
        member={shownMember}
        group={groups.find((group) => group.id === shownMember.groupId)}
        tasks={tasks}
        posts={posts}
        people={people}
        words={words}
        goal={swarm.goal}
        environmentId={environmentId}
        projectId={swarm.projectId}
        workspaceRoot={workspaceRoot}
        actions={actions}
        canWrite={actions.canOperate}
        onClose={closePanel}
        onWrite={writeTo}
        onShowPosts={showPostsOf}
        onOpenPerson={openPerson}
        onOpenPost={openPost}
      />
    );
  const panelProps = {
    role: "tabpanel",
    id: `${id}-${tab}-panel`,
    "aria-labelledby": `${id}-${tab}-tab`,
  } as const;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
      <div
        className="@container/swarm flex min-h-0 min-w-0 flex-1 flex-col"
        onContextMenu={openMemberMenu}
      >
        <header className="flex shrink-0 flex-col gap-3 border-b border-border/60 px-4 pt-3 pb-2.5 sm:px-6">
          <PageHeading
            swarm={swarm}
            teamSize={teamSize}
            phase={phase}
            environmentId={environmentId}
            narrow={narrow}
            words={words}
            actions={actions}
            onBack={onBack}
            onRemoved={onRemoved}
          />
          <SegmentedTabs
            size="sm"
            label={gt`Sections of this swarm`}
            idPrefix={id}
            value={tab}
            onChange={showTab}
            className="max-sm:w-full"
            tabs={[
              {
                value: "overview",
                icon: LayoutListIcon,
                label: gt({ context: "tab: a swarm at a glance" })`Overview`,
              },
              {
                value: "board",
                icon: MessagesSquareIcon,
                label: gt({
                  context: "tab: where the members of a swarm write to each other",
                })`Board`,
                count: posts.length,
              },
              {
                value: "members",
                icon: UsersRoundIcon,
                label: gt({ context: "tab: who is in a swarm" })`Members`,
                count: teamSize,
              },
              {
                value: "graph",
                icon: WaypointsIcon,
                label: gt({ context: "tab: a swarm drawn as people and lines" })`Graph`,
              },
            ]}
          />
        </header>
        {tab === "board" ? (
          <div {...panelProps} className="flex min-h-0 flex-1 flex-col">
            <LiveSwarmBoard
              ref={boardRef}
              swarmId={swarm.id}
              posts={posts}
              tasks={tasks}
              peopleKey={everyone}
              unreadKey={underWay ? JSON.stringify(postsOnTheirWay(posts, members)) : "[]"}
              questionSeq={question?.seq ?? null}
              canReply={actions.canOperate}
              search={search}
              onSearch={setSearch}
              onOpenPerson={openPerson}
              onReply={writeTo}
            />
          </div>
        ) : tab === "graph" ? (
          <div {...panelProps} className="flex min-h-0 flex-1 flex-col">
            <Suspense fallback={null}>
              <LiveSwarmGraph
                view={shown}
                phase={phase}
                running={underWay}
                people={people}
                words={words}
                pickedHandle={wanted}
                onOpenPerson={openPerson}
                onOpenPost={openPost}
              />
            </Suspense>
          </div>
        ) : (
          <div
            key={tab}
            {...panelProps}
            ref={enableMotionAfterPaint}
            className={pageScrollerClassName}
          >
            <div className="motion-safe:animate-step-in">
              {tab === "overview" ? (
                <LiveSwarmOverview
                  view={shown}
                  environmentId={environmentId}
                  phase={phase}
                  people={people}
                  words={words}
                  canOperate={actions.canOperate}
                  onOpenPerson={openPerson}
                  onOpenPost={openPost}
                  onShowBoard={() => showTab("board")}
                  onShowMembers={() => showTab("members")}
                  onReply={writeTo}
                />
              ) : (
                <LiveSwarmMembers
                  members={shown.members}
                  groups={groups}
                  environmentId={environmentId}
                  words={words}
                  pickedHandle={wanted}
                  onOpenPerson={openPerson}
                />
              )}
            </div>
          </div>
        )}
        <LiveSwarmComposer
          swarmId={swarm.id}
          environmentId={environmentId}
          phase={phase}
          hitch={phase === "stalled" ? swarmHitch(view) : null}
          question={question}
          people={readers}
          teamSize={readers.members.length - 1}
          taskCount={swarm.taskCount}
          letter={letter}
          onWrite={write}
          actions={actions}
          inputRef={inputRef}
          onOpenPerson={openPerson}
          onSent={() => boardRef.current?.scrollToEnd()}
        />
      </div>
      {panel === null ? null : beside ? (
        <aside
          inert={wanted === null}
          aria-label={shownMember?.name}
          className="flex min-h-0 min-w-0 shrink-0 justify-end overflow-clip border-s border-border/60 [[data-panel-animations=true]_&]:transition-[width] [[data-panel-animations=true]_&]:duration-(--panel-animation-duration) [[data-panel-animations=true]_&]:ease-out [[data-panel-animations=true]_&]:starting:w-0!"
          style={{ width: wanted === null ? 0 : MEMBER_PANEL_WIDTH }}
        >
          {/* It keeps its full width, so sliding uncovers it instead of rewrapping its text. */}
          <div className="flex min-h-0 shrink-0 flex-col" style={{ width: MEMBER_PANEL_WIDTH - 1 }}>
            {panel}
          </div>
        </aside>
      ) : (
        <RightPanelSheet
          animationDurationMs={durationMs}
          open={wanted !== null}
          onClose={closePanel}
        >
          {panel}
        </RightPanelSheet>
      )}
    </div>
  );
}

/**
 * One live swarm: what it is after and how far it is, everything its members say, who they are, and
 * the whole of it in motion. The owner writes to it from the same place on every tab.
 */
export function LiveSwarmPage({
  swarmId,
  environmentId,
  hue,
  narrow,
  width,
  workspaceRoot,
  pickedHandle,
  onPickMember,
  onBack,
  onNew,
  onRemoved,
}: {
  readonly swarmId: LiveSwarmId;
  readonly environmentId: EnvironmentId;
  /** The master's color, which the bars and marks of the page take on. */
  readonly hue: number;
  readonly narrow: boolean;
  readonly width: number;
  readonly workspaceRoot: string | undefined;
  readonly pickedHandle: string | null;
  readonly onPickMember: (handle: string | null) => void;
  readonly onBack: () => void;
  readonly onNew: () => void;
  readonly onRemoved: () => void;
}) {
  const query = useEnvironmentQuery(
    serverEnvironment.liveSwarm({ environmentId, input: { swarmId } }),
  );
  const kept = useKeepsLiveSwarm(environmentId, swarmId);
  if (query.error !== null && !kept) {
    return (
      <EmptyFrame narrow={narrow} onBack={onBack}>
        <p className="max-w-80 text-sm leading-6 text-pretty text-muted-foreground">
          <T>This swarm was deleted. The files its members changed stay as they are.</T>
        </p>
        <Button size="sm-touch" variant="outline" onClick={onNew}>
          <T>New swarm</T>
        </Button>
      </EmptyFrame>
    );
  }
  if (query.data === null) {
    return (
      <EmptyFrame narrow={narrow} onBack={onBack}>
        {query.error === null ? (
          <Spinner size="sm" />
        ) : (
          <>
            <p
              role="alert"
              className="max-w-96 text-sm leading-6 wrap-anywhere text-error-foreground"
            >
              {query.error}
            </p>
            <Button size="sm-touch" variant="outline" onClick={query.refresh}>
              <T>Try again</T>
            </Button>
          </>
        )}
      </EmptyFrame>
    );
  }
  return (
    <div style={botToneStyle(hue)} className="bot-tone flex min-h-0 min-w-0 flex-1">
      <LoadedSwarm
        view={query.data}
        environmentId={environmentId}
        narrow={narrow}
        width={width}
        workspaceRoot={workspaceRoot}
        pickedHandle={pickedHandle}
        onPickMember={onPickMember}
        onBack={onBack}
        onRemoved={onRemoved}
      />
    </div>
  );
}
