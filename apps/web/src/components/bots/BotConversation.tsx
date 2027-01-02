import type { Bot, BotRoutine, BotTask, EnvironmentId } from "@stego-dev/contracts";
import { part, plural, useGT } from "gt-react";
import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { observeResize } from "~/lib/observeResize";
import { countRepliesSince, newestReplyAt } from "~/state/botReplies";
import { openBotRequests, type BotActivity } from "~/state/bots";
import { useBotLiveSwarms } from "~/state/liveSwarms";
import { ScrollToEndButton } from "../chat/TimelineOverlays";
import { LiveSwarmCard } from "../swarm/LiveSwarmCard";
import {
  groupByDay,
  partsAtWork,
  wasTakenBack,
  withSwarms,
  type BotConversationModel,
} from "./BotConversation.logic";
import { DayHeading, enableMotionAfterPaint } from "./BotMessage";
import { BotJoinedMessages, BotOwnerMessage, type BotMessageHandlers } from "./BotOwnerMessage";
import { BotTaskFiles } from "./BotFiles";
import { BotReview, BotTurn, type BotTurnHandlers } from "./BotTurn";

const PINNED_THRESHOLD_PX = 80;
const SHOWN_AT_FIRST = 30;
const SHOW_OLDER_WITHIN_PX = 900;
const SMOOTH_FOLLOW_MS = 700;
const BROWSING_LINGER_MS = 900;

// Where the reader left each bot: null rows mean pinned to the newest message. The row they were
// reading is remembered by id, so newer messages and older pages never move it.
type ConversationMemory = {
  readonly anchor: { readonly taskId: string; readonly offset: number } | null;
  readonly shown: number;
  readonly leftEnd: LeftEnd | null;
  readonly centeredTaskId: string | null;
};
const memoryByConversation = new Map<string, ConversationMemory>();

/** What the conversation was when its reader scrolled away from the end. */
type LeftEnd = {
  /** Rows shown are counted from here, so what arrives later never pushes the oldest one out. */
  readonly items: number;
  readonly repliedAt: string;
};

export type BotConversationHandle = {
  readonly scrollToEnd: () => void;
  /** Brings a row that is already on the page into view and marks it. */
  readonly showTask: (taskId: string) => void;
};

function prefersReducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function moveToEnd(node: HTMLElement, smoothUntil: number) {
  node.scrollTo({
    top: node.scrollHeight,
    behavior: performance.now() < smoothUntil ? "smooth" : "instant",
  });
}

/** Marks the row a link jumped to, long enough to find it and then gone. */
function pointOut(row: HTMLElement) {
  const tint = "color-mix(in srgb, var(--primary) 14%, transparent)";
  row.animate(
    [
      { backgroundColor: tint, boxShadow: `0 0 0 0.625rem ${tint}` },
      { backgroundColor: tint, boxShadow: `0 0 0 0.625rem ${tint}`, offset: 0.45 },
      { backgroundColor: "transparent", boxShadow: "0 0 0 0.625rem transparent" },
    ],
    { duration: 1_800, easing: "ease-out" },
  );
}

function isAtEnd(node: HTMLElement): boolean {
  return node.scrollHeight - node.scrollTop - node.clientHeight < PINNED_THRESHOLD_PX;
}

/** Whether most of the row, or a screenful of a tall one, can be read already. */
function isInView(node: HTMLElement, row: HTMLElement): boolean {
  const view = node.getBoundingClientRect();
  const rect = row.getBoundingClientRect();
  const seen = Math.min(view.bottom, rect.bottom) - Math.max(view.top, rect.top);
  return seen >= Math.min(rect.height, view.height) / 2;
}

function firstVisibleRow(node: HTMLElement): { taskId: string; offset: number } | null {
  const top = node.getBoundingClientRect().top;
  for (const row of node.querySelectorAll<HTMLElement>("[data-bot-task-id]")) {
    const rect = row.getBoundingClientRect();
    if (rect.bottom <= top) continue;
    const taskId = row.dataset.botTaskId;
    return taskId === undefined ? null : { taskId, offset: rect.top - top };
  }
  return null;
}

/** What was said, with each of the bot's live swarms where it began. */
function useItemsWithSwarms(
  conversation: BotConversationModel,
  environmentId: EnvironmentId,
  botId: string,
) {
  const swarms = useBotLiveSwarms(environmentId, botId);
  return withSwarms(conversation.items, swarms.toReversed());
}

export function BotConversation({
  bot,
  conversation,
  tasks,
  environmentId,
  activity,
  roster = [],
  allTasks = [],
  routines = [],
  selectedTaskId = null,
  canReply = false,
  ref,
  children,
  onReply,
  onRetry,
  onStop,
  stoppingTaskId = null,
  onViewWork,
  onOpenSwarm,
  renderPlan,
  renderLearned,
  onOpenRoutine,
  ...messageHandlers
}: {
  readonly bot: Bot;
  readonly conversation: BotConversationModel;
  readonly tasks: ReadonlyArray<BotTask>;
  readonly environmentId: EnvironmentId;
  readonly activity?: BotActivity | undefined;
  /** The environment's full roster and task snapshot, for naming who a delegated line came from. */
  readonly roster?: ReadonlyArray<Bot>;
  readonly allTasks?: ReadonlyArray<BotTask>;
  /** Those of every bot: a turn can set one up for a bot it leads. */
  readonly routines?: ReadonlyArray<BotRoutine>;
  readonly selectedTaskId?: string | null;
  readonly canReply?: boolean;
  readonly stoppingTaskId?: string | null;
  readonly onOpenSwarm?: ((swarmId: string, member?: string) => void) | undefined;
  readonly ref?: Ref<BotConversationHandle>;
  /** Shown above the first message, once the whole history is on screen. */
  readonly children?: ReactNode;
} & BotTurnHandlers &
  Omit<BotMessageHandlers, "onViewWork">) {
  const gt = useGT();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const conversationKey = JSON.stringify([environmentId, bot.id]);
  const [remembered] = useState(() => memoryByConversation.get(conversationKey) ?? null);
  const [shown, setShown] = useState(remembered?.shown ?? SHOWN_AT_FIRST);
  const [leftEnd, setLeftEnd] = useState(remembered?.leftEnd ?? null);
  // Opens at the newest message unless the reader had scrolled away from it.
  const pinnedRef = useRef(remembered === null || remembered.anchor === null);
  const smoothUntilRef = useRef(0);
  const topRef = useRef(0);
  const keepFromEndRef = useRef<number | null>(null);
  const centeredTaskRef = useRef(remembered?.centeredTaskId ?? null);
  const browsingTimerRef = useRef<number | undefined>(undefined);

  const items = useItemsWithSwarms(conversation, environmentId, bot.id);
  const selectedIndex =
    selectedTaskId === null
      ? -1
      : items.findIndex(
          (item) =>
            item.type === "exchange" &&
            (item.exchange.task?.id === selectedTaskId ||
              item.exchange.reviews.some((review) => review.id === selectedTaskId)),
        );
  const firstShown = Math.max(
    0,
    Math.min(
      (leftEnd?.items ?? items.length) - shown,
      selectedIndex === -1 ? Infinity : selectedIndex - 5,
    ),
  );
  const visibleItems = items.slice(firstShown);
  const newest = items.findLast(
    (item) =>
      item.type === "exchange" && item.exchange.task !== null && !wasTakenBack(item.exchange.task),
  );
  const newestKey = newest?.type === "exchange" ? newest.exchange.key : null;
  const waitingOnOwner = new Set(
    openBotRequests(tasks)
      .filter((task) => task.status === "done" && task.outcome === "needs_input")
      .map((task) => task.id),
  );
  const newReplies = leftEnd === null ? 0 : countRepliesSince(tasks, leftEnd.repliedAt);

  /** Follows the end, or stays where the reader is. Either way the rows on the page stay. */
  const setPinned = (pinned: boolean): LeftEnd | null => {
    pinnedRef.current = pinned;
    if (pinned === (leftEnd === null)) return leftEnd;
    const next = pinned ? null : { items: items.length, repliedAt: newestReplyAt(tasks) };
    if (pinned) setShown(Math.max(SHOWN_AT_FIRST, items.length - firstShown));
    setLeftEnd(next);
    return next;
  };

  const scrollToEnd = () => {
    if (!prefersReducedMotion()) smoothUntilRef.current = performance.now() + SMOOTH_FOLLOW_MS;
    setPinned(true);
    if (scrollRef.current !== null) moveToEnd(scrollRef.current, smoothUntilRef.current);
  };
  const showTask = useStableCallback((taskId: string) => {
    const node = scrollRef.current;
    // A review has no row of its own; it hangs under the work it checked.
    const reviewed = items.find(
      (item) =>
        item.type === "exchange" && item.exchange.reviews.some((review) => review.id === taskId),
    );
    const rowId = reviewed?.type === "exchange" ? (reviewed.exchange.task?.id ?? taskId) : taskId;
    const row = node?.querySelector(`[data-bot-task-id="${CSS.escape(rowId)}"]`);
    if (node === null || !(row instanceof HTMLElement)) return;
    if (!isInView(node, row)) {
      smoothUntilRef.current = 0;
      row.scrollIntoView({ block: "center" });
      // A short conversation has nowhere to scroll, and then the reader is still at its end.
      setPinned(isAtEnd(node));
    }
    pointOut(row);
    centeredTaskRef.current = taskId;
  });
  useImperativeHandle(ref, () => ({ scrollToEnd, showTask }));

  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- restores and records the DOM scroll position, which lives outside React
  useLayoutEffect(() => {
    const node = scrollRef.current;
    if (node === null) return;
    const anchor = remembered?.anchor ?? null;
    const row =
      anchor === null
        ? null
        : node.querySelector(`[data-bot-task-id="${CSS.escape(anchor.taskId)}"]`);
    if (anchor === null || row === null) node.scrollTop = node.scrollHeight;
    else {
      const top = node.getBoundingClientRect().top;
      node.scrollTop += row.getBoundingClientRect().top - top - anchor.offset;
    }
  }, [remembered]);

  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- keeps the reader's place when older messages are added above it
  useLayoutEffect(() => {
    const node = scrollRef.current;
    const fromEnd = keepFromEndRef.current;
    keepFromEndRef.current = null;
    if (node === null || fromEnd === null) return;
    node.scrollTop = node.scrollHeight - fromEnd;
  }, [
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- The count of shown rows is what grows the content above the reader.
    firstShown,
  ]);

  // A reader at the end follows new text; one who scrolled away keeps their place.
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- keeps the DOM scroll position in step with streamed content growth
  useEffect(() => {
    const node = scrollRef.current;
    const content = contentRef.current;
    if (node === null || content === null) return;
    return observeResize([content, node], () => {
      if (pinnedRef.current) moveToEnd(node, smoothUntilRef.current);
    });
  }, []);

  // The URL-selected row centers itself once per selection; coming back with the same task still
  // selected leaves the restored reading position untouched.
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- scrolls the DOM row named by the URL into view once per selection
  useEffect(() => {
    if (selectedTaskId === null || centeredTaskRef.current === selectedTaskId) return;
    showTask(selectedTaskId);
  }, [selectedTaskId, showTask]);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={(node) => {
          scrollRef.current = node;
          return node === null ? undefined : enableMotionAfterPaint(node);
        }}
        className="composer-scroll-fade scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-3 sm:px-5 [overflow-anchor:none]"
        onScroll={(event) => {
          const node = event.currentTarget;
          const pinned = isAtEnd(node);
          const movedUp = node.scrollTop < topRef.current;
          topRef.current = node.scrollTop;
          // Following the end, the view is briefly short of it. Only the reader moves it up.
          if (!pinned && pinnedRef.current && !movedUp) return;
          if (!pinned) {
            node.dataset.browsing = "";
            window.clearTimeout(browsingTimerRef.current);
            browsingTimerRef.current = window.setTimeout(() => {
              delete node.dataset.browsing;
            }, BROWSING_LINGER_MS);
          }
          const left = setPinned(pinned);
          let rows = shown;
          if (firstShown > 0 && node.scrollTop < SHOW_OLDER_WITHIN_PX) {
            keepFromEndRef.current = node.scrollHeight - node.scrollTop;
            rows = (left?.items ?? items.length) - firstShown + SHOWN_AT_FIRST;
            setShown(rows);
          }
          memoryByConversation.set(conversationKey, {
            anchor: pinned ? null : firstVisibleRow(node),
            shown: rows,
            leftEnd: left,
            centeredTaskId: centeredTaskRef.current,
          });
        }}
      >
        <div
          ref={contentRef}
          // A reply's actions hang below it, into the gap and into the room above the composer.
          className="@container/conversation mx-auto flex w-full max-w-(--chat-content-max-width) flex-col gap-9 pt-4 pb-14"
        >
          {firstShown === 0 ? children : null}
          {groupByDay(visibleItems).map((day) => (
            <section key={day.key} className="flex min-w-0 flex-col gap-9">
              <DayHeading at={day.at} />
              {day.items.map((item) => {
                if (item.type === "swarm") {
                  return (
                    <LiveSwarmCard
                      key={item.swarm.id}
                      bot={bot}
                      swarm={item.swarm}
                      environmentId={environmentId}
                      onOpen={(swarmId, member) => onOpenSwarm?.(swarmId, member)}
                    />
                  );
                }
                if (item.type === "orphan-review") {
                  return (
                    <BotReview
                      key={item.review.id}
                      review={item.review}
                      botName={bot.name}
                      environmentId={environmentId}
                      renderPlan={renderPlan}
                    />
                  );
                }
                const { exchange } = item;
                const { task } = exchange;
                const routine = routines.find(({ id }) => id === task?.routineId);
                const newestTurn = exchange.key === newestKey;
                return (
                  <div
                    key={exchange.key}
                    data-bot-task-id={task?.id}
                    className="relative flex min-w-0 flex-col gap-3 rounded-xl"
                  >
                    <BotOwnerMessage
                      exchange={exchange}
                      environmentId={environmentId}
                      roster={roster}
                      allTasks={allTasks}
                      routine={routine}
                      onOpenRoutine={onOpenRoutine}
                      onViewWork={onViewWork}
                      {...messageHandlers}
                    />
                    <BotJoinedMessages
                      joined={exchange.joined}
                      environmentId={environmentId}
                      roster={roster}
                      allTasks={allTasks}
                    />
                    {task === null || wasTakenBack(task) ? null : (
                      <BotTaskFiles environmentId={environmentId} threadId={task.threadId}>
                        <BotTurn
                          bot={bot}
                          exchange={exchange}
                          task={task}
                          environmentId={environmentId}
                          activity={newestTurn ? activity : undefined}
                          waitingOnOwner={waitingOnOwner.has(task.id)}
                          routines={routines.filter(
                            ({ changedInTaskId }) => changedInTaskId === task.id,
                          )}
                          roster={roster}
                          allTasks={allTasks}
                          partsAtWork={partsAtWork(bot, task, allTasks)}
                          onReply={canReply ? onReply : undefined}
                          // What a teammate asked for is not the owner's to repeat as their own words.
                          onRetry={
                            newestTurn &&
                            (task.attachments?.length ?? 0) === 0 &&
                            task.delegatedByTaskId === undefined &&
                            task.reportForTaskId === undefined &&
                            (task.routineId === undefined || routine !== undefined)
                              ? onRetry
                              : undefined
                          }
                          onStop={onStop}
                          stopping={stoppingTaskId === task.id}
                          onViewWork={onViewWork}
                          renderPlan={renderPlan}
                          renderLearned={renderLearned}
                          onOpenRoutine={onOpenRoutine}
                        />
                      </BotTaskFiles>
                    )}
                  </div>
                );
              })}
            </section>
          ))}
        </div>
      </div>
      {leftEnd === null ? null : (
        <ScrollToEndButton
          bottom={0}
          summary={
            newReplies === 0
              ? null
              : gt`${plural(
                  { count: newReplies },
                  {
                    one: part`${{ count: newReplies }} new reply`,
                    other: part`${{ count: newReplies }} new replies`,
                  },
                )}`
          }
          onScrollToEnd={scrollToEnd}
        />
      )}
    </div>
  );
}
