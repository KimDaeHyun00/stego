import { useAtomValue } from "@effect/atom-react";
import { approvalTextParts } from "@stego-dev/client-runtime/state/thread-requests";
import {
  BOT_SKILL_LIMIT,
  type Bot,
  type BotSuggestion,
  type BotSuggestionId,
  type EnvironmentId,
} from "@stego-dev/contracts";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import type { BotLearnRequest } from "~/state/bots";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { ApprovalTextParts } from "../chat/ApprovalText";
import { DotMatrix } from "../DotMatrix";
import { Button, InlineButton } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { reportBotActionFailure } from "./BotDetailHeader";
import {
  changedLines,
  learnedFile,
  learnHeading,
  splitSkill,
  type BotFileKey,
} from "./botKnowledge.logic";
import { arriveClassName } from "./BotMessage";
import { patchLineClassName } from "./BotWorkChanges";

const NO_LIMIT = { length: Infinity, namedRuns: Infinity, tailLength: 0, tailNamedRuns: 0 };

/** All of a text, however long it is, with the characters that cannot be seen spelled out. */
function WholeText({ text }: { readonly text: string }) {
  return <ApprovalTextParts parts={approvalTextParts(text, NO_LIMIT).parts} />;
}

/**
 * A bot asks its owner to keep something for good. The text is shown whole and as it is, not as
 * Markdown, because it steers every later turn. No work waits for the answer.
 */
export function BotLearnCard({
  environmentId,
  request,
  bot,
  canDecide,
  count = 1,
}: {
  readonly environmentId: EnvironmentId;
  readonly request: BotLearnRequest;
  /** The one that asks. */
  readonly bot: Bot;
  readonly canDecide: boolean;
  /** How many such cards wait, this one included. */
  readonly count?: number;
}) {
  const gt = useGT();
  const messages = useMessages();
  const keep = useAtomCommand(serverEnvironment.startBotSuggestion, {
    label: "bot learn approve",
    reportFailure: false,
  });
  const refuse = useAtomCommand(serverEnvironment.dismissBotSuggestion, {
    label: "bot learn refuse",
    reportFailure: false,
  });
  const [deciding, setDeciding] = useState<"keep" | "refuse" | null>(null);
  const [edited, setEdited] = useState<string | null>(null);
  const { id, learn, why } = request;
  const { after, before, outside, skill, suspicious } = learn;
  // Only the steps of a new skill are the owner's to edit: its name and description stay.
  const newSkill =
    before === null && after !== null && skill !== undefined ? splitSkill(after, skill) : null;
  const proposed = newSkill?.steps ?? after ?? "";
  const about = newSkill?.about ?? "";
  const text = edited?.trim();
  const busy = !canDecide || deciding !== null;

  // A decision that went through keeps the card busy until the request leaves the list.
  const decide = async (decision: "keep" | "refuse") => {
    setDeciding(decision);
    const result =
      decision === "keep"
        ? await keep({
            environmentId,
            input: { id, ...(text === undefined || text === proposed.trim() ? {} : { text }) },
          })
        : await refuse({ environmentId, input: { id } });
    if (result._tag === "Success") return;
    setDeciding(null);
    reportBotActionFailure(
      result,
      decision === "keep" ? gt`Could not save the change.` : gt`Could not turn down the change.`,
    );
  };

  const heading = learnHeading(bot.name, learn, messages);
  return (
    <section
      aria-label={heading}
      className={`w-full min-w-0 shrink-0 glass-panel rounded-xl px-3.5 py-3 starting:translate-y-2 ${arriveClassName}`}
    >
      <h3 className="flex min-w-0 items-center gap-2 text-xs font-medium text-foreground">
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
      {outside === true ? (
        <p className="mt-2 text-xs leading-5 text-muted-foreground">
          {gt`A bot or another program changed this file. ${{ bot: bot.name }} does not use the change until you save it.`}
        </p>
      ) : (
        <dl className="mt-2 flex gap-3 text-xs leading-5">
          <dt className="shrink-0 text-muted-foreground">
            <T context="why a bot asks for something">Why</T>
          </dt>
          <dd className="min-w-0 wrap-anywhere text-foreground">{why}</dd>
        </dl>
      )}
      {suspicious === true ? (
        <p className="mt-1 text-xs leading-5 text-warning-foreground">
          <T>This text looks like a hidden instruction or a secret.</T>
        </p>
      ) : null}
      {edited !== null ? (
        <Textarea
          autoFocus
          value={edited}
          onChange={(event) => setEdited(event.target.value)}
          aria-label={gt`Text to save`}
          maxLength={BOT_SKILL_LIMIT}
          className="mt-2"
        />
      ) : (
        <div className="mt-2 rounded-md bg-muted/50">
          <ScrollArea scrollFade className="peer/text h-auto max-h-[min(15rem,40dvh)]">
            <div className="py-2 text-xs leading-5 whitespace-pre-wrap wrap-anywhere text-foreground/85">
              {before === null ? (
                <>
                  {about === "" ? null : (
                    <p className="px-3 pb-2 text-muted-foreground">
                      <WholeText text={about} />
                    </p>
                  )}
                  <p className="px-3">
                    <WholeText text={proposed} />
                  </p>
                </>
              ) : (
                changedLines(before, after).map((line, index) => (
                  <span
                    // oxlint-disable-next-line react/no-array-index-key -- the lines of a change never move, and equal lines are common
                    key={index}
                    className={cn("flex min-h-5 gap-2 px-3", patchLineClassName(line))}
                  >
                    <span className="w-2 shrink-0">{line.slice(0, 1)}</span>
                    <span className="min-w-0">
                      <WholeText text={line.slice(1)} />
                    </span>
                  </span>
                ))
              )}
            </div>
          </ScrollArea>
          <p className="hidden border-t border-border/50 px-3 py-1.5 text-xs leading-5 text-muted-foreground peer-data-has-overflow-y/text:block">
            <T>Scroll to read all of it.</T>
          </p>
        </div>
      )}
      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
        {/* The answer takes no more text than this. What is longer can be changed once it is saved. */}
        {after === null || proposed.trim().length > BOT_SKILL_LIMIT ? null : (
          <Button
            variant="ghost"
            size="xs"
            className="-ms-2 me-auto"
            disabled={busy}
            onClick={() => setEdited(edited === null ? proposed.trimEnd() : null)}
          >
            {edited === null ? <T context="verb">Edit</T> : <T>Discard edits</T>}
          </Button>
        )}
        {/* The two answers stay side by side when the row has to wrap. */}
        <span className="ms-auto flex items-center gap-1.5">
          <Button size="xs" variant="outline" disabled={busy} onClick={() => void decide("refuse")}>
            {deciding === "refuse" ? <Spinner size="sm" /> : null}
            <T>Don&apos;t save</T>
          </Button>
          <Button size="xs" disabled={busy || text === ""} onClick={() => void decide("keep")}>
            {deciding === "keep" ? <Spinner size="sm" /> : null}
            <T>Save</T>
          </Button>
        </span>
      </div>
    </section>
  );
}

/** Takes back what was saved. The bot does not bring it up again. */
export function UndoLearned({
  environmentId,
  id,
  onUndone,
}: {
  readonly environmentId: EnvironmentId;
  readonly id: BotSuggestionId;
  readonly onUndone?: () => void;
}) {
  const gt = useGT();
  const undo = useAtomCommand(serverEnvironment.dismissBotSuggestion, {
    label: "bot learned undo",
    reportFailure: false,
  });
  const canUndo = useAtomValue(
    serverEnvironment.dismissBotSuggestion.permissionAtom(environmentId),
  );
  const [busy, setBusy] = useState(false);
  const takeBack = async () => {
    setBusy(true);
    const result = await undo({ environmentId, input: { id } });
    if (result._tag === "Success") {
      onUndone?.();
      return;
    }
    setBusy(false);
    reportBotActionFailure(result, gt`Could not undo the change.`);
  };
  return (
    <Button
      variant="ghost-muted"
      size="xs"
      disabled={busy || !canUndo}
      onClick={() => void takeBack()}
    >
      {busy ? <Spinner size="sm" /> : null}
      {gt`Undo`}
    </Button>
  );
}

/** What a turn left behind for later ones, with the way back. */
export function BotLearnedLine({
  environmentId,
  entry: { id, learn, title },
  onOpen,
}: {
  readonly environmentId: EnvironmentId;
  readonly entry: BotSuggestion;
  readonly onOpen: (file: BotFileKey) => void;
}) {
  const gt = useGT();
  if (learn === undefined) return null;
  return (
    <div
      data-message-actions=""
      className={cn(
        "flex min-h-6 max-w-full min-w-0 flex-wrap items-center text-xs starting:translate-y-2",
        arriveClassName,
      )}
    >
      <InlineButton tone="muted" className="max-w-full" onClick={() => onOpen(learnedFile(learn))}>
        <span className="min-w-0 truncate">
          {learn.file === "soul"
            ? gt`Changed how it works`
            : learn.file === "skill"
              ? learn.after === null
                ? gt`Deleted the skill ${{ skill: learn.skill }}`
                : gt`Learned ${{ skill: learn.skill }}`
              : learn.after === null
                ? gt`Removed from memory: ${{ title }}`
                : gt`Saved to memory: ${{ title }}`}
        </span>
      </InlineButton>
      <UndoLearned environmentId={environmentId} id={id} />
    </div>
  );
}
