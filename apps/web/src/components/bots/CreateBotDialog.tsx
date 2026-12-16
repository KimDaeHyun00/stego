import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@stego-dev/client-runtime/state/runtime";
import { ProjectId, type Bot, type EnvironmentId, type ModelSelection } from "@stego-dev/contracts";
import { T, useGT, useMessages } from "gt-react";
import { useEffect, useId, useRef, useState } from "react";

import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "~/state/server";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { useAtomValue } from "@effect/atom-react";
import { providerInstanceEntriesFor } from "~/providerInstances";
import { BotModelPicker } from "./BotModelPicker";
import { nextDefaultBotName } from "~/state/bots";
import { BotAvatar } from "./BotAvatar";
import { BotCharacterPicker } from "./BotCharacterPicker";
import { botCharacter, botCharacters } from "./botCharacters";
import { useProjects } from "~/state/entities";
import { useAtomCommand } from "~/state/use-atom-command";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";
import { BOT_SUGGESTIONS } from "./botSuggestions";

/** Select value for the default: the bot's private workspace rather than a registered project. */
const SCRATCH_WORKSPACE_VALUE = "personal-workspace";

/**
 * The openbot-simple creation path: the name is already filled, the purpose is optional, and one
 * click on a suggestion card fills both. Everything advanced stays on the server's defaults.
 */
export function CreateBotDialog({
  environmentId,
  existingBots,
  onCreated,
  onClose,
  template,
}: {
  readonly environmentId: EnvironmentId;
  readonly existingBots: readonly Bot[];
  readonly onCreated: (bot: Bot) => void;
  readonly onClose: () => void;
  /** Copying an existing bot pre-fills everything but its history, into another workspace. */
  readonly template?: Bot | undefined;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const formId = useId();
  const nameInputRef = useRef<HTMLInputElement>(null);
  const createBot = useAtomCommand(serverEnvironment.createBot, {
    label: "bot create",
    reportFailure: false,
  });
  const existingNames = existingBots.map((bot) => bot.name);
  // Nothing exists yet — not even an archived one — so this creation names the team's master:
  // the coordinator the owner talks to, which can hand work down to teammates added later.
  const isFirstEver = template === undefined && existingBots.length === 0;
  const defaultName =
    template !== undefined ? template.name : nextDefaultBotName(existingNames, gt`New bot`);
  const [name, setName] = useState(defaultName);
  const [purpose, setPurpose] = useState(template?.purpose ?? "");
  const [workspaceValue, setWorkspaceValue] = useState<string>(SCRATCH_WORKSPACE_VALUE);
  const [planGate, setPlanGate] = useState(template?.planGate ?? false);
  // Prefer the first character nobody else wears, then walk the roster so duplicates stay rare.
  const [avatarHue, setAvatarHue] = useState<number>(
    () =>
      template?.avatarHue ??
      (
        botCharacters.find((c) => !existingBots.some((b) => botCharacter(b.avatarHue) === c)) ??
        botCharacters[existingBots.length % botCharacters.length] ??
        botCharacters[0]
      ).hue,
  );
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const projects = useProjects();
  const workspaceProjects = projects
    .filter((project) => project.environmentId === environmentId && project.isScratch !== true)
    .toSorted((a, b) => a.title.localeCompare(b.title));
  const selectedProject =
    workspaceValue === SCRATCH_WORKSPACE_VALUE
      ? null
      : (workspaceProjects.find((project) => project.id === workspaceValue) ?? null);
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const scratchAvailable = config?.scratchWorkspaceRoot !== undefined;
  const workspaceMissing =
    workspaceValue === SCRATCH_WORKSPACE_VALUE ? !scratchAvailable : selectedProject === null;
  // The personal workspace is the scratch project in disguise: copying a scratch bot into it
  // would rebind the same workspace the original already owns.
  const scratchProjectId =
    projects.find(
      (project) => project.environmentId === environmentId && project.isScratch === true,
    )?.id ?? null;
  const effectiveWorkspaceProjectId = selectedProject?.id ?? scratchProjectId;
  const copyNeedsOtherWorkspace =
    template !== undefined && effectiveWorkspaceProjectId === template.projectId;

  const settings = useEnvironmentSettings(environmentId);
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const [modelSelection, setModelSelection] = useState<ModelSelection | null>(
    template?.modelSelection ?? null,
  );
  // Null rides the project and environment defaults at dispatch — the zero-config path.
  const instanceEntries = providerInstanceEntriesFor(
    providers,
    settings,
    selectedProject?.id ?? null,
  );
  const activeInstanceId = modelSelection?.instanceId ?? instanceEntries[0]?.instanceId ?? null;

  // A filled name reads as a placeholder the first keystroke replaces, not a field to clear.
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- selects the pre-filled name's text in the DOM input once on mount
  useEffect(() => {
    nameInputRef.current?.select();
  }, []);

  const fillSuggestion = (suggestionId: string) => {
    const suggestion = BOT_SUGGESTIONS.find((entry) => entry.id === suggestionId);
    if (!suggestion) return;
    setName(resolve(suggestion.name));
    setPurpose(resolve(suggestion.purpose));
    setAvatarHue(suggestion.avatarHue);
    setError(null);
  };

  const create = async () => {
    const trimmedName = name.trim();
    if (trimmedName.length === 0 || creating || workspaceMissing || copyNeedsOtherWorkspace) return;
    setCreating(true);
    setError(null);
    const result = await createBot({
      environmentId,
      input: {
        name: trimmedName,
        ...(purpose.trim().length > 0 ? { purpose: purpose.trim() } : {}),
        ...(selectedProject !== null ? { projectId: selectedProject.id } : {}),
        ...(modelSelection !== null ? { modelSelection } : {}),
        planGate,
        avatarHue,
      },
    });
    setCreating(false);
    if (result._tag === "Success") {
      onCreated(result.value.bot);
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    const failure = squashAtomCommandFailure(result);
    setError(failure instanceof Error ? failure.message : gt`Could not create the bot.`);
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !creating) onClose();
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {isFirstEver ? <T>Name your team's master</T> : <T>Create a bot</T>}
          </DialogTitle>
          <DialogDescription>
            {isFirstEver ? (
              <T>
                The first bot becomes the master: the coordinator you talk to. It can hand work to
                teammates you add later and report back when they finish.
              </T>
            ) : (
              <T>A named teammate you hand work to. It runs tasks one at a time, in order.</T>
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            id={formId}
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void create();
            }}
          >
            <div className="grid gap-1.5">
              <span className="text-xs font-medium text-muted-foreground">
                <T>Or start from a suggestion</T>
              </span>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {BOT_SUGGESTIONS.map((suggestion) => (
                  <button
                    key={suggestion.id}
                    type="button"
                    onClick={() => fillSuggestion(suggestion.id)}
                    aria-label={resolve(suggestion.name)}
                    className={cn(
                      "flex cursor-pointer items-center gap-2 rounded-lg border border-border px-2.5 py-2 text-left text-xs font-medium text-foreground/80 transition-colors motion-reduce:transition-none",
                      "hover:border-foreground/25 hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none",
                    )}
                  >
                    <BotAvatar hue={suggestion.avatarHue} className="size-8 shrink-0" />
                    <span className="min-w-0 truncate">{resolve(suggestion.name)}</span>
                  </button>
                ))}
              </div>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`${formId}-name`}>
                <T>Name</T>
              </Label>
              <Input
                id={`${formId}-name`}
                ref={nameInputRef}
                value={name}
                onChange={(event) => {
                  setName(event.target.value);
                  setError(null);
                }}
                autoComplete="off"
              />
            </div>
            <div className="grid gap-1.5">
              <Label>
                <T>Bot character</T>
              </Label>
              <BotCharacterPicker hue={avatarHue} onSelect={setAvatarHue} disabled={creating} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`${formId}-purpose`}>
                <T>Purpose</T>{" "}
                <span className="font-normal text-muted-foreground">
                  <T>optional</T>
                </span>
              </Label>
              <Textarea
                id={`${formId}-purpose`}
                value={purpose}
                onChange={(event) => setPurpose(event.target.value)}
                placeholder={gt`What should this bot do when you hand it work?`}
                rows={3}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`${formId}-workspace`}>
                <T>Workspace</T>
              </Label>
              <Select
                value={workspaceMissing ? null : workspaceValue}
                onValueChange={(value) => {
                  if (!value) return;
                  setWorkspaceValue(value);
                  setError(null);
                  // A target tied to the previous workspace's accounts must not follow the bot
                  // into one where that account does not exist.
                  if (modelSelection !== null) {
                    const nextProjectId =
                      value === SCRATCH_WORKSPACE_VALUE ? null : ProjectId.make(value);
                    const nextEntries = providerInstanceEntriesFor(
                      providers,
                      settings,
                      nextProjectId,
                    );
                    if (
                      !nextEntries.some((entry) => entry.instanceId === modelSelection.instanceId)
                    ) {
                      setModelSelection(null);
                    }
                  }
                }}
                items={[
                  ...(scratchAvailable
                    ? [{ value: SCRATCH_WORKSPACE_VALUE, label: gt`Personal workspace` }]
                    : []),
                  ...workspaceProjects.map((project) => ({
                    value: project.id as string,
                    label: project.title as string,
                  })),
                ]}
              >
                <SelectTrigger id={`${formId}-workspace`} size="sm">
                  <SelectValue placeholder={gt`Choose a project`} />
                </SelectTrigger>
                <SelectPopup>
                  {scratchAvailable ? (
                    <SelectItem value={SCRATCH_WORKSPACE_VALUE}>
                      <T>Personal workspace</T>
                    </SelectItem>
                  ) : null}
                  {workspaceProjects.map((project) => (
                    <SelectItem key={project.id} value={project.id}>
                      {project.title}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              <p className="text-xs text-muted-foreground">
                {workspaceMissing ? (
                  workspaceProjects.length === 0 && !scratchAvailable ? (
                    gt`Add a project`
                  ) : null
                ) : copyNeedsOtherWorkspace ? (
                  <T>A copy must start in a different workspace than the original bot.</T>
                ) : selectedProject !== null ? (
                  selectedProject.workspaceRoot
                ) : (
                  <T>
                    Files the bot works on live in its own private folder, separate from your
                    projects. Pick a project if the work should happen there.
                  </T>
                )}
              </p>
            </div>
            <div className="grid gap-1.5">
              <Label id={`${formId}-model-label`}>
                <T>Model</T>{" "}
                <span className="font-normal text-muted-foreground">
                  <T>optional</T>
                </span>
              </Label>
              <div className="flex items-center gap-2" aria-labelledby={`${formId}-model-label`}>
                {activeInstanceId !== null ? (
                  <BotModelPicker
                    environmentId={environmentId}
                    projectId={selectedProject?.id ?? null}
                    value={modelSelection}
                    onChange={setModelSelection}
                  />
                ) : (
                  <span className="text-xs text-muted-foreground">
                    <T>No providers yet. The bot uses whatever you connect later.</T>
                  </span>
                )}
              </div>
              <p className="text-xs text-muted-foreground">
                <T>
                  Automatic rides the project and environment defaults. Pick a model or account only
                  when this bot should always use it.
                </T>
              </p>
            </div>
            <label
              htmlFor={`${formId}-plan-gate`}
              className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-border/70 px-3 py-2"
            >
              <span className="min-w-0">
                <span className="block text-sm font-medium text-foreground">
                  <T>Require plan approval</T>
                </span>
                <span className="block text-xs text-muted-foreground">
                  <T>The bot submits a plan and waits for approval before changing files.</T>
                </span>
              </span>
              <Switch
                id={`${formId}-plan-gate`}
                checked={planGate}
                onCheckedChange={(checked) => setPlanGate(checked === true)}
              />
            </label>
            {error !== null ? (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            ) : null}
          </form>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={creating}>
            <T>Cancel</T>
          </Button>
          <Button
            type="submit"
            form={formId}
            disabled={
              name.trim().length === 0 || creating || workspaceMissing || copyNeedsOtherWorkspace
            }
            data-slot="dialog-action"
          >
            {creating ? gt`Creating…` : gt`Create bot`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
