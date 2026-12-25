import type { BotSkill, BotSuggestion, EnvironmentId } from "@stego-dev/contracts";
import { T, useGT, useMessages } from "gt-react";
import { PuzzleIcon, Trash2Icon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import { useNowMinute } from "~/hooks/useNowMinute";
import { formatDayHeading } from "../../timestampFormat";
import { SettingsGroup } from "../settings/SettingsGroup";
import { Button } from "../ui/button";
import { isSkillKey, learnedFile, learnHeading, type BotFileKey } from "./botKnowledge.logic";
import { UndoLearned } from "./BotLearnCard";
import { BotSettingsLinkRow } from "./BotSettingsRows";

function KnowledgeList({
  empty,
  children,
}: {
  /** Stands in for the rows when there are none. */
  readonly empty: ReactNode;
  readonly children: ReadonlyArray<ReactNode>;
}) {
  return (
    <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto px-4 py-4">
      {children.length === 0 ? (
        <p className="py-8 text-center text-xs leading-5 text-pretty text-muted-foreground">
          {empty}
        </p>
      ) : (
        <SettingsGroup role="list" className="overflow-clip">
          {children}
        </SettingsGroup>
      )}
    </div>
  );
}

/** The ways of working a bot goes by, each on a page of its own. */
export function BotSkillsPage({
  botName,
  skills,
  editable,
  onOpen,
  onDelete,
}: {
  readonly botName: string;
  readonly skills: ReadonlyArray<BotSkill>;
  readonly editable: boolean;
  readonly onOpen: (name: string) => void;
  readonly onDelete: (name: string) => Promise<void>;
}) {
  const gt = useGT();
  const [deleting, setDeleting] = useState<string | null>(null);
  const remove = async (name: string) => {
    const confirmed = await requestConfirmDialog(gt`Delete the skill ${{ name }}?`, {
      variant: "destructive",
      confirmLabel: gt({ context: "verb, remove for good" })`Delete`,
    });
    if (confirmed !== true) return;
    setDeleting(name);
    await onDelete(name);
    setDeleting(null);
  };
  return (
    <KnowledgeList
      empty={gt`None yet. ${{ bot: botName }} suggests one when it works something out that will come up again.`}
    >
      {skills.map(({ description, name }) => (
        <div key={name} role="listitem" className="flex min-w-0 items-center pe-2">
          <BotSettingsLinkRow
            icon={<PuzzleIcon />}
            label={name}
            hint={description}
            onClick={() => onOpen(name)}
          />
          <Button
            variant="ghost-destructive"
            size="icon-xs"
            aria-label={gt`Delete the skill ${{ name }}`}
            disabled={!editable || deleting === name}
            onClick={() => void remove(name)}
          >
            <Trash2Icon aria-hidden />
          </Button>
        </div>
      ))}
    </KnowledgeList>
  );
}

/** What the owner let the bot keep, each with its way back. */
export function BotLearnedPage({
  environmentId,
  botName,
  learned,
  onUndone,
}: {
  readonly environmentId: EnvironmentId;
  readonly botName: string;
  /** The newest first. */
  readonly learned: ReadonlyArray<BotSuggestion>;
  readonly onUndone: (file: BotFileKey) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  return (
    <KnowledgeList empty={<T>No recent changes.</T>}>
      {learned.flatMap(({ createdAt, decidedAt, id, learn, title }) => {
        if (learn === undefined) return [];
        const file = learnedFile(learn);
        const day = formatDayHeading(decidedAt ?? createdAt, nowMs, messages);
        const kept =
          learn.skill ??
          (learn.file === "soul"
            ? gt`Instructions`
            : gt({ context: "what a bot remembers" })`Memory`);
        return [
          <div key={id} role="listitem" className="flex min-w-0 items-center gap-2 px-3 py-2">
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="text-sm leading-5 wrap-anywhere text-foreground">
                {learn.outside === true ? learnHeading(botName, learn, messages) : title}
              </span>
              <span className="text-xs leading-4.5 wrap-anywhere text-muted-foreground">
                {`${kept} · ${day}`}
              </span>
            </span>
            <UndoLearned
              environmentId={environmentId}
              id={id}
              onUndone={() => {
                if (!isSkillKey(file)) onUndone(file);
              }}
            />
          </div>,
        ];
      })}
    </KnowledgeList>
  );
}
