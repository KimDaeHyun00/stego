import {
  BOT_SOUL_LIMIT,
  BOT_SUGGESTION_ASK_MAX_LENGTH,
  BOT_SUGGESTION_TITLE_MAX_LENGTH,
  type BotHireMember,
  type EnvironmentId,
} from "@stego-dev/contracts";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { resolveRuntimeModeOption } from "../chat/runtimeModeConfig";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogAction,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { PromptBox, PromptBoxName, PromptBoxText } from "../ui/prompt-box";
import { BotAvatar } from "./BotAvatar";
import { BotModelPicker } from "./BotModelPicker";
import { BOT_FILE_NAME } from "./botKnowledge.logic";
import { BotRoleTag } from "./BotStatus";
import { MarkdownPage } from "./MarkdownPage";

/**
 * One proposed bot in full, to change before it exists. That its instructions stand here complete
 * and are never cut follows the proposed bot of CopilotKit's OpenBot (MIT).
 */
export function BotHireMemberDialog({
  environmentId,
  id,
  member,
  leads,
  readOnly,
  onChange,
  onLeaveOut,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  /** Tells its instructions from the other Markdown on the screen. */
  readonly id: string;
  readonly member: BotHireMember;
  readonly leads: boolean;
  readonly readOnly: boolean;
  readonly onChange: (edit: Partial<BotHireMember>) => void;
  /** Null where the proposal can only be refused as a whole, and for one that is out already. */
  readonly onLeaveOut: (() => void) | null;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  // A cleared field takes back what stood there, so the proposal can be approved at any time.
  const [before] = useState(member);
  const [name, setName] = useState(member.name);
  const [purpose, setPurpose] = useState(member.purpose);
  const [editing, setEditing] = useState(false);
  const { reason, runtimeMode, soul } = member;

  const rename = (typed: string) => {
    setName(typed);
    const next = typed.trim() || before.name;
    const heading = `# ${member.name}`;
    onChange({
      name: next,
      soul:
        soul === heading || soul.startsWith(`${heading}\n`)
          ? `# ${next}${soul.slice(heading.length)}`
          : soul,
    });
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <div className="flex min-w-0 items-center gap-3 pe-6">
            {member.avatarHue === undefined ? null : (
              <BotAvatar hue={member.avatarHue} still className="size-10" />
            )}
            <DialogTitle>{member.name}</DialogTitle>
            <BotRoleTag role={leads ? "master" : "teammate"} name={member.name} />
          </div>
        </DialogHeader>
        <DialogPanel>
          <PromptBox>
            <PromptBoxName
              aria-label={gt`Name`}
              placeholder={before.name}
              maxLength={BOT_SUGGESTION_TITLE_MAX_LENGTH}
              value={name}
              disabled={readOnly}
              onChange={(event) => rename(event.target.value)}
            />
            <PromptBoxText
              aria-label={gt`Purpose`}
              placeholder={before.purpose}
              rows={3}
              maxLength={BOT_SUGGESTION_ASK_MAX_LENGTH}
              value={purpose}
              disabled={readOnly}
              onChange={(event) => {
                setPurpose(event.target.value);
                onChange({ purpose: event.target.value.trim() || before.purpose });
              }}
            />
          </PromptBox>
          <div className="flex min-w-0 flex-col items-start gap-1.5 text-xs leading-5 text-muted-foreground">
            <BotModelPicker
              framed
              environmentId={environmentId}
              projectId={member.projectId}
              value={member.modelSelection}
              disabled={readOnly}
              // The reason speaks for the AI that was proposed.
              onChange={(modelSelection) => onChange({ modelSelection, reason: "" })}
            />
            {reason === "" ? null : <p className="px-1 text-pretty wrap-anywhere">{reason}</p>}
            {runtimeMode === undefined ? null : (
              <p className="px-1">
                {gt`Permission mode: ${{ mode: resolveRuntimeModeOption(runtimeMode).label }}`}
              </p>
            )}
          </div>
          {readOnly && soul === "" ? null : (
            <section className="flex min-w-0 flex-col gap-1.5">
              <h3 className="flex items-baseline gap-1.5 px-1 text-xs font-medium text-muted-foreground">
                <T>Instructions</T>
                <span className="font-normal">{BOT_FILE_NAME.soul}</span>
              </h3>
              <div className="flex h-72 min-w-0 flex-col glass-panel overflow-hidden rounded-xl">
                <MarkdownPage
                  id={id}
                  name={BOT_FILE_NAME.soul}
                  text={soul}
                  draft={soul}
                  maxLength={BOT_SOUL_LIMIT}
                  editing={editing}
                  readOnly={readOnly}
                  asWritten
                  onModeChange={setEditing}
                  onDraftChange={(draft) => onChange({ soul: draft })}
                />
              </div>
            </section>
          )}
        </DialogPanel>
        <DialogFooter>
          {onLeaveOut === null ? null : (
            <Button variant="outline" onClick={onLeaveOut}>
              <T context="button, takes one bot out of a proposed team">Leave out</T>
            </Button>
          )}
          <DialogAction onClick={onClose}>
            <T>Done</T>
          </DialogAction>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
