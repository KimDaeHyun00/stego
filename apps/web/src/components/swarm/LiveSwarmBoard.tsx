import {
  LIVE_SWARM_OWNER,
  type LiveSwarmId,
  type LiveSwarmPost,
  type LiveSwarmTask,
} from "@stego-dev/contracts";
import { part, plural, T, useGT } from "gt-react";
import { MessagesSquareIcon, SearchIcon, UsersRoundIcon, XIcon } from "lucide-react";
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { DayHeading, enableMotionAfterPaint } from "../bots/BotMessage";
import { ScrollToEndButton } from "../chat/TimelineOverlays";
import { Segmented } from "../Segmented";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import {
  goesOn,
  NO_BOARD_SEARCH,
  searchBoard,
  type BoardFilter,
  type BoardSearch,
} from "./liveSwarm.logic";
import { PersonFace } from "./LiveSwarmPeople";
import { BoardPost } from "./LiveSwarmPost";
import { readSeenPost, rememberSeenPost } from "./swarmSeen";
import { useLiveSwarmWords } from "./useLiveSwarmWords";
import { useSwarmPeople, type SwarmPeople } from "./useSwarmPeople";

const SHOWN_AT_FIRST = 60;
const SHOW_OLDER_WITHIN_PX = 900;
const PINNED_THRESHOLD_PX = 80;
const SMOOTH_FOLLOW_MS = 700;

export type LiveSwarmBoardHandle = {
  /** Brings a post into view and marks it, whatever is being searched for. */
  readonly showPost: (seq: number) => void;
  readonly scrollToEnd: () => void;
};

function NewDivider() {
  return (
    <div className="flex items-center gap-3 px-2 text-2xs font-medium text-info-foreground">
      <span aria-hidden className="h-px flex-1 bg-info/30" />
      <T context="divider above posts that arrived since the last visit">New</T>
      <span aria-hidden className="h-px flex-1 bg-info/30" />
    </div>
  );
}

/** Marks the post a link jumped to, long enough to find it and then gone. */
function pointOut(row: HTMLElement) {
  row.animate(
    [
      { backgroundColor: "color-mix(in srgb, var(--primary) 14%, transparent)" },
      {
        backgroundColor: "color-mix(in srgb, var(--primary) 14%, transparent)",
        offset: 0.45,
      },
      { backgroundColor: "transparent" },
    ],
    { duration: 1_800, easing: "ease-out" },
  );
}

const isAtEnd = (node: HTMLElement) =>
  node.scrollHeight - node.scrollTop - node.clientHeight < PINNED_THRESHOLD_PX;

const localDay = (at: string) => new Date(at).toDateString();

/** Whose posts are shown, as a face that is easy to spot while the board is cut down to them. */
function PersonFilter({
  handle,
  people,
  onChange,
}: {
  readonly handle: string | null;
  readonly people: SwarmPeople;
  readonly onChange: (handle: string | null) => void;
}) {
  const gt = useGT();
  if (handle !== null) {
    return (
      <Button size="sm" variant="secondary" onClick={() => onChange(null)}>
        <PersonFace handle={handle} people={people} className="size-4.5" />
        <span className="max-w-32 truncate">{people.nameOf(handle)}</span>
        <XIcon aria-hidden />
        <span className="sr-only">{gt`Show everyone's posts`}</span>
      </Button>
    );
  }
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button size="icon-sm" variant="outline" aria-label={gt`Show the posts of one member`} />
        }
      >
        <UsersRoundIcon aria-hidden />
      </MenuTrigger>
      <MenuPopup align="end">
        {people.members.map((person) => (
          <MenuItem key={person.handle} onClick={() => onChange(person.handle)}>
            <PersonFace handle={person.handle} people={people} className="size-5" />
            <span className="min-w-0 truncate">{person.name}</span>
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}

/**
 * Everything the swarm said to each other, newest at the bottom, as in any chat. It takes only what
 * changes with a post, so that it stays still while members work.
 */
export function LiveSwarmBoard({
  swarmId,
  posts,
  tasks,
  peopleKey,
  unreadKey,
  questionSeq,
  canReply,
  search,
  onSearch,
  onOpenPerson,
  onReply,
  ref,
}: {
  readonly swarmId: LiveSwarmId;
  readonly posts: ReadonlyArray<LiveSwarmPost>;
  readonly tasks: ReadonlyArray<LiveSwarmTask>;
  readonly peopleKey: string;
  /** For each post still on its way, whom it has not reached, as one string. */
  readonly unreadKey: string;
  readonly questionSeq: number | null;
  readonly canReply: boolean;
  readonly search: BoardSearch;
  readonly onSearch: (search: BoardSearch) => void;
  readonly onOpenPerson: (handle: string) => void;
  readonly onReply: (handle: string) => void;
  readonly ref?: Ref<LiveSwarmBoardHandle>;
}) {
  const gt = useGT();
  const words = useLiveSwarmWords();
  const people = useSwarmPeople(peopleKey);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const pinnedRef = useRef(true);
  const smoothUntilRef = useRef(0);
  const keepFromEndRef = useRef<number | null>(null);
  const wantedRef = useRef<number | null>(null);
  const [shown, setShown] = useState(SHOWN_AT_FIRST);
  const [seenBefore] = useState(() => readSeenPost(swarmId));
  /** The newest post when the reader scrolled away from the end. */
  const [leftAt, setLeftAt] = useState<number | null>(null);

  const newestSeq = posts.at(-1)?.seq ?? 0;
  const found = searchBoard(posts, search, people.nameOf);
  const searching = found !== posts;
  const firstShown = Math.max(0, found.length - shown);
  const visible = found.slice(firstShown);
  const unread = new Map(
    JSON.parse(unreadKey) as ReadonlyArray<readonly [number, ReadonlyArray<string>]>,
  );
  const titles = new Map(tasks.map((task) => [task.id, task.title]));
  const firstNew =
    searching || seenBefore === 0
      ? undefined
      : posts.find((post) => post.seq > seenBefore && post.from !== LIVE_SWARM_OWNER)?.seq;
  const missed = leftAt === null ? 0 : newestSeq - leftAt;

  const setPinned = (pinned: boolean) => {
    pinnedRef.current = pinned;
    if (pinned) rememberSeenPost(swarmId, newestSeq);
    if (pinned !== (leftAt === null)) setLeftAt(pinned ? null : newestSeq);
  };
  const scrollToEnd = () => {
    const node = scrollRef.current;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    smoothUntilRef.current = still ? 0 : performance.now() + SMOOTH_FOLLOW_MS;
    setPinned(true);
    node?.scrollTo({ top: node.scrollHeight, behavior: still ? "instant" : "smooth" });
  };
  const jump = useStableCallback((seq: number) => {
    const node = scrollRef.current;
    const row = node?.querySelector<HTMLElement>(`[data-post-seq="${seq}"]`);
    if (node === null || row == null) return false;
    smoothUntilRef.current = 0;
    row.scrollIntoView({ block: "center" });
    setPinned(isAtEnd(node));
    pointOut(row);
    return true;
  });
  const showPost = useStableCallback((seq: number) => {
    if (jump(seq)) return;
    const index = posts.findIndex((post) => post.seq === seq);
    if (index === -1) return;
    // It is outside of what is shown: widen that, and jump once it is there.
    wantedRef.current = seq;
    onSearch(NO_BOARD_SEARCH);
    setShown(Math.max(shown, posts.length - index + 12));
  });
  useImperativeHandle(ref, () => ({ showPost, scrollToEnd }));

  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- keeps the reader's place when older posts are added above it, and jumps to a post that was just added
  useLayoutEffect(() => {
    const node = scrollRef.current;
    const wanted = wantedRef.current;
    const fromEnd = keepFromEndRef.current;
    wantedRef.current = null;
    keepFromEndRef.current = null;
    if (node === null) return;
    if (wanted !== null) jump(wanted);
    else if (fromEnd !== null) node.scrollTop = node.scrollHeight - fromEnd;
  }, [
    jump,
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- More rows are what the jump and the reader's place wait for.
    firstShown,
    // Leaving a search brings the wanted post back.
    found.length,
  ]);

  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- a reader at the end follows new posts, which only the scroller can do
  useEffect(() => {
    const node = scrollRef.current;
    const content = contentRef.current;
    if (node === null || content === null) return;
    return observeResize([content, node], () => {
      if (!pinnedRef.current) return;
      node.scrollTo({
        top: node.scrollHeight,
        behavior: performance.now() < smoothUntilRef.current ? "smooth" : "instant",
      });
    });
  }, []);

  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- writes down in browser storage how far the board was read
  useEffect(() => {
    if (pinnedRef.current && document.visibilityState === "visible")
      rememberSeenPost(swarmId, newestSeq);
  }, [swarmId, newestSeq]);

  const setFilter = (filter: BoardFilter) => onSearch({ ...search, filter });

  return (
    <div className="@container relative flex min-h-0 flex-1 flex-col">
      <div className="mx-auto flex w-full max-w-3xl shrink-0 flex-wrap items-center gap-2 px-4 pt-3 pb-2 sm:px-6">
        <InputGroup className="min-w-40 flex-1">
          <InputGroupAddon>
            <SearchIcon aria-hidden />
          </InputGroupAddon>
          <InputGroupInput
            type="search"
            size="sm"
            value={search.query}
            onChange={(event) => onSearch({ ...search, query: event.target.value })}
            placeholder={gt`Search the board`}
            aria-label={gt`Search the board`}
          />
        </InputGroup>
        <Segmented
          size="sm"
          label={gt`Which posts to show`}
          value={search.filter}
          onChange={setFilter}
          options={[
            { value: "all", label: <T context="filter: every post">All</T> },
            { value: "owner", label: <T context="filter: posts to or from the reader">For me</T> },
            { value: "questions", label: <T context="filter">Questions</T> },
            { value: "reports", label: <T context="filter">Reports</T> },
          ]}
        />
        <PersonFilter
          handle={search.handle}
          people={people}
          onChange={(handle) => onSearch({ ...search, handle })}
        />
      </div>
      <div
        ref={(node) => {
          scrollRef.current = node;
          return node === null ? undefined : enableMotionAfterPaint(node);
        }}
        className="composer-scroll-fade scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto overscroll-y-contain [overflow-anchor:none]"
        onWheel={(event) => {
          if (event.deltaY < 0) smoothUntilRef.current = 0;
        }}
        onScroll={(event) => {
          const node = event.currentTarget;
          const pinned = isAtEnd(node);
          if (!pinned && pinnedRef.current && performance.now() < smoothUntilRef.current) return;
          setPinned(pinned);
          if (firstShown > 0 && node.scrollTop < SHOW_OLDER_WITHIN_PX) {
            keepFromEndRef.current = node.scrollHeight - node.scrollTop;
            setShown(found.length - firstShown + SHOWN_AT_FIRST);
          }
        }}
      >
        <div
          ref={contentRef}
          className="mx-auto flex min-h-full w-full max-w-3xl min-w-0 flex-col justify-end px-2 pt-2 pb-10 sm:px-4"
        >
          {visible.length === 0 ? (
            <Empty size="compact">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  {searching ? <SearchIcon /> : <MessagesSquareIcon />}
                </EmptyMedia>
                <EmptyTitle>
                  {searching ? <T>No post fits that</T> : <T>Nothing on the board yet</T>}
                </EmptyTitle>
                <EmptyDescription>
                  {searching ? (
                    <Button
                      size="sm-touch"
                      variant="outline"
                      className="mt-3"
                      onClick={() => onSearch(NO_BOARD_SEARCH)}
                    >
                      <T>Show the whole board</T>
                    </Button>
                  ) : (
                    <T>What the team writes to each other appears here as it happens.</T>
                  )}
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            visible.map((post, index) => {
              const before = visible[index - 1];
              const newDay =
                before === undefined || localDay(before.createdAt) !== localDay(post.createdAt);
              const follows = !newDay && post.seq !== firstNew && goesOn(post, before);
              return (
                <div
                  key={post.seq}
                  className={cn("flex min-w-0 flex-col gap-3", index > 0 && !follows && "pt-3")}
                >
                  {newDay ? <DayHeading at={post.createdAt} /> : null}
                  {post.seq === firstNew ? <NewDivider /> : null}
                  <BoardPost
                    post={post}
                    follows={follows}
                    people={people}
                    words={words}
                    taskTitle={post.taskId === null ? null : (titles.get(post.taskId) ?? null)}
                    unread={unread.get(post.seq)?.map(people.nameOf).join(", ") ?? null}
                    open={post.seq === questionSeq}
                    canReply={canReply}
                    onOpenPerson={onOpenPerson}
                    onOpenPost={showPost}
                    onReply={onReply}
                  />
                </div>
              );
            })
          )}
        </div>
      </div>
      {leftAt === null ? null : (
        <ScrollToEndButton
          bottom={0}
          summary={
            missed <= 0
              ? null
              : gt`${plural(
                  { count: missed },
                  {
                    one: part`${{ count: missed }} new post`,
                    other: part`${{ count: missed }} new posts`,
                  },
                )}`
          }
          onScrollToEnd={scrollToEnd}
        />
      )}
    </div>
  );
}
