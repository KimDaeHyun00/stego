import type { Bot, EnvironmentId } from "@stego-dev/contracts";
import { formatReadToolLabel } from "@stego-dev/shared/toolActivityCopy";
import { T, msg, useGT, useMessages } from "gt-react";
import { useState, type ReactNode } from "react";

import type { MessageResolver } from "~/i18n/messages";
import { botComposerDraftKey, getBotDraft, type BotActivity } from "~/state/bots";
import { BotAvatar } from "./BotAvatar";
import { BotDemoTurn, type DemoTurn } from "./BotDemoTurn";
import { botToneStyle } from "./BotMessage";
import { botLine, CHIEF_RECIPE, recipeAskKind, recipeOfBot } from "./botRecipes";
import { BotStarterRows, type BotStarter } from "./BotStarterRows";

/** A first line, and the steps a bot would take for it. */
interface Starter extends BotStarter {
  readonly steps: (resolve: MessageResolver) => DemoTurn["steps"];
  /** How it is best sent, where that matters. */
  readonly kind?: "chat" | "task";
}

const reading = (path: string) => (resolve: MessageResolver) => ({
  mark: "scanning" as const,
  label: formatReadToolLabel(path, 0, resolve),
});
const running = (program: string) => (resolve: MessageResolver) => ({
  mark: "running" as const,
  label: resolve(msg`Running ${{ program }}`),
});
const thinking = (resolve: MessageResolver) => ({
  mark: "thinking" as const,
  label: resolve(msg("Thinking")),
});
const writing = (resolve: MessageResolver) => ({
  mark: "writing" as const,
  label: resolve(msg({ context: "a bot is writing its reply" })`Writing`),
});
const inOrder =
  (...steps: ReadonlyArray<(resolve: MessageResolver) => DemoTurn["steps"][number]>) =>
  (resolve: MessageResolver) =>
    steps.map((step) => step(resolve));

const TEAM_STARTER: Starter = {
  id: "team",
  label: msg`Split a goal across the team`,
  prompt: msg`Break this goal into tasks and hand each one to the right teammate: `,
  steps: inOrder(thinking, (resolve) => ({
    mark: "team",
    label: resolve(msg({ context: "bot sidebar row status" })`Working`),
  })),
};

/** The master works in no project, so what the others are asked says nothing to it. */
const CHIEF_STARTERS: ReadonlyArray<Starter> = [
  {
    id: "captains",
    label: msg`Add a captain to a project`,
    prompt: msg`Add a captain to each of these projects, on the AI I name: `,
    kind: "chat",
    steps: inOrder(thinking, writing),
  },
  {
    id: "goal",
    label: msg`Hand out a goal`,
    prompt: msg`Give this to the captain of the project it belongs to, and tell me when it is done: `,
    kind: "chat",
    steps: inOrder(thinking, (resolve) => ({
      mark: "team",
      label: resolve(msg({ context: "bot sidebar row status" })`Working`),
    })),
  },
  {
    id: "standing",
    label: msg`How do my projects stand?`,
    prompt: msg`Tell me in a few lines what every captain is working on, what is done and what waits for me.`,
    kind: "chat",
    steps: inOrder(thinking, writing),
  },
];

const STARTERS: ReadonlyArray<Starter> = [
  {
    id: "intro",
    label: msg`What can you do for me?`,
    prompt: msg`What can you do for me in this project? Give me three concrete examples.`,
    steps: inOrder(reading("README.md"), thinking, writing),
  },
  {
    id: "tour",
    label: msg`Explain this project`,
    prompt: msg`Look through this project and explain how it is put together, in plain words.`,
    steps: inOrder(reading("README.md"), reading("src/index.ts"), writing),
  },
  {
    id: "review",
    label: msg`Review my latest changes`,
    prompt: msg`Review my latest changes and tell me what could break.`,
    steps: inOrder(running("git"), reading("src/app.ts"), writing),
  },
  {
    id: "bug",
    label: msg`Track down a bug`,
    prompt: msg`Find the cause of this bug and suggest a fix: `,
    steps: inOrder(running("npm"), reading("src/app.ts"), thinking, writing),
  },
];

/** A bot nobody has written to yet: who it is, how it works, and a first line to start from. */
export function BotEmptyConversation({
  environmentId,
  bot,
  activity,
  canWrite,
  onPickStarter,
  children,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: Bot;
  readonly activity: BotActivity;
  readonly canWrite: boolean;
  readonly onPickStarter: (prompt: string, kind: "chat" | "task" | undefined) => void;
  readonly children?: ReactNode;
}) {
  const gt = useGT();
  const messages = useMessages();
  const archived = bot.archivedAt !== null;
  // A master proposes the team first, also one whose instructions were rewritten.
  const recipe = recipeOfBot(bot, messages) ?? (bot.role === "chief" ? CHIEF_RECIPE : undefined);
  const line = botLine(bot, messages);
  // A new bot's first task already stands in the composer. The rows are for something else then.
  const [askWaits] = useState(
    () =>
      recipe !== undefined &&
      getBotDraft(botComposerDraftKey(environmentId, bot.id, recipeAskKind(recipe))).text ===
        messages(recipe.ask),
  );
  const starters: ReadonlyArray<Starter> = [
    ...(recipe === undefined || askWaits
      ? []
      : [
          {
            id: recipe.id,
            label: recipe.ask,
            prompt: recipe.ask,
            kind: recipeAskKind(recipe),
            steps: inOrder(running("git"), thinking, writing),
          },
        ]),
    ...(bot.role === "chief"
      ? CHIEF_STARTERS
      : bot.role === "master"
        ? [TEAM_STARTER, ...STARTERS]
        : STARTERS),
  ].slice(0, 4);
  // Round counts the shows, so the same first line can be acted out twice in a row.
  const [shown, setShown] = useState({ id: starters[0]!.id, round: 0 });
  const starter = starters.find((entry) => entry.id === shown.id) ?? starters[0]!;
  const next = starters[(starters.indexOf(starter) + 1) % starters.length]!;
  const open = !archived && canWrite;
  return (
    <div className="scrollbar-gutter-both flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div
        style={botToneStyle(bot.avatarHue)}
        className="bot-tone m-auto flex w-full max-w-lg min-w-0 flex-col items-center gap-7 px-4 py-8"
      >
        <div className="flex flex-col items-center gap-4 text-center">
          <BotAvatar
            hue={bot.avatarHue}
            activity={activity}
            face={archived ? "sleeping" : undefined}
            className="size-16"
            large
          />
          <div className="flex flex-col gap-1.5">
            <h2 className="flex flex-col text-xl leading-7 font-medium tracking-tight text-balance text-foreground">
              {archived ? (
                gt`${{ bot: bot.name }} is archived`
              ) : (
                <>
                  <span className="text-muted-foreground">{gt`Hi, I'm ${{ bot: bot.name }}.`}</span>
                  <span>{gt`What should I take on?`}</span>
                </>
              )}
            </h2>
            {archived ? (
              <p className="text-sm leading-6 text-pretty text-muted-foreground">
                <T>This bot is archived. Unarchive it to hand it work.</T>
              </p>
            ) : line === null ? null : (
              <p className="max-w-md text-sm leading-6 text-pretty text-muted-foreground">{line}</p>
            )}
          </div>
        </div>
        {open ? (
          <>
            <BotDemoTurn
              hue={bot.avatarHue}
              turn={{
                id: `${shown.round}:${starter.id}`,
                ask: messages(starter.label),
                steps: starter.steps(messages),
              }}
              onEnd={() => setShown({ id: next.id, round: shown.round + 1 })}
            />
            <BotStarterRows
              starters={starters}
              shownId={starter.id}
              onPick={(picked) =>
                onPickStarter(
                  messages(picked.prompt),
                  starters.find((entry) => entry.id === picked.id)?.kind,
                )
              }
              onPreview={(previewed) => {
                if (previewed.id !== starter.id) {
                  setShown({ id: previewed.id, round: shown.round + 1 });
                }
              }}
              className="w-full max-w-md"
            />
          </>
        ) : null}
        <div className="w-full max-w-md empty:hidden">{children}</div>
      </div>
    </div>
  );
}
