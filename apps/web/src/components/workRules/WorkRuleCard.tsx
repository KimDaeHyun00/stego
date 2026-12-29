import { useAtomValue } from "@effect/atom-react";
import {
  WORK_RULE_TEXT_MAX_LENGTH,
  type BotId,
  type EnvironmentId,
  type ThreadId,
  type WorkRuleDecision,
  type WorkRuleSuggestion,
} from "@stego-dev/contracts";
import { readWorkRuleAsks, workPreferenceCatalog } from "@stego-dev/shared/workPreferences";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { PencilIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { reportBotActionFailure } from "../bots/BotDetailHeader";
import { arriveClassName } from "../bots/BotMessage";
import { ComposerBanner } from "../chat/ComposerBanner";
import { DotMatrix } from "../DotMatrix";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { useWorkRules } from "./useWorkRules";
import { WorkRuleGrantFields, WorkRuleScopeFields } from "./WorkRuleFields";
import { draftOfSuggestion, withWords } from "./workRules.logic";

/**
 * Asks whether something the user wrote should hold from now on. No work waits for the answer, and
 * nothing is remembered without it.
 */
export function WorkRuleCard({
  environmentId,
  suggestion,
  count = 1,
  floating = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly suggestion: WorkRuleSuggestion;
  /** How many such cards wait, this one included. */
  readonly count?: number;
  /** Stands over a conversation that scrolls under it, instead of on the page. */
  readonly floating?: boolean;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const decide = useAtomCommand(serverEnvironment.decideWorkRule, {
    label: "work rule decision",
    reportFailure: false,
  });
  const canDecide = useAtomValue(serverEnvironment.decideWorkRule.permissionAtom(environmentId));
  const [draft, setDraft] = useState(() => draftOfSuggestion(suggestion));
  const [editing, setEditing] = useState(false);
  const [deciding, setDeciding] = useState<WorkRuleDecision["type"] | null>(null);
  const catalog = workPreferenceCatalog(providers);
  const asks =
    draft.text === suggestion.text ? suggestion.asks : readWorkRuleAsks(draft.text, catalog);
  const busy = !canDecide || deciding !== null;
  const text = draft.text.trim();

  // A decision that went through keeps the card busy until the suggestion leaves the list.
  const answer = async (type: WorkRuleDecision["type"]) => {
    setDeciding(type);
    const result = await decide({
      environmentId,
      input: {
        suggestionId: suggestion.id,
        decision: type === "remember" ? { type, ...draft, text } : { type },
      },
    });
    if (result._tag !== "Success") {
      setDeciding(null);
      reportBotActionFailure(result, gt`Could not save your decision.`);
      return;
    }
    if (type === "once") return;
    toastManager.add({
      type: "success",
      title: type === "remember" ? gt`Remembered` : gt`You won't be asked about this again`,
      description: text,
      actionProps: {
        children: gt`Work rules`,
        onClick: () =>
          void navigate({ to: "/settings/work-rules", search: { machine: environmentId } }),
      },
    });
  };

  const heading = gt`Do it this way from now on?`;
  const card = (
    <section
      aria-label={heading}
      className={cn(
        "flex w-full min-w-0 shrink-0 flex-col px-3.5 py-3",
        !floating && `glass-panel rounded-xl starting:translate-y-2 ${arriveClassName}`,
      )}
    >
      <h3 className="flex min-w-0 shrink-0 items-center gap-2 text-xs font-medium text-foreground">
        <DotMatrix mark="approve" />
        <span className="min-w-0 wrap-anywhere">{heading}</span>
        {count === 1 ? null : (
          <span className="ms-auto shrink-0 font-normal text-muted-foreground tabular-nums">
            {gt({
              context: "cards that wait for an answer, shown one at a time",
            })`1 of ${{ count }}`}
          </span>
        )}
      </h3>
      <ScrollArea
        scrollFade
        observeContent
        radius="none"
        className="-mx-1 mt-2 h-auto max-h-[min(21rem,calc(50dvh-7rem))] w-auto"
      >
        <div className="flex min-w-0 flex-col gap-2.5 px-1">
          {editing ? (
            <Textarea
              autoFocus
              rows={2}
              value={draft.text}
              maxLength={WORK_RULE_TEXT_MAX_LENGTH}
              aria-label={gt`The rule`}
              disabled={busy}
              onChange={(event) => setDraft(withWords(draft, event.target.value, catalog))}
            />
          ) : (
            <div className="flex min-w-0 items-start gap-1 rounded-md bg-muted/50 ps-3">
              <p className="min-w-0 flex-1 py-2 text-xs leading-5 wrap-anywhere whitespace-pre-wrap text-foreground">
                {draft.text}
              </p>
              <Button
                variant="ghost-muted"
                size="icon-sm"
                className="mt-0.5 sm:mt-1"
                aria-label={gt`Edit the rule`}
                disabled={busy}
                onClick={() => setEditing(true)}
              >
                <PencilIcon aria-hidden />
              </Button>
            </div>
          )}
          <WorkRuleScopeFields
            environmentId={environmentId}
            scope={draft.scope}
            disabled={busy}
            onChange={(scope) => setDraft({ ...draft, scope })}
          />
          <WorkRuleGrantFields
            environmentId={environmentId}
            text={draft.text}
            scope={draft.scope}
            grants={draft.grants}
            asks={asks}
            popupSide="top"
            disabled={busy}
            onChange={(grants) => setDraft({ ...draft, grants })}
          />
        </div>
      </ScrollArea>
      <div className="mt-2.5 flex shrink-0 flex-wrap items-center gap-1.5">
        <Button
          variant="ghost-muted"
          size="xs"
          className="-ms-2 me-auto"
          disabled={busy}
          onClick={() => void answer("never")}
        >
          {deciding === "never" ? <Spinner size="sm" /> : null}
          <T>Don&apos;t ask again</T>
        </Button>
        {/* The two answers stay side by side when the row has to wrap. */}
        <span className="ms-auto flex items-center gap-1.5">
          <Button size="xs" variant="outline" disabled={busy} onClick={() => void answer("once")}>
            {deciding === "once" ? <Spinner size="sm" /> : null}
            <T>Just this time</T>
          </Button>
          <Button size="xs" disabled={busy || text === ""} onClick={() => void answer("remember")}>
            {deciding === "remember" ? <Spinner size="sm" /> : null}
            <T>Remember</T>
          </Button>
        </span>
      </div>
    </section>
  );
  return floating ? (
    <ComposerBanner.Surface detached className={arriveClassName}>
      {card}
    </ComposerBanner.Surface>
  ) : (
    card
  );
}

/** What was said in one conversation and still waits, the oldest first and one at a time. */
export function WaitingWorkRule({
  environmentId,
  saidIn,
  floating = false,
  className,
}: {
  readonly environmentId: EnvironmentId;
  readonly saidIn: { readonly threadId: ThreadId } | { readonly botId: BotId };
  readonly floating?: boolean;
  readonly className?: string;
}) {
  const { data } = useWorkRules(environmentId);
  const waiting = (data?.suggestions ?? []).filter(({ source }) =>
    "botId" in saidIn
      ? source?.botId === saidIn.botId
      : source?.surface === "code" && source.threadId === saidIn.threadId,
  );
  const suggestion = waiting.at(-1);
  if (suggestion === undefined) return null;
  return (
    <div className={className}>
      <WorkRuleCard
        key={suggestion.id}
        environmentId={environmentId}
        suggestion={suggestion}
        count={waiting.length}
        floating={floating}
      />
    </div>
  );
}
