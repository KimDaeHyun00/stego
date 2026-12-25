import { scopeThreadRef } from "@stego-dev/client-runtime/environment";
import {
  formatSubagentDisplayTitle,
  subagentCardDetail,
} from "@stego-dev/client-runtime/state/subagent-display";
import { projectedSubagentsToRuntime } from "@stego-dev/client-runtime/state/subagentRuntime";
import type { BotTask, OrchestrationV2Subagent, ScopedThreadRef } from "@stego-dev/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";

import { useSideThreadTrigger } from "~/hooks/useSideThreadTrigger";
import { cn } from "~/lib/utils";
import { useQuietThreadProjection, useQuietThreadShell } from "~/state/entities";
import { useLinkedThreadOpener } from "~/state/linkedThreadView";
import { buildThreadRouteParams } from "../../threadRoutes";
import { AgentElapsed } from "../chat/AgentElapsed";
import { AgentStatusMark, threadRelationshipStatusLabel } from "../chat/ThreadRelationshipIcon";
import { DotMatrix } from "../DotMatrix";
import { MemberModel } from "../swarm/MemberModel";
import { taskHelpers } from "./BotConversation.logic";
import { arriveClassName } from "./BotMessage";

function HelperRow({
  helper,
  threadRef,
}: {
  readonly helper: OrchestrationV2Subagent;
  readonly threadRef: ScopedThreadRef;
}) {
  const messages = useMessages();
  const navigate = useNavigate();
  const trigger = useSideThreadTrigger();
  const { remoteChild, status } = helper;
  // A helper on a linked machine has its thread there.
  const environmentId = remoteChild?.environmentId ?? threadRef.environmentId;
  const threadId = remoteChild?.threadId ?? helper.childThreadId;
  const childRef = threadId === null ? null : scopeThreadRef(environmentId, threadId);
  const shell = useQuietThreadShell(childRef);
  // An account at its limit can hand over to another provider, and only the thread knows.
  const modelSelection = shell?.modelSelection ?? helper.modelSelection;
  // Its record goes on saying "running" meanwhile. Any other question of a helper goes to the bot.
  const needsApproval =
    shell?.hasPendingApprovals === true || shell?.pendingSubagentRequest === "approval";
  const needsAnswer =
    shell?.source.pendingRuntimeRequest?.userOnly === true ||
    shell?.pendingSubagentRequest === "user_input";
  const agent = projectedSubagentsToRuntime([helper])[0]!;
  const title = formatSubagentDisplayTitle(agent.title);
  const linked = useLinkedThreadOpener(threadRef, remoteChild, title);
  const failure =
    status === "failed"
      ? subagentCardDetail(
          helper.result
            // A note for the bot, that another model ran, may stand before the reason.
            ?.replace(/^Requested model .+; the provider reported running .+\n+/u, "")
            .split("\n")[0],
        )
      : null;
  const open = () => {
    if (linked !== null) linked.open("main");
    else if (childRef !== null) {
      void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(childRef) });
    }
  };
  return (
    <li className="min-w-0 list-none">
      <button
        type="button"
        className="flex w-full min-w-0 cursor-pointer items-start gap-2.5 px-3.5 py-2 text-start outline-hidden transition-colors duration-150 hover:bg-foreground/3 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none pointer-coarse:py-3"
        {...trigger(open, { panel: false })}
      >
        <span className="flex h-5 shrink-0 items-center">
          {needsApproval ? (
            <DotMatrix mark="approve" />
          ) : needsAnswer ? (
            <DotMatrix mark="answer" />
          ) : (
            <AgentStatusMark status={status} />
          )}
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span dir="auto" className="truncate text-sm leading-5 text-foreground">
            {title}
          </span>
          {needsApproval || needsAnswer ? null : (
            <span className="sr-only">{threadRelationshipStatusLabel(status, messages)}</span>
          )}
          {modelSelection === undefined ? null : (
            <MemberModel
              member={{ modelSelection, threadId }}
              environmentId={environmentId}
              className="gap-1 text-secondary-label"
            />
          )}
          {needsApproval ? (
            <span className="text-xs leading-5 text-warning-foreground">
              <T>Needs approval</T>
            </span>
          ) : needsAnswer ? (
            <span className="text-xs leading-5 text-info-foreground">
              <T>Answer needed</T>
            </span>
          ) : failure === null ? null : (
            <span className="line-clamp-2 text-xs leading-5 wrap-anywhere text-error-foreground">
              {failure}
            </span>
          )}
        </span>
        <span aria-hidden className="shrink-0 text-2xs leading-5 text-muted-foreground">
          <AgentElapsed agent={agent} />
        </span>
      </button>
    </li>
  );
}

/**
 * Who works on which part of a task and on what model, each row leading to that helper's own
 * conversation. The idea is Orca's card for a started worker (MIT).
 */
export function BotHelpers({
  threadRef,
  taskId,
  className,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly taskId: BotTask["id"];
  readonly className?: string | undefined;
}) {
  const gt = useGT();
  const structure = useQuietThreadProjection(threadRef);
  const helpers = structure === null ? [] : taskHelpers(structure.projection, taskId);
  if (helpers.length === 0) return null;
  return (
    <ul
      aria-label={gt`Helpers`}
      className={cn(
        "flex w-full max-w-2xl min-w-0 flex-col divide-y divide-border/60 overflow-hidden glass-panel rounded-xl starting:translate-y-2",
        arriveClassName,
        className,
      )}
    >
      {helpers.map((helper) => (
        <HelperRow key={helper.childThreadId ?? helper.id} helper={helper} threadRef={threadRef} />
      ))}
    </ul>
  );
}
