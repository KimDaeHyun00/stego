import type { IntentGap } from "@stego-dev/shared/intentCheck";
import { T, useGT, useMessages } from "gt-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import { isEditableFocused } from "~/lib/editableFocus";
import { ComposerBanner } from "../chat/ComposerBanner";
import { ComposerQuestionOption } from "../chat/ComposerQuestionOption";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { INTENT_QUESTIONS } from "./intentQuestions";

interface Choice {
  readonly label: string;
  readonly detail: string;
  readonly note?: string;
  readonly onSelect: () => void;
}

/**
 * The question that took the place of a send. It takes the focus so that a digit answers it, while
 * Enter does nothing: somebody who pressed it twice has not read the question yet.
 */
function SendQuestion({
  heading,
  question,
  quote,
  choices,
  onCancel,
  children,
}: {
  readonly heading: string;
  readonly question: string;
  readonly quote?: string;
  readonly choices: ReadonlyArray<Choice>;
  readonly onCancel: () => void;
  readonly children?: ReactNode;
}) {
  const gt = useGT();
  const questionId = useId();
  const frameRef = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- moves focus from the message to the question that holds it once the question is on screen
  useEffect(() => frameRef.current?.focus({ preventScroll: true }), []);
  return (
    <div
      ref={frameRef}
      role="group"
      aria-labelledby={questionId}
      // Also keeps these keys from being typed into the message.
      aria-keyshortcuts={choices.map((_, index) => index + 1).join(" ")}
      tabIndex={-1}
      className="outline-none"
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onCancel();
          return;
        }
        if (event.repeat || isEditableFocused(event.target as Element)) return;
        const choice = /^[1-9]$/.test(event.key) ? choices[Number(event.key) - 1] : undefined;
        if (choice === undefined) return;
        event.preventDefault();
        choice.onSelect();
      }}
    >
      <ComposerBanner.Row className="px-4 py-1.5">
        <ComposerBanner.Content>
          <span className="min-w-0 wrap-anywhere text-muted-foreground">{heading}</span>
        </ComposerBanner.Content>
        <ComposerBanner.Actions>
          <ComposerBanner.Dismiss
            type="button"
            aria-label={gt`Back to the message`}
            title={gt`Back to the message`}
            onClick={onCancel}
          />
        </ComposerBanner.Actions>
      </ComposerBanner.Row>
      <ComposerBanner.Scroll>
        <ComposerBanner.Body className="ps-6 pe-4 pb-1.5 wrap-anywhere sm:ps-5.5">
          <p id={questionId} className="pt-0.5 text-sm text-foreground">
            {question}
          </p>
          {quote === undefined ? null : (
            <p className="mt-1.5 rounded-md bg-muted/50 px-2.5 py-1.5 whitespace-pre-wrap text-foreground/85">
              {quote}
            </p>
          )}
          {/* The rows reach past the text on the left, so their marks line up with it. */}
          <div className="-ms-2 mt-1.5 sm:-ms-1.5">
            {choices.map((choice, index) => (
              <ComposerQuestionOption
                key={choice.label}
                index={index}
                label={choice.label}
                description={choice.detail}
                note={choice.note}
                onSelect={choice.onSelect}
              />
            ))}
          </div>
          {children}
        </ComposerBanner.Body>
      </ComposerBanner.Scroll>
    </div>
  );
}

/** Asks what a message leaves open. The answer goes out as part of it, for everyone to read. */
export function IntentQuestionCard({
  gap,
  onAnswer,
  onSendAsWritten,
  onCancel,
}: {
  readonly gap: IntentGap;
  readonly onAnswer: (answer: string) => void;
  readonly onSendAsWritten: () => void;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [own, setOwn] = useState("");
  const { question, answers } = INTENT_QUESTIONS[gap];
  const sendOwn = () => {
    if (own.trim() !== "") onAnswer(own.trim());
  };
  return (
    <SendQuestion
      heading={gt`One question before it starts`}
      question={messages(question)}
      choices={answers.map(({ label, detail }, index) => {
        const answer = messages(label);
        return {
          label: answer,
          detail: messages(detail),
          ...(index === 0 ? { note: gt`Recommended` } : {}),
          onSelect: () => onAnswer(gt`${{ answer }}. ${{ detail: messages(detail) }}.`),
        };
      })}
      onCancel={onCancel}
    >
      <div className="mt-1 flex items-center gap-1.5">
        <Input
          size="sm"
          value={own}
          placeholder={gt`Or say it in your own words`}
          aria-label={gt`Your answer`}
          enterKeyHint="send"
          onChange={(event) => setOwn(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            sendOwn();
          }}
        />
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={own.trim() === ""}
          onClick={sendOwn}
        >
          <T>Send</T>
        </Button>
      </div>
      <Button
        type="button"
        size="xs"
        variant="ghost-muted"
        className="-ms-2 mt-1"
        onClick={onSendAsWritten}
      >
        <T>Send it as I wrote it</T>
      </Button>
    </SendQuestion>
  );
}

/** Says that a rule asks for a model that is not here. Nothing takes its place by itself. */
export function MissingModelCard({
  ruleText,
  wanted,
  current,
  onUseCurrent,
  onPickModel,
  onOpenRules,
  onCancel,
}: {
  readonly ruleText: string;
  readonly wanted: string;
  /** The model this conversation would have without the rule. */
  readonly current: string;
  readonly onUseCurrent: () => void;
  readonly onPickModel: () => void;
  readonly onOpenRules: () => void;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
  return (
    <SendQuestion
      heading={gt`Your rule can't be followed right now`}
      question={gt`${{ model: wanted }} is not available here. What should this conversation use?`}
      quote={ruleText}
      choices={[
        {
          label: gt`${{ model: current }}, just for this one`,
          detail: gt`Sends the message. Your rule stays as it is.`,
          onSelect: onUseCurrent,
        },
        {
          label: gt`Another model`,
          detail: gt`Opens the model list. You send the message yourself.`,
          onSelect: onPickModel,
        },
        {
          label: gt`Change the rule`,
          detail: gt`Opens your work rules. The message stays here.`,
          onSelect: onOpenRules,
        },
      ]}
      onCancel={onCancel}
    />
  );
}
