import type { Bot, BotRoutine, BotTask, EnvironmentId } from "@stego-dev/contracts";
import { useNavigate } from "@tanstack/react-router";
import { part, plural, T, useGT } from "gt-react";
import {
  ChevronRightIcon,
  CircleSlashIcon,
  ClipboardListIcon,
  PanelRightIcon,
  ReplyIcon,
} from "lucide-react";
import { useState } from "react";

import { openMessageMenu } from "~/contextMenuActions";
import { cn } from "~/lib/utils";
import type { BotOutgoing } from "~/state/bots";
import { useEnvironmentPresentation } from "~/state/presentation";
import { MessageCopyButton } from "../chat/MessageCopyButton";
import { DotMatrix } from "../DotMatrix";
import { InlineButton } from "../ui/button";
import { BotAvatar } from "./BotAvatar";
import { BotRoutineSource } from "./BotChatRoutines";
import {
  exchangeMessageText,
  stoppedBy,
  taskSource,
  wasTakenBack,
  withModelNames,
  type BotExchange,
} from "./BotConversation.logic";
import {
  FoldingText,
  MessageAction,
  MessageActions,
  MessageTime,
  arriveClassName,
  botToneStyle,
} from "./BotMessage";
import { BotMessageAttachments } from "./BotMessageAttachments";
import { useBotFailureText } from "./BotFailure";
import { useBotOutcome } from "./BotOutcome";
import { useBotTaskMenu } from "./useBotTaskMenu";

export type BotMessageHandlers = {
  readonly onPromoteToTask?: ((task: BotTask) => void) | undefined;
  readonly onViewWork?: ((task: BotTask, opener: HTMLButtonElement) => void) | undefined;
  readonly onRetrySend?: ((message: BotOutgoing) => void) | undefined;
  readonly onEditUnsent?: ((message: BotOutgoing) => void) | undefined;
  readonly onDiscardUnsent?: ((message: BotOutgoing) => void) | undefined;
};

function UnsentNotice({
  message,
  onRetrySend,
  onEditUnsent,
  onDiscardUnsent,
}: { readonly message: BotOutgoing } & Pick<
  BotMessageHandlers,
  "onRetrySend" | "onEditUnsent" | "onDiscardUnsent"
>) {
  const gt = useGT();
  return (
    <div
      role="alert"
      data-message-actions=""
      className="flex max-w-full flex-wrap items-center justify-end gap-x-2.5 gap-y-1 text-xs"
    >
      <span className="flex min-w-0 items-center gap-2 text-error-foreground">
        <DotMatrix mark="failed" />
        <span className="min-w-0 wrap-anywhere">
          {message.failure === null ? gt`Not sent.` : gt`Not sent. ${{ reason: message.failure }}`}
        </span>
      </span>
      <InlineButton touchTarget="padded" onClick={() => onRetrySend?.(message)}>
        <T>Try again</T>
      </InlineButton>
      <InlineButton tone="muted" touchTarget="padded" onClick={() => onEditUnsent?.(message)}>
        <T context="verb, change a message that was not sent">Edit</T>
      </InlineButton>
      <InlineButton tone="muted" touchTarget="padded" onClick={() => onDiscardUnsent?.(message)}>
        <T context="verb, drop a message that was not sent">Remove</T>
      </InlineButton>
    </div>
  );
}

/** A send usually lands within a frame or two; only a slow one is worth a word. */
function SendingLabel({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const { presentation } = useEnvironmentPresentation(environmentId);
  const away = presentation !== null && presentation.connection.phase !== "connected";
  return (
    <span className="transition-opacity delay-500 duration-300 starting:opacity-0 motion-reduce:duration-0">
      {away
        ? gt`Goes out once the server is back`
        : gt({ context: "a message on its way" })`Sending…`}
    </span>
  );
}

function SourceLink({
  source,
  environmentId,
}: {
  readonly source: NonNullable<ReturnType<typeof taskSource>>;
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  return (
    <button
      type="button"
      aria-label={gt`Open ${{ name: source.bot.name }}'s work this was assigned from`}
      onClick={() =>
        void navigate({
          to: "/bots",
          search: { environment: environmentId, bot: source.bot.id, task: source.task.id },
        })
      }
      className="group/source flex max-w-full cursor-pointer items-center gap-1.5 rounded-md px-1 text-xs text-muted-foreground outline-hidden hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <BotAvatar hue={source.bot.avatarHue} still className="size-4.5" />
      <span className="truncate">
        {source.type === "added"
          ? gt({
              context: "what another bot added to work it had given this one",
            })`Added by ${{ name: source.bot.name }}`
          : gt({ context: "bot task provenance" })`Assigned by ${{ name: source.bot.name }}`}
      </span>
      <ChevronRightIcon
        aria-hidden
        className="size-3 shrink-0 transition-transform duration-150 motion-reduce:transition-none group-hover/source:translate-x-0.5"
      />
    </button>
  );
}

/** A teammate reporting back, or writing from the middle of its work. It is news for the bot. */
function BotReportCard({
  report,
  source,
  environmentId,
  allTasks,
}: {
  readonly report: BotTask;
  readonly source: NonNullable<ReturnType<typeof taskSource>>;
  readonly environmentId: EnvironmentId;
  readonly allTasks: ReadonlyArray<BotTask>;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { openMenu } = useBotTaskMenu(environmentId);
  const outcome = useBotOutcome(source.task, false);
  const failure = useBotFailureText(source.task);
  const { interim } = report;
  const reason = interim
    ? report.prompt
    : source.task.stop?.reason != null
      ? source.task.stop.reason
      : outcome?.tone !== "error"
        ? undefined
        : failure === null
          ? source.task.outcomeDetail?.summary
          : // The engine's own words say what the first sentence leaves open.
            [failure.text, failure.detail].filter((words) => words !== null).join(" ");
  // It may report on what it was given long before the turn that ended this work.
  const about =
    allTasks.find((task) => task.id === source.task.continuesTaskId)?.prompt ?? source.task.prompt;
  return (
    <button
      type="button"
      aria-label={gt`Open ${{ name: source.bot.name }}'s work this report covers`}
      onClick={() =>
        void navigate({
          to: "/bots",
          search: { environment: environmentId, bot: source.bot.id, task: source.task.id },
        })
      }
      onContextMenu={(event) => openMenu(source.task, event)}
      style={botToneStyle(source.bot.avatarHue)}
      className={cn(
        "bot-tone group/report flex w-full max-w-md min-w-0 cursor-pointer items-center gap-2.5 self-center glass-panel rounded-xl px-3 py-2 text-left outline-hidden hover:bg-foreground/3 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring starting:translate-y-2 starting:scale-97",
        arriveClassName,
      )}
    >
      <BotAvatar hue={source.bot.avatarHue} still className="size-6" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-baseline gap-1.5 text-xs">
          <span className="truncate font-medium text-foreground">{source.bot.name}</span>
          <span className="shrink-0 text-muted-foreground">
            {interim
              ? gt({
                  context: "a teammate bot that wrote before its work was done",
                })`is still at it`
              : source.task.outcome === "needs_input"
                ? gt({ context: "a teammate bot's completion report" })`has a question`
                : outcome === null
                  ? gt({ context: "a teammate bot's completion report" })`reported back`
                  : gt({
                      context: "a teammate bot's completion report",
                    })`reported back · ${{ outcome: outcome.label }}`}
          </span>
        </span>
        <span className="truncate text-xs leading-5 text-muted-foreground">
          {withModelNames(about)}
        </span>
        {reason === undefined ? null : (
          <span
            className={cn(
              "text-xs leading-5 wrap-anywhere text-foreground",
              interim ? "line-clamp-4" : "line-clamp-2",
            )}
          >
            {withModelNames(reason)}
          </span>
        )}
      </span>
      <ChevronRightIcon
        aria-hidden
        className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none group-hover/report:translate-x-0.5"
      />
    </button>
  );
}

/**
 * What started a turn: the owner's bubble, a teammate's assignment or report, or a routine that
 * came due. Only what the owner said just now wears their color.
 */
export function BotOwnerMessage({
  exchange,
  environmentId,
  roster,
  allTasks,
  routine,
  onOpenRoutine,
  onPromoteToTask,
  onViewWork,
  onRetrySend,
  onEditUnsent,
  onDiscardUnsent,
}: {
  readonly exchange: BotExchange;
  readonly environmentId: EnvironmentId;
  readonly roster: ReadonlyArray<Bot>;
  readonly allTasks: ReadonlyArray<BotTask>;
  /** The one this is a run of, while it is there. */
  readonly routine: BotRoutine | undefined;
  readonly onOpenRoutine: ((routine: BotRoutine) => void) | undefined;
} & BotMessageHandlers) {
  const gt = useGT();
  const { task, outgoing } = exchange;
  const source = task === null ? null : taskSource(task, roster, allTasks);
  if (source?.type === "report") {
    return (
      <BotReportCard
        report={task!}
        source={source}
        environmentId={environmentId}
        allTasks={allTasks}
      />
    );
  }
  if (task?.reportForTaskId !== undefined) {
    return (
      <p className="self-center text-xs text-muted-foreground">
        <T>A teammate reported back</T>
      </p>
    );
  }
  const text = exchangeMessageText(exchange);
  const kind = task?.kind ?? outgoing?.kind ?? "chat";
  const at = outgoing?.createdAt ?? task?.createdAt ?? "";
  const isReply = (task?.replyToTaskId ?? outgoing?.replyToTaskId ?? null) !== null;
  const unsent = outgoing?.status === "failed" ? outgoing : null;
  const takenBack = task !== null && wasTakenBack(task);
  const stopper = takenBack ? stoppedBy(task, roster, allTasks) : null;
  return (
    <div
      className="group/message flex w-full min-w-0 flex-col items-end gap-1"
      onContextMenu={(event) => openMessageMenu(event)}
    >
      {source === null ? null : <SourceLink source={source} environmentId={environmentId} />}
      {task?.routineId === undefined ? null : (
        <BotRoutineSource routine={routine} onOpen={onOpenRoutine} />
      )}
      <BotMessageAttachments task={task} outgoing={outgoing} environmentId={environmentId} />
      {text.trim() === "" ? null : (
        <div
          className={cn(
            "max-w-[min(85%,36rem)] min-w-0 origin-bottom-right rounded-2xl rounded-ee-md px-3.5 py-2 text-sm leading-relaxed starting:translate-y-5 starting:scale-90",
            takenBack
              ? "border border-dashed border-muted-foreground/40 text-muted-foreground"
              : task?.delegatedByTaskId === undefined && task?.routineId === undefined
                ? "bg-message text-message-foreground"
                : "bg-foreground/6 text-foreground",
            unsent !== null && "opacity-60",
            arriveClassName,
          )}
        >
          <FoldingText text={text} />
        </div>
      )}
      {unsent !== null ? (
        <UnsentNotice
          message={unsent}
          onRetrySend={onRetrySend}
          onEditUnsent={onEditUnsent}
          onDiscardUnsent={onDiscardUnsent}
        />
      ) : (
        <div className="flex h-5 items-center gap-1.5 pe-0.5 text-2xs text-muted-foreground">
          <MessageActions>
            {text.trim() === "" ? null : (
              <MessageCopyButton text={text} size="icon-xs" variant="ghost" />
            )}
            {task !== null &&
            !takenBack &&
            task.kind === "chat" &&
            onPromoteToTask !== undefined ? (
              <MessageAction
                icon={ClipboardListIcon}
                label={gt`Send this as work`}
                onClick={() => onPromoteToTask(task)}
              />
            ) : null}
            {task !== null && !takenBack && task.kind === "task" && onViewWork !== undefined ? (
              <MessageAction
                icon={PanelRightIcon}
                label={gt`View work detail`}
                onClick={(opener) => onViewWork(task, opener)}
              />
            ) : null}
          </MessageActions>
          {outgoing?.status === "sending" ? <SendingLabel environmentId={environmentId} /> : null}
          {takenBack ? (
            <span className="flex items-center gap-1">
              <CircleSlashIcon aria-hidden className="size-3" />
              {stopper === null
                ? gt({
                    context: "a message the owner took out of the line before the bot read it",
                  })`Cancelled before it was read`
                : gt({
                    context: "a message another bot took out of the line before this one read it",
                  })`Cancelled by ${{ bot: stopper.name }} before it was read`}
            </span>
          ) : isReply ? (
            <span className="flex items-center gap-1">
              <ReplyIcon aria-hidden className="size-3" />
              {gt({ context: "a message that answers the bot's question" })`Your answer`}
            </span>
          ) : kind === "task" ? (
            <span className="flex items-center gap-1">
              <ClipboardListIcon aria-hidden className="size-3" />
              {gt({ context: "label on a message that was sent as tracked work" })`Task`}
            </span>
          ) : null}
          {at === "" ? null : <MessageTime at={at} />}
        </div>
      )}
    </div>
  );
}

const JOINED_SHOWN = 3;

/**
 * What the bot read along with the message that started a turn: the other reports that had waited
 * for it, or something a teammate added while it was already at work.
 */
export function BotJoinedMessages({
  joined,
  environmentId,
  roster,
  allTasks,
}: {
  readonly joined: ReadonlyArray<BotTask>;
  readonly environmentId: EnvironmentId;
  readonly roster: ReadonlyArray<Bot>;
  readonly allTasks: ReadonlyArray<BotTask>;
}) {
  const gt = useGT();
  const [showAll, setShowAll] = useState(false);
  if (joined.length === 0) return null;
  const hidden = showAll ? 0 : Math.max(0, joined.length - JOINED_SHOWN);
  return (
    <>
      {joined.slice(0, joined.length - hidden).map((task) => {
        const source = taskSource(task, roster, allTasks);
        return source?.type === "report" ? (
          <BotReportCard
            key={task.id}
            report={task}
            source={source}
            environmentId={environmentId}
            allTasks={allTasks}
          />
        ) : (
          <div key={task.id} className="flex w-full min-w-0 flex-col items-end gap-1">
            {source === null ? null : <SourceLink source={source} environmentId={environmentId} />}
            <div className="max-w-[min(85%,36rem)] min-w-0 rounded-2xl rounded-ee-md bg-foreground/6 px-3.5 py-2 text-sm leading-relaxed text-foreground">
              <FoldingText text={task.prompt} />
            </div>
          </div>
        );
      })}
      {hidden === 0 ? null : (
        <span className="self-center text-xs">
          <InlineButton tone="muted" touchTarget="padded" onClick={() => setShowAll(true)}>
            {gt`${plural(
              { count: hidden },
              {
                one: part`Show ${{ count: hidden }} more report`,
                other: part`Show ${{ count: hidden }} more reports`,
              },
            )}`}
          </InlineButton>
        </span>
      )}
    </>
  );
}
