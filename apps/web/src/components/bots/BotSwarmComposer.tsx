import type { EnvironmentProject } from "@stego-dev/client-runtime/state/models";
import { AuthOrchestrationOperateScope, type Bot, type EnvironmentId } from "@stego-dev/contracts";
import { T, msg, useGT, useMessages } from "gt-react";
import { GitBranchIcon } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";

import { useEnvironmentSettings } from "~/hooks/useSettings";
import {
  botComposerParentKey,
  clearSwarmDraft,
  patchSwarmDraft,
  useSwarmDraft,
} from "~/state/bots";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScopeDenied } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { ComposerSurface } from "../chat/ComposerSurface";
import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { reportBotActionFailure } from "./BotDetailHeader";
import { botToneStyle } from "./BotMessage";
import { BotStarterRows, type BotStarter } from "./BotStarterRows";
import { BotSwarmDemo } from "./BotSwarmDemo";
import { swarmModelLabel } from "./botSwarmModels";
import { newSwarmIdempotencyKey } from "./masterSwarm.logic";

const IDEAS: ReadonlyArray<BotStarter> = [
  {
    id: "feature",
    label: msg`Build a feature end to end`,
    prompt: msg`Build this feature end to end, with its server side, screens and tests: `,
  },
  {
    id: "refactor",
    label: msg`Refactor side by side`,
    prompt: msg`Refactor these areas side by side without changing what they do: `,
  },
  {
    id: "tests",
    label: msg`Fill the gaps in the tests`,
    prompt: msg`Find the untested parts of these areas and cover each one: `,
  },
];

/** Why no swarm can start, in the order a person would ask about them. */
type Block = "archived" | "permission" | "project" | "loading" | "no-models" | "no-model";

function swarmBlock(input: {
  readonly bot: Bot;
  readonly readOnly: boolean;
  readonly canOperate: boolean;
  readonly hasProject: boolean;
  readonly providersLoaded: boolean;
  readonly noModelsConnected: boolean;
}): Block | null {
  if (input.bot.archivedAt !== null) return "archived";
  if (input.readOnly) return "permission";
  if (!input.hasProject) return "project";
  if (!input.canOperate || !input.providersLoaded) return "loading";
  if (input.noModelsConnected) return "no-models";
  return input.bot.modelSelection == null ? "no-model" : null;
}

function BlockNote({ block }: { readonly block: Block }) {
  switch (block) {
    case "archived":
      return <T>This bot is archived. Unarchive it to hand the swarm work.</T>;
    case "permission":
      return <T>You do not have permission to run bots on this environment.</T>;
    case "project":
      return <T>This bot is not bound to a project, so the swarm has nowhere to work.</T>;
    case "no-models":
      return (
        <T>
          No models are connected, so the swarm cannot run yet. Connect or enable a provider in
          settings.
        </T>
      );
    case "no-model":
      return (
        <T>
          The master bot needs a model selection. Pick a model, account pool, or fallback chain for
          this bot first.
        </T>
      );
    case "loading":
      return null;
  }
}

const baseRefKey = (environmentId: string, botId: string) =>
  `t3code:bots:swarm-baseref:${environmentId}:${botId}`;

function readRememberedBaseRef(environmentId: string, botId: string): string {
  try {
    return localStorage.getItem(baseRefKey(environmentId, botId)) ?? "";
  } catch {
    return "";
  }
}

function rememberBaseRef(environmentId: string, botId: string, baseRef: string) {
  try {
    localStorage.setItem(baseRefKey(environmentId, botId), baseRef);
  } catch {}
}

/**
 * Where a swarm starts: the request in the owner's words, and the base ref every worker's
 * worktree starts from. That one is asked for, because a wrong guess branches the wrong truth.
 */
export function BotSwarmComposer({
  bot,
  environmentId,
  workspaceProject,
  canOperate,
  providersLoaded,
  noModelsConnected,
  onStarted,
}: {
  readonly bot: Bot;
  readonly environmentId: EnvironmentId;
  readonly workspaceProject: EnvironmentProject | undefined;
  readonly canOperate: boolean;
  readonly providersLoaded: boolean;
  readonly noModelsConnected: boolean;
  readonly onStarted: (runId: string, request: string) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const settings = useEnvironmentSettings(environmentId);
  const draftKey = botComposerParentKey(environmentId, bot.id);
  const draft = useSwarmDraft(draftKey);
  const { request, sending } = draft;
  const [lastBaseRef] = useState(() => readRememberedBaseRef(environmentId, bot.id));
  const baseRef = draft.baseRef ?? lastBaseRef;
  const textRef = useRef<HTMLTextAreaElement | null>(null);
  const baseRefRef = useRef<HTMLInputElement | null>(null);
  const startSwarm = useAtomCommand(serverEnvironment.startMasterSwarm, {
    label: "master swarm start",
    reportFailure: false,
  });
  const readOnly = useEnvironmentScopeDenied(environmentId, AuthOrchestrationOperateScope);
  const block = swarmBlock({
    bot,
    readOnly,
    canOperate,
    hasProject: workspaceProject !== undefined,
    providersLoaded,
    noModelsConnected,
  });
  const words = request.trim();
  const ref = baseRef.trim();
  const ready = words !== "" && ref !== "" && block === null && !sending;
  const modelLabel = swarmModelLabel(
    bot.modelSelection,
    settings?.providerPools ?? {},
    settings?.providerFailoverChains ?? {},
  );

  const write = (text: string) =>
    patchSwarmDraft(draftKey, { request: text, idempotencyKey: null });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (words !== "" && ref === "") baseRefRef.current?.focus();
    if (!ready) return;
    const idempotencyKey = draft.idempotencyKey ?? newSwarmIdempotencyKey();
    patchSwarmDraft(draftKey, { idempotencyKey, sending: true });
    const result = await startSwarm({
      environmentId,
      input: { botId: bot.id, request: words, baseRef: ref, idempotencyKey },
    }).finally(() => patchSwarmDraft(draftKey, { sending: false }));
    if (result._tag === "Success") {
      rememberBaseRef(environmentId, bot.id, ref);
      clearSwarmDraft(draftKey);
      onStarted(result.value.runId, words);
      return;
    }
    reportBotActionFailure(result, gt`Could not start the swarm.`);
  };

  return (
    <div className="scrollbar-gutter-both flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div
        style={botToneStyle(bot.avatarHue)}
        className="bot-tone m-auto flex w-full max-w-2xl min-w-0 flex-col gap-6 px-4 py-6 sm:px-6"
      >
        <BotSwarmDemo
          masterHue={bot.avatarHue}
          masterLabel={bot.name}
          playing={request === "" && !sending}
        />
        <div className="flex flex-col items-center gap-1.5 text-center">
          <h2 className="text-xl leading-7 font-medium tracking-tight text-balance text-foreground">
            <T>Give the whole team one goal</T>
          </h2>
          <p className="max-w-lg text-sm leading-6 text-pretty text-muted-foreground">
            {gt`${{ bot: bot.name }} splits it into jobs that run side by side, each in its own worktree. Nobody starts before you approve the plan.`}
          </p>
        </div>
        <form aria-label={gt`New swarm request`} onSubmit={(event) => void submit(event)}>
          <ComposerSurface.Shell>
            <ComposerSurface.Host className="focus-within:after:border-primary/60">
              <ComposerSurface.Body className="text-base **:[textarea]:resize-none sm:text-sm">
                <Textarea
                  ref={textRef}
                  unstyled
                  value={request}
                  onChange={(event) => write(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
                    if (event.nativeEvent.isComposing) return;
                    event.preventDefault();
                    event.currentTarget.form?.requestSubmit();
                  }}
                  rows={3}
                  disabled={sending}
                  placeholder={gt`Describe the work to split across the team…`}
                  aria-label={gt`Swarm request`}
                  className="flex w-full"
                />
              </ComposerSurface.Body>
              <ComposerSurface.Footer className="flex-wrap gap-2 px-3 pb-3">
                <InputGroup className="max-sm:w-full sm:w-52">
                  <InputGroupAddon>
                    <GitBranchIcon aria-hidden />
                  </InputGroupAddon>
                  <InputGroupInput
                    ref={baseRefRef}
                    value={baseRef}
                    onChange={(event) =>
                      patchSwarmDraft(draftKey, {
                        baseRef: event.target.value,
                        idempotencyKey: null,
                      })
                    }
                    disabled={sending}
                    placeholder={gt`origin/main`}
                    aria-label={gt`Base ref`}
                    font="mono"
                  />
                </InputGroup>
                <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                  {[workspaceProject?.title, modelLabel].filter(Boolean).join(" · ")}
                </span>
                <Button type="submit" size="sm-touch" disabled={!ready}>
                  {sending ? <Spinner size="xs" /> : null}
                  <T>Start swarm</T>
                </Button>
              </ComposerSurface.Footer>
            </ComposerSurface.Host>
          </ComposerSurface.Shell>
          {block === null || block === "loading" ? (
            <p className="px-1 pt-2 text-xs leading-5 text-muted-foreground">
              <T>Every worker starts from the branch you name here.</T>
            </p>
          ) : (
            <p role="note" className="px-1 pt-2 text-xs leading-5 text-warning-foreground">
              <BlockNote block={block} />
            </p>
          )}
        </form>
        {block !== null && block !== "loading" ? null : (
          <BotStarterRows
            starters={IDEAS}
            disabled={sending}
            onPick={(idea) => {
              // An idea opens the request; the goal already written stays behind it.
              const opening = IDEAS.map((other) => messages(other.prompt)).find((prompt) =>
                request.startsWith(prompt),
              );
              const text = `${messages(idea.prompt)}${request.slice(opening?.length ?? 0)}`;
              write(text);
              requestAnimationFrame(() => {
                textRef.current?.focus();
                textRef.current?.setSelectionRange(text.length, text.length);
              });
            }}
          />
        )}
      </div>
    </div>
  );
}
