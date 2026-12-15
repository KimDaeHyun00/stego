import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@stego-dev/client-runtime/state/runtime";
import type { Bot, EnvironmentId, ModelSelection } from "@stego-dev/contracts";
import { createModelSelection } from "@stego-dev/shared/model";
import { T, useGT, useMessages } from "gt-react";
import { useEffect, useId, useRef, useState } from "react";

import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "~/state/server";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { useAtomValue } from "@effect/atom-react";
import { providerInstanceEntriesFor } from "~/providerInstances";
import { getCustomModelOptionsByInstance } from "~/modelSelection";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { nextDefaultBotName } from "~/state/bots";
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
  existingNames,
  onCreated,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly existingNames: ReadonlyArray<string>;
  readonly onCreated: (bot: Bot) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const formId = useId();
  const nameInputRef = useRef<HTMLInputElement>(null);
  const createBot = useAtomCommand(serverEnvironment.createBot, {
    label: "bot create",
    reportFailure: false,
  });
  const defaultName = nextDefaultBotName(existingNames, gt`New bot`);
  const [name, setName] = useState(defaultName);
  const [purpose, setPurpose] = useState("");
  const [workspaceValue, setWorkspaceValue] = useState<string>(SCRATCH_WORKSPACE_VALUE);
  const [planGate, setPlanGate] = useState(false);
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

  const settings = useEnvironmentSettings(environmentId);
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const [modelSelection, setModelSelection] = useState<ModelSelection | null>(null);
  // Null rides the project and environment defaults at dispatch — the zero-config path.
  const instanceEntries = providerInstanceEntriesFor(
    providers,
    settings,
    selectedProject?.id ?? null,
  );
  const activeInstanceId = modelSelection?.instanceId ?? instanceEntries[0]?.instanceId ?? null;
  const modelOptionsByInstance = getCustomModelOptionsByInstance(
    settings,
    providers,
    activeInstanceId,
    modelSelection?.model ?? null,
  );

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
    setError(null);
  };

  const create = async () => {
    const trimmedName = name.trim();
    if (trimmedName.length === 0 || creating) return;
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
            <T>Create a bot</T>
          </DialogTitle>
          <DialogDescription>
            <T>A named teammate you hand work to. It runs tasks one at a time, in order.</T>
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
                value={workspaceValue}
                onValueChange={(value) => {
                  if (!value) return;
                  setWorkspaceValue(value);
                }}
                items={[
                  { value: SCRATCH_WORKSPACE_VALUE, label: gt`Personal workspace` },
                  ...workspaceProjects.map((project) => ({
                    value: project.id as string,
                    label: project.title as string,
                  })),
                ]}
              >
                <SelectTrigger id={`${formId}-workspace`} size="sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value={SCRATCH_WORKSPACE_VALUE}>
                    <T>Personal workspace</T>
                  </SelectItem>
                  {workspaceProjects.map((project) => (
                    <SelectItem key={project.id} value={project.id}>
                      {project.title}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              <p className="text-xs text-muted-foreground">
                {selectedProject !== null ? (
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
                  <ProviderModelPicker
                    environmentId={environmentId}
                    activeInstanceId={activeInstanceId}
                    model={modelSelection?.model ?? ""}
                    lockedProvider={null}
                    instanceEntries={instanceEntries}
                    modelOptionsByInstance={modelOptionsByInstance}
                    isComposerOwned={false}
                    {...(modelSelection === null ? { triggerLabel: gt`Automatic` } : {})}
                    onInstanceModelChange={(instanceId, model, selection) => {
                      const next = createModelSelection(instanceId, model);
                      setModelSelection(
                        selection?.poolId === undefined
                          ? next
                          : { ...next, poolId: selection.poolId },
                      );
                    }}
                  />
                ) : (
                  <span className="text-xs text-muted-foreground">
                    <T>No providers yet. The bot uses whatever you connect later.</T>
                  </span>
                )}
                {modelSelection !== null ? (
                  <button
                    type="button"
                    className="text-xs text-muted-foreground underline-offset-2 hover:underline"
                    onClick={() => setModelSelection(null)}
                  >
                    <T>Use automatic</T>
                  </button>
                ) : null}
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
                    className={cn(
                      "cursor-pointer rounded-lg border border-border px-2.5 py-2 text-left text-xs font-medium text-foreground/80 transition-colors motion-reduce:transition-none",
                      "hover:border-foreground/25 hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none",
                    )}
                  >
                    {resolve(suggestion.name)}
                  </button>
                ))}
              </div>
            </div>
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
            disabled={name.trim().length === 0 || creating}
            data-slot="dialog-action"
          >
            {creating ? gt`Creating…` : gt`Create bot`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
