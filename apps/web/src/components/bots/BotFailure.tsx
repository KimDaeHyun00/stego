import type { BotTask, EnvironmentId } from "@stego-dev/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { ExternalLinkIcon } from "lucide-react";

import { useDeadlinePassed } from "~/hooks/useDeadline";
import { useClientSettings } from "~/hooks/useSettings";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";
import { isLiveTask } from "./BotConversation.logic";
import { FoldingText } from "./BotMessage";

type BotFailure = {
  readonly text: string;
  /** The engine's own message. Null where the text already says all of it. */
  readonly detail: string | null;
};

/** Whether it never started because no account here has the model a work rule asks for. */
export const isUnmetRule = (task: BotTask) =>
  task.failureDetail?.code === "work_rule_model_missing";

/** Why a turn failed, as the bot would say it. */
export function useBotFailureText(task: BotTask): BotFailure | null {
  const gt = useGT();
  const messages = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const failure = task.failureDetail;
  if (failure === null) return null;
  if (failure.code === "bot_plan_missing") {
    return { text: gt`I couldn't write a usable plan, so I haven't started.`, detail: null };
  }
  const detail = failure.message;
  if (isUnmetRule(task)) {
    return {
      text: gt`One of your work rules asks for a model that isn't available, so I haven't started.`,
      detail,
    };
  }
  switch (failure.class) {
    case "usage_limit": {
      if (failure.resetAt == null) {
        return { text: gt`I've reached my usage limit, so this isn't finished.`, detail };
      }
      // The reset time is the viewer's local time; naming the zone keeps it unambiguous.
      const timeZone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
      const resetTime = `${formatUpcomingTimestamp(failure.resetAt, timestampFormat, undefined, timeZone, messages)} (${timeZone})`;
      return {
        text: gt`I've reached my usage limit. I can go on after ${{ resetTime }}.`,
        detail: null,
      };
    }
    case "transport_error":
      return { text: gt`I lost the connection before this was finished.`, detail };
    case "permission_error":
      return failure.verificationUrl === undefined
        ? { text: gt`I wasn't allowed to do this.`, detail }
        : {
            text: gt`Google wants you to verify your account before I can go on.`,
            detail: null,
          };
    case "validation_error":
      return { text: gt`This couldn't be started the way it is set up.`, detail };
    case "provider_error":
    case "unknown":
      return { text: gt`My AI service ran into a problem, so this isn't finished.`, detail };
  }
}

/** What holds up work under way, as the bot would say it. It goes on by itself once that is over. */
export function useBotWaitText(task: BotTask | null): string | null {
  const gt = useGT();
  const messages = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const failure = task !== null && isLiveTask(task) ? task.failureDetail : null;
  const resetAt = failure?.resetAt ?? null;
  const isPast = useDeadlinePassed(resetAt === null ? null : Date.parse(resetAt));
  if (failure === null) return null;
  const time =
    resetAt === null || isPast
      ? null
      : formatUpcomingTimestamp(resetAt, timestampFormat, undefined, undefined, messages);
  // The bot set this time itself, for what can only be done then.
  if (failure.code === "waits_until") {
    return time === null
      ? gt`Waiting for my turn`
      : gt`I'm waiting until ${{ time }}, then I'll go on`;
  }
  if (failure.class !== "usage_limit") {
    return gt`Something got in the way. I'll try again by myself`;
  }
  return time === null
    ? gt`Out of usage. I'll go on as soon as there is room`
    : gt`Out of usage. I'll go on by ${{ time }}`;
}

export function BotFailureText({ failure }: { readonly failure: BotFailure }) {
  return (
    <>
      {failure.text}
      {failure.detail === null ? null : (
        <span className="mt-0.5 block text-xs leading-5 text-muted-foreground">
          <FoldingText text={failure.detail} />
        </span>
      )}
    </>
  );
}

/** The way out where a work rule asks for a model that is not there. */
export function OpenWorkRulesButton({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const navigate = useNavigate();
  return (
    <Button
      variant="outline"
      size="xs"
      onClick={() =>
        void navigate({ to: "/settings/work-rules", search: { machine: environmentId } })
      }
    >
      <T>Open work rules</T>
    </Button>
  );
}

/** The way out where Google holds the account back until its owner has verified it. */
export function VerifyAccountButton({ url }: { readonly url: string }) {
  return (
    <Button
      variant="outline"
      size="xs"
      render={<a href={url} target="_blank" rel="noopener noreferrer" />}
    >
      <T>Verify Google account</T>
      <ExternalLinkIcon aria-hidden />
    </Button>
  );
}
