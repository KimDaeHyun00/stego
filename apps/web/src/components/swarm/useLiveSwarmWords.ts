import {
  LIVE_SWARM_LEAD,
  type LiveSwarm,
  type LiveSwarmActivity,
  type LiveSwarmMember,
  type LiveSwarmPost,
  type LiveSwarmPostKind,
  type LiveSwarmTaskState,
} from "@stego-dev/contracts";
import { resolveT3McpToolPresentation } from "@stego-dev/shared/stegoMcpToolPresentationCopy";
import { part, plural, useGT, useMessages } from "gt-react";

import { useClientSettings } from "~/hooks/useSettings";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import { basenameOfPath } from "~/pierre-icons";
import { formatShortTimestamp } from "../../timestampFormat";
import { compactBotPreviewText } from "../bots/BotStatus.logic";
import { isOver, type LiveSwarmPhase, type ShownMember } from "./liveSwarm.logic";
import type { SwarmPeople } from "./useSwarmPeople";

/** How a swarm and everything in it stand, in words. */
export function useLiveSwarmWords() {
  const gt = useGT();
  const messages = useMessages();
  const locale = useFormattingLocale();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const clock = (at: string, seconds = false) =>
    formatShortTimestamp(at, timestampFormat, locale, seconds);

  const phase = (value: LiveSwarmPhase): string => {
    switch (value) {
      case "planning":
        return gt({ context: "state of a swarm" })`Planning`;
      case "approval":
        return gt({ context: "state of a swarm, its plan waits for the owner" })`Needs your OK`;
      case "asking":
        return gt`Answer needed`;
      case "working":
        return gt({ context: "state of a swarm" })`Working`;
      case "stalled":
        return gt({ context: "state of a swarm that cannot go on alone" })`Stuck`;
      case "stopped":
        return gt({ context: "state of a swarm" })`Paused`;
      case "done":
        return gt({ context: "state of a swarm" })`Done`;
      case "partial":
        return gt({ context: "state of a swarm that reached part of its goal" })`Partly done`;
      case "blocked":
        return gt({ context: "state of a swarm that could not reach its goal" })`Blocked`;
      case "failed":
        return gt({ context: "state of a swarm" })`Failed`;
    }
  };

  /** What is worth knowing besides the phase: what it asks, how far it is, or what came of it. */
  const line = (
    swarm: Pick<LiveSwarm, "question" | "taskCount" | "doneTaskCount" | "report">,
    value: LiveSwarmPhase,
  ): string | null => {
    if (value === "planning") return gt`Splitting the work up`;
    if (value === "asking" && swarm.question !== null)
      return compactBotPreviewText(swarm.question.body);
    if (isOver(value) && swarm.report !== null) return compactBotPreviewText(swarm.report);
    if (swarm.taskCount === 0) return null;
    return value === "approval"
      ? gt`${plural(
          { count: swarm.taskCount },
          {
            one: part`${{ count: swarm.taskCount }} task planned`,
            other: part`${{ count: swarm.taskCount }} tasks planned`,
          },
        )}`
      : gt`${{ done: swarm.doneTaskCount }} of ${{ total: swarm.taskCount }} tasks done`;
  };

  const activity = ({ detail, kind }: LiveSwarmActivity): string => {
    // Where it is said there is room for a name, not for a path.
    switch (kind) {
      case "thinking":
        return gt`Thinking`;
      case "reading":
        return detail === ""
          ? gt({ context: "a bot reads something" })`Reading`
          : gt`Reading ${{ file: basenameOfPath(detail) }}`;
      case "editing":
        return detail === ""
          ? gt({ context: "a bot changes something" })`Editing`
          : gt`Editing ${{ file: basenameOfPath(detail) }}`;
      case "running":
        return detail === "" ? gt`Running a command` : gt`Running ${{ command: detail }}`;
      case "searching":
        return detail === ""
          ? gt({ context: "a bot looks for something" })`Searching`
          : gt`Searching for ${{ query: detail }}`;
      case "tool":
        return (
          // Stego's own tools are called by what they do.
          resolveT3McpToolPresentation(detail, undefined, messages)?.displayName ??
          (detail === "" ? gt`Using a tool` : gt`Using ${{ tool: detail }}`)
        );
    }
  };

  const held = (by: LiveSwarmMember["heldBy"]): string | null =>
    by === null
      ? null
      : by === "slot"
        ? gt({ context: "a swarm member whose turn comes when another one rests" })`Next in line`
        : gt`Waits until this computer has room`;

  const member = (
    value: Pick<ShownMember, "state" | "activity" | "heldBy" | "resumesAt">,
  ): string => {
    switch (value.state) {
      case "planned":
        return gt({ context: "state of a swarm member" })`Planned`;
      case "starting":
        return held(value.heldBy) ?? gt({ context: "state of a swarm member" })`Starting`;
      case "working":
        return value.activity === null
          ? gt({ context: "state of a swarm member" })`Working`
          : activity(value.activity);
      case "waiting":
        return held(value.heldBy) ?? gt({ context: "state of a swarm member" })`Standing by`;
      case "needs_owner":
        return gt`Needs you`;
      case "paused":
        return value.resumesAt === null
          ? gt`Out of usage`
          : gt`Out of usage until ${{ time: clock(value.resumesAt) }}`;
      case "failed":
        return value.resumesAt === null
          ? gt({ context: "state of a swarm member" })`Failed`
          : gt`Tries again at ${{ time: clock(value.resumesAt) }}`;
      case "retired":
        return gt({ context: "state of a swarm member whose part is over" })`Left the team`;
      case "finished":
        return gt({ context: "state of a swarm member once the whole swarm is over" })`Done`;
    }
  };

  /** The state alone, for a legend and for what is long past. */
  const memberState = (state: LiveSwarmMember["state"]) =>
    member({ state, activity: null, heldBy: null, resumesAt: null });

  const task = (state: LiveSwarmTaskState): string => {
    switch (state) {
      case "todo":
        return gt({ context: "state of a swarm task" })`To do`;
      case "doing":
        return gt({ context: "state of a swarm task" })`Being done`;
      case "blocked":
        return gt({ context: "state of a swarm task" })`Held up`;
      case "review":
        return gt({ context: "state of a swarm task" })`Being checked`;
      case "done":
        return gt({ context: "state of a swarm task" })`Done`;
      case "dropped":
        return gt({ context: "state of a swarm task" })`Dropped`;
    }
  };

  const kind = (value: LiveSwarmPostKind): string | null => {
    switch (value) {
      case "goal":
        return gt({ context: "kind of post on a swarm's board" })`Goal`;
      case "brief":
        return gt({ context: "kind of post on a swarm's board" })`Assignment`;
      case "question":
        return gt({ context: "kind of post on a swarm's board" })`Question`;
      case "report":
        return gt({ context: "kind of post on a swarm's board" })`Report`;
      case "done":
        return gt({ context: "kind of post on a swarm's board" })`Finished`;
      case "message":
      case "notice":
        return null;
    }
  };

  /** What the server noted down by itself, told to the owner. */
  const notice = (post: LiveSwarmPost, people: SwarmPeople): string => {
    const { notice: value } = post;
    if (value === undefined) return post.body;
    const who = people.names(value.handles);
    const detail = value.detail ?? "";
    switch (value.type) {
      case "turn_failed":
        return gt`${{ who }} stopped with an error`;
      case "out_of_quota":
        return value.until === null
          ? gt`${{ who }} is out of usage`
          : gt`${{ who }} is out of usage until ${{ time: clock(value.until) }}`;
      case "interrupted":
        return gt`You stopped ${{ who }}`;
      case "retired":
        return gt`You took ${{ who }} off the team`;
      case "model_changed":
        return detail === ""
          ? gt`You gave ${{ who }} another model`
          : gt`You gave ${{ who }} another model: ${{ model: detail }}`;
      case "same_file":
        return gt`${{ who }} are changing the same file: ${{ file: detail }}`;
      case "unblocked":
        return gt`${{ who }} can go on: ${{ task: detail }}`;
      case "stalled":
        return gt`Nobody is working, and nothing new was handed out`;
      case "in_circles":
        return gt`The team wrote ${{ count: detail }} posts without getting further, so ${{ bot: people.nameOf(LIVE_SWARM_LEAD) }} was asked to step in`;
      case "paused_in_circles":
        return gt`The team wrote ${{ count: detail }} posts without getting further, so Stego paused it`;
    }
  };

  return { phase, line, activity, member, memberState, task, kind, notice, clock };
}

export type LiveSwarmWords = ReturnType<typeof useLiveSwarmWords>;
