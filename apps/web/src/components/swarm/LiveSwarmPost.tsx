import {
  LIVE_SWARM_OWNER,
  type LiveSwarmPost as Post,
  type LiveSwarmPostKind,
} from "@stego-dev/contracts";
import { T, useGT } from "gt-react";
import { ClipboardCheckIcon, ReplyIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { useCopyMessageMenu } from "~/hooks/useCopyMessageMenu";
import { openMessageMenu } from "~/contextMenuActions";
import { cn } from "~/lib/utils";
import { BotAvatar } from "../bots/BotAvatar";
import {
  arriveClassName,
  botToneStyle,
  MessageAction,
  MessageActions,
  MessageTime,
} from "../bots/BotMessage";
import ChatMarkdown from "../ChatMarkdown";
import { DotMatrix } from "../DotMatrix";
import type { DotMatrixMark } from "../dotMatrix.logic";
import { Badge } from "../ui/badge";
import { Button, InlineButton } from "../ui/button";
import { boardText } from "./liveSwarm.logic";
import { OwnerFace, PersonFace } from "./LiveSwarmPeople";
import type { LiveSwarmWords } from "./useLiveSwarmWords";
import type { SwarmPeople } from "./useSwarmPeople";

const LONG_POST_LENGTH = 700;
const LONG_POST_LINES = 12;

const chipClassName =
  "inline-flex h-5 max-w-full items-center gap-1 rounded-full bg-foreground/6 ps-0.5 pe-1.5 align-bottom font-medium text-foreground";

/** Someone a post names. Pressing it opens them. */
function PersonChip({
  handle,
  label,
  people,
  onOpen,
}: {
  readonly handle: string;
  readonly label: string;
  readonly people: SwarmPeople;
  readonly onOpen: (handle: string) => void;
}) {
  const person = people.find(handle);
  if (person === undefined) {
    const owner = handle === LIVE_SWARM_OWNER;
    return (
      <span className={cn(chipClassName, owner ? "bg-info/10 text-info-foreground" : "ps-1.5")}>
        {owner ? <OwnerFace className="size-4" /> : null}
        <span className="truncate">{label}</span>
      </span>
    );
  }
  return (
    <button
      type="button"
      onClick={() => onOpen(handle)}
      className={cn(
        chipClassName,
        "cursor-pointer outline-hidden transition-colors duration-150 hover:bg-foreground/11 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none",
      )}
    >
      <BotAvatar hue={person.hue} still className="size-4" />
      <span className="truncate">{label}</span>
    </button>
  );
}

/** What a post says. A long one folds, so that a brief never pushes the talk out of view. */
export function PostText({
  post,
  people,
  onOpenPerson,
  onOpenPost,
  fold = true,
}: {
  readonly post: Pick<Post, "body" | "refs">;
  readonly people: SwarmPeople;
  readonly onOpenPerson: (handle: string) => void;
  readonly onOpenPost: (seq: number) => void;
  readonly fold?: boolean;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const { markdown, mentions } = boardText(post, people.known);
  const long =
    fold &&
    (post.body.length > LONG_POST_LENGTH ||
      post.body.split("\n", LONG_POST_LINES + 1).length > LONG_POST_LINES);
  return (
    <div className="min-w-0">
      <div
        dir="auto"
        className={cn(
          "min-w-0 text-sm leading-relaxed text-foreground",
          long && !open && "max-h-52 overflow-hidden mask-b-from-70%",
        )}
      >
        <ChatMarkdown
          text={markdown}
          cwd={undefined}
          lineBreaks
          renderContextReference={({ contextId, kind, label }) => {
            const target = mentions[Number(contextId)];
            if (target === undefined) return label;
            return kind === "swarm-post" ? (
              <InlineButton tone="muted" onClick={() => onOpenPost(Number(target))}>
                {label}
              </InlineButton>
            ) : (
              <PersonChip
                handle={target}
                label={label.replace(/^@/u, "")}
                people={people}
                onOpen={onOpenPerson}
              />
            );
          }}
        />
      </div>
      {long ? (
        <span className="mt-1 block text-xs">
          <InlineButton tone="muted" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? gt`Show less` : gt`Show more`}
          </InlineButton>
        </span>
      ) : null}
    </div>
  );
}

const badgeTones: Partial<Record<LiveSwarmPostKind, "info" | "success" | "outline">> = {
  goal: "outline",
  brief: "outline",
  question: "info",
  report: "outline",
  done: "success",
};

function PostKind({
  kind,
  words,
}: {
  readonly kind: LiveSwarmPostKind;
  readonly words: LiveSwarmWords;
}) {
  const tone = badgeTones[kind];
  const label = words.kind(kind);
  return tone === undefined || label === null ? null : (
    <Badge size="sm" variant={tone}>
      {label}
    </Badge>
  );
}

const noticeMarks: Record<NonNullable<Post["notice"]>["type"], DotMatrixMark> = {
  turn_failed: "failed",
  out_of_quota: "scheduled",
  interrupted: "stopped",
  retired: "cancelled",
  model_changed: "connecting",
  same_file: "problem",
  unblocked: "done",
  stalled: "problem",
  in_circles: "problem",
  paused_in_circles: "paused",
};

/** What the server noted by itself: a line between the posts, since nobody said it. */
function NoticeRow({
  post,
  people,
  words,
}: {
  readonly post: Post;
  readonly people: SwarmPeople;
  readonly words: LiveSwarmWords;
}) {
  const detail = post.notice?.type === "turn_failed" ? post.notice.detail : null;
  return (
    <div
      data-post-seq={post.seq}
      className={cn(
        "flex min-w-0 items-start justify-center gap-2 rounded-lg px-2 py-0.5 text-xs leading-4.5 text-muted-foreground starting:translate-y-2",
        arriveClassName,
      )}
    >
      {post.notice === undefined ? null : <DotMatrix mark={noticeMarks[post.notice.type]} />}
      <span className="min-w-0 text-pretty wrap-anywhere">
        {words.notice(post, people)}
        {detail === null || detail === "" ? null : (
          <span className="line-clamp-2 text-2xs">{detail}</span>
        )}
      </span>
      <MessageTime at={post.createdAt} className="leading-4.5" />
    </div>
  );
}

/** One post on the board. `follows` leaves the face out: the same person just goes on. */
export function BoardPost({
  post,
  follows,
  people,
  words,
  taskTitle,
  unread,
  open,
  canReply,
  onOpenPerson,
  onOpenPost,
  onReply,
}: {
  readonly post: Post;
  readonly follows: boolean;
  readonly people: SwarmPeople;
  readonly words: LiveSwarmWords;
  readonly taskTitle: string | null;
  /** The names it has not reached yet, once that is worth a word. */
  readonly unread: string | null;
  /** The question the owner has not answered yet. */
  readonly open: boolean;
  readonly canReply: boolean;
  readonly onOpenPerson: (handle: string) => void;
  readonly onOpenPost: (seq: number) => void;
  readonly onReply: (handle: string) => void;
}) {
  const gt = useGT();
  const copyMenu = useCopyMessageMenu();
  if (post.kind === "notice" || post.from === null)
    return <NoticeRow post={post} people={people} words={words} />;
  const { from } = post;
  const person = people.find(from);
  const name = people.nameOf(from);
  return (
    <article
      data-post-seq={post.seq}
      aria-label={gt`Post ${{ number: post.seq }} by ${{ name }}`}
      style={person === undefined ? undefined : botToneStyle(person.hue)}
      onContextMenu={(event) => openMessageMenu(event, copyMenu(post.body))}
      className={cn(
        "bot-tone group/message relative grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-3 rounded-xl px-2 py-1 starting:translate-y-3",
        open && "bg-info/6",
        arriveClassName,
      )}
    >
      <span className="flex w-7 justify-center">
        {follows ? null : person === undefined ? (
          <PersonFace handle={from} people={people} className="size-7" />
        ) : (
          <button
            type="button"
            aria-label={gt`Open ${{ name }}`}
            onClick={() => onOpenPerson(from)}
            className="flex size-7 cursor-pointer rounded-full outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <PersonFace handle={from} people={people} className="size-7" />
          </button>
        )}
      </span>
      <div className="flex min-w-0 flex-col gap-1">
        {follows ? null : (
          <div className="flex min-h-5 min-w-0 items-center gap-1.5 pe-8 text-xs">
            <span className="max-w-1/2 shrink-0 truncate font-medium text-foreground">{name}</span>
            <span className="min-w-0 truncate text-muted-foreground">
              <span aria-hidden className="pe-1">
                →
              </span>
              {people.names(post.to)}
            </span>
            <PostKind kind={post.kind} words={words} />
            <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
              #{post.seq}
            </span>
            <MessageTime at={post.createdAt} />
          </div>
        )}
        <PostText post={post} people={people} onOpenPerson={onOpenPerson} onOpenPost={onOpenPost} />
        {taskTitle === null ? null : (
          <PostFact icon={<ClipboardCheckIcon aria-hidden />}>{taskTitle}</PostFact>
        )}
        {unread === null ? null : (
          <span className="flex min-w-0 items-center gap-1.5 text-2xs text-muted-foreground motion-safe:animate-late-in">
            <DotMatrix mark="queued" />
            <span className="min-w-0 truncate">{gt`Not read yet: ${{ names: unread }}`}</span>
          </span>
        )}
      </div>
      {canReply && from !== LIVE_SWARM_OWNER ? (
        <MessageActions className="absolute end-1 top-0.5" pinned={open}>
          {open ? (
            <Button size="xs" variant="ghost" onClick={() => onReply(from)}>
              <T context="verb, reply to a question">Answer</T>
            </Button>
          ) : (
            <MessageAction
              icon={ReplyIcon}
              label={gt`Write to ${{ name }}`}
              onClick={() => onReply(from)}
            />
          )}
        </MessageActions>
      ) : null}
    </article>
  );
}

function PostFact({ icon, children }: { readonly icon: ReactNode; readonly children: ReactNode }) {
  return (
    <span className="flex max-w-full min-w-0 items-center gap-1.5 self-start rounded-md bg-foreground/4 px-1.5 py-0.5 text-2xs leading-4 text-muted-foreground [&_svg]:size-3 [&_svg]:shrink-0">
      {icon}
      <span className="min-w-0 truncate">{children}</span>
    </span>
  );
}
