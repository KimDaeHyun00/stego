import {
  type Bot,
  type EnvironmentId,
  type LiveSwarm,
  type LiveSwarmPost,
} from "@stego-dev/contracts";
import { formatDuration } from "@stego-dev/shared/orchestrationTimingCopy";
import { useGT, useMessages } from "gt-react";
import { ArrowRightIcon, WaypointsIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { WorkElapsed } from "../bots/BotLiveTurn";
import { arriveClassName, BotTurnFrame, FoldingText, MessageTime } from "../bots/BotMessage";
import { StoredAttachments } from "../bots/BotMessageAttachments";
import { compactBotPreviewText } from "../bots/BotStatus.logic";
import { isOver, isUnderWay, liveSwarmPhase, needsOwner } from "./liveSwarm.logic";
import { FaceStack, PersonFace, PhaseMark, PhaseWord } from "./LiveSwarmPeople";
import { PostText } from "./LiveSwarmPost";
import { TaskBar } from "./LiveSwarmTasks";
import { useLiveSwarmWords, type LiveSwarmWords } from "./useLiveSwarmWords";
import { useSwarmPeople, type SwarmPeople } from "./useSwarmPeople";

/** What the team last said, or what it asks: enough to know whether to look. */
function LastWords({
  post,
  asks,
  people,
  words,
}: {
  readonly post: LiveSwarmPost;
  readonly asks: boolean;
  readonly people: SwarmPeople;
  readonly words: LiveSwarmWords;
}) {
  const { from } = post;
  if (from === null)
    return (
      <span className="line-clamp-2 text-xs leading-5 wrap-anywhere text-muted-foreground">
        {words.notice(post, people)}
      </span>
    );
  return (
    <span
      key={post.seq}
      className="flex min-w-0 items-start gap-2 text-xs leading-5 motion-safe:animate-label-in"
    >
      <PersonFace handle={from} people={people} className="mt-px size-4.5" />
      <span
        className={cn(
          "min-w-0 wrap-anywhere text-muted-foreground",
          asks ? "line-clamp-3" : "line-clamp-2",
        )}
      >
        <span className="font-medium text-foreground">{people.nameOf(from)}</span>
        {asks ? null : ` → ${people.names(post.to)}`}
        {": "}
        <span className={asks ? "text-foreground" : undefined}>
          {compactBotPreviewText(post.body)}
        </span>
      </span>
    </span>
  );
}

/**
 * A swarm where the owner and the master talk: how far it is while it runs, what it needs, and in
 * the end what came of it. All of it leads to the swarm itself.
 */
export function LiveSwarmCard({
  bot,
  swarm,
  environmentId,
  onOpen,
}: {
  readonly bot: Bot;
  readonly swarm: LiveSwarm;
  readonly environmentId: EnvironmentId;
  readonly onOpen: (swarmId: string, member?: string) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const words = useLiveSwarmWords();
  const people = useSwarmPeople(
    JSON.stringify(swarm.faces.map((face) => [face.handle, face.name, face.avatarHue, null])),
  );
  const phase = liveSwarmPhase(swarm);
  const over = isOver(phase);
  const underWay = isUnderWay(phase) || phase === "stalled";
  const question = over ? null : swarm.question;
  const said = question ?? (over ? null : swarm.lastPost);
  const progress =
    swarm.taskCount === 0
      ? null
      : gt`${{ done: swarm.doneTaskCount }} of ${{ total: swarm.taskCount }} tasks done`;
  const action =
    phase === "approval"
      ? gt`Look at the plan`
      : phase === "asking"
        ? gt({ context: "verb, reply to a question" })`Answer`
        : gt`Open the swarm`;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {swarm.byBot ? null : (
        <div className="flex w-full min-w-0 flex-col items-end gap-1">
          {swarm.attachments === undefined || swarm.attachments.length === 0 ? null : (
            <StoredAttachments attachments={swarm.attachments} environmentId={environmentId} />
          )}
          <div
            className={cn(
              "max-w-[min(85%,36rem)] min-w-0 origin-bottom-right rounded-2xl rounded-ee-md bg-message px-3.5 py-2 text-sm leading-relaxed text-message-foreground starting:translate-y-5 starting:scale-90",
              arriveClassName,
            )}
          >
            <FoldingText text={swarm.goal} />
          </div>
          <div className="flex h-5 items-center gap-1.5 pe-0.5 text-2xs text-muted-foreground">
            <span className="flex items-center gap-1">
              <WaypointsIcon aria-hidden className="size-3" />
              {gt({ context: "label on a message that started a swarm" })`Swarm`}
            </span>
            <MessageTime at={swarm.createdAt} />
          </div>
        </div>
      )}
      <BotTurnFrame bot={bot} live={underWay} at={underWay ? null : swarm.endedAt}>
        <button
          type="button"
          onClick={() => onOpen(swarm.id)}
          className={cn(
            "group/swarm flex w-full max-w-xl min-w-0 cursor-pointer flex-col gap-2.5 glass-panel rounded-xl px-3.5 py-3 text-start outline-hidden hover:bg-foreground/3 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring starting:translate-y-2 starting:scale-97",
            arriveClassName,
          )}
        >
          <span className="flex w-full min-w-0 items-start gap-2.5">
            <PhaseMark phase={phase} className="mt-0.5" />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-sm leading-5 font-medium text-foreground">
                {swarm.title}
              </span>
              <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs leading-5 text-muted-foreground">
                <span className="min-w-0 tabular-nums">
                  <PhaseWord phase={phase} words={words} />
                  {progress === null ? null : ` · ${progress}`}
                </span>
                {underWay ? (
                  <WorkElapsed startedAt={swarm.createdAt} environmentId={environmentId} inButton />
                ) : swarm.endedAt === null ? null : (
                  <span className="shrink-0 text-2xs tabular-nums">
                    {formatDuration(
                      Math.max(0, Date.parse(swarm.endedAt) - Date.parse(swarm.createdAt)),
                      messages,
                    )}
                  </span>
                )}
              </span>
            </span>
            <FaceStack swarm={swarm} most={5} faceClassName="size-5" className="pt-0.5" />
          </span>
          {over ? null : (
            <TaskBar
              tally={{
                total: swarm.taskCount,
                done: swarm.doneTaskCount,
                review: 0,
                doing: 0,
                blocked: 0,
                todo: swarm.taskCount - swarm.doneTaskCount,
              }}
              className="h-1"
            />
          )}
          {said === null ? null : (
            <LastWords post={said} asks={question !== null} people={people} words={words} />
          )}
          <span
            className={cn(
              "flex items-center gap-1 self-end text-xs font-medium",
              needsOwner(phase)
                ? "rounded-md bg-message-action px-2 py-1 solid-lit text-message-action-foreground"
                : "text-secondary-label",
            )}
          >
            {action}
            <ArrowRightIcon
              aria-hidden
              className="size-3 transition-transform duration-150 group-hover/swarm:translate-x-0.5 motion-reduce:transition-none"
            />
          </span>
        </button>
        {over && swarm.report !== null ? (
          <div className="w-full min-w-0 pt-1 motion-safe:animate-label-in">
            <PostText
              post={{ body: swarm.report, refs: [] }}
              people={people}
              onOpenPerson={(handle) => onOpen(swarm.id, handle)}
              onOpenPost={() => onOpen(swarm.id)}
            />
          </div>
        ) : null}
      </BotTurnFrame>
    </div>
  );
}
