import type {
  Bot,
  BotFileKind,
  BotRoutineId,
  BotSwarmRoute,
  BotTaskUsage,
  BotUsageSummary,
  EnvironmentId,
  ModelSelection,
  RuntimeMode,
} from "@stego-dev/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@stego-dev/client-runtime/state/runtime";
import { T, useGT } from "gt-react";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  BrainIcon,
  CalendarClockIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CrownIcon,
  FileTextIcon,
  GaugeIcon,
  NotebookPenIcon,
  PencilIcon,
  PlusIcon,
  ScanSearchIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { serverEnvironment } from "~/state/server";
import { usesWriterModelForReview } from "~/state/bots";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomValue } from "@effect/atom-react";

import { useAtomCommand } from "~/state/use-atom-command";
import ChatMarkdown from "../ChatMarkdown";
import { RightPanelSheet } from "../RightPanelSheet";
import { SettingsGroup } from "../settings/SettingsGroup";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Input } from "../ui/input";
import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "../ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Switch } from "../ui/switch";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { toastManager } from "../ui/toast";
import { BotAvatar } from "./BotAvatar";
import { BotRoutineEditorPage, BotRoutinesListPage } from "./BotRoutines";
import { BotRoutineSummary } from "./BotRoutineSummary";
import { BotCharacterPicker } from "./BotCharacterPicker";
import { BotModelPicker } from "./BotModelPicker";
import { BotUsagePage, formatTokensCompact } from "./BotUsagePage";
import { BotLookAroundPage, lookAroundCadenceLabel, useEveryLabels } from "./BotLookAroundPage";
import { resolveRuntimeModeOption, runtimeModeOptions } from "../chat/runtimeModeConfig";

interface FileState {
  /** The bytes on disk when the editor last read or successfully wrote them. */
  readonly disk: string;
  /** The owner's working text; equal to disk outside an edit. */
  readonly draft: string;
  readonly editing: boolean;
  readonly saving: boolean;
  /** The disk moved under the open editor and the last save was refused. */
  readonly conflict: boolean;
}

const FILE_LABEL: Record<BotFileKind, string> = {
  soul: "SOUL.md",
  memory: "MEMORY.md",
};

const BOT_SWARM_ROUTE_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/;
const BOT_SWARM_ROUTE_ID_MAX_LENGTH = 64;
const BOT_SWARM_ROUTE_LABEL_MAX_LENGTH = 80;
const BOT_SWARM_ROUTE_DESCRIPTION_MAX_LENGTH = 240;
const BOT_SWARM_ROUTES_MAX_COUNT = 16;

function deriveSwarmRouteId(label: string, existingIds?: ReadonlySet<string>): string {
  const trimmed = label.trim();
  if (trimmed.length === 0) return "";
  const slug = trimmed
    .toLowerCase()
    .replace(/[^a-z0-9_.:-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/-+$/, "")
    .slice(0, BOT_SWARM_ROUTE_ID_MAX_LENGTH);
  if (slug.length > 0) {
    if (!existingIds || !existingIds.has(slug)) return slug;
    for (let suffix = 2; suffix <= BOT_SWARM_ROUTES_MAX_COUNT + 16; suffix += 1) {
      const suffixText = `-${suffix}`;
      const candidate = `${slug.slice(0, BOT_SWARM_ROUTE_ID_MAX_LENGTH - suffixText.length)}${suffixText}`;
      if (!existingIds.has(candidate)) return candidate;
    }
    return slug;
  }
  for (let index = 1; index <= BOT_SWARM_ROUTES_MAX_COUNT + 16; index += 1) {
    const candidate = `route-${index}`;
    if (!existingIds || !existingIds.has(candidate)) return candidate;
  }
  return "route-1";
}

type SheetPage = "root" | BotFileKind | "routines" | "routine-editor" | "usage" | "look-around";

function BotFileCard({
  file,
  state,
  readOnly = false,
  onModeChange,
  onDraftChange,
  onSave,
  onReload,
  onOverwrite,
}: {
  readonly file: BotFileKind;
  readonly state: FileState | null;
  readonly readOnly?: boolean;
  readonly onModeChange: (editing: boolean) => void;
  readonly onDraftChange: (draft: string) => void;
  readonly onSave: () => void;
  readonly onReload: () => void;
  readonly onOverwrite: () => void;
}) {
  const gt = useGT();
  if (state === null) {
    return (
      <div className="rounded-xl border border-border/60 p-4">
        <p className="font-mono text-xs text-muted-foreground">{FILE_LABEL[file]}</p>
        <p className="mt-3 text-sm text-muted-foreground">
          <T>Loading…</T>
        </p>
      </div>
    );
  }

  const dirty = state.draft !== state.disk;
  return (
    <section className="rounded-xl border border-border/60">
      <header className="flex items-center gap-2 border-b border-border/60 px-3 py-2">
        <span className="font-mono text-xs font-medium text-foreground">{FILE_LABEL[file]}</span>
        {state.saving ? (
          <span className="text-2xs text-muted-foreground">
            <T>Saving…</T>
          </span>
        ) : dirty ? (
          <span className="text-2xs text-muted-foreground">
            <T>Unsaved changes</T>
          </span>
        ) : null}
        <span className="flex-1" />
        <ToggleGroup
          aria-label={gt`View for ${FILE_LABEL[file]}`}
          variant="segmented"
          size="sm"
          value={[state.editing ? "edit" : "read"]}
          onValueChange={(value) => {
            const next = value[0];
            if (next === "edit" || next === "read") {
              onModeChange(next === "edit");
            }
          }}
        >
          <Toggle value="read">
            <T>Read</T>
          </Toggle>
          <Toggle value="edit" {...(readOnly ? { disabled: true } : {})}>
            <T>Edit</T>
          </Toggle>
        </ToggleGroup>
      </header>
      {state.conflict ? (
        <div role="alert" className="border-b border-border/60 px-3 py-2 text-xs">
          <p className="text-foreground">
            {file === "memory"
              ? gt`The bot updated this file while you were editing.`
              : gt`This file changed while you were editing.`}
          </p>
          <div className="mt-2 flex gap-2">
            <Button size="xs" variant="outline" onClick={onReload}>
              <T>Reload file</T>
            </Button>
            <Button size="xs" variant="outline" onClick={onOverwrite}>
              <T>Keep my version</T>
            </Button>
          </div>
        </div>
      ) : null}
      {state.editing ? (
        <textarea
          aria-label={gt`Edit ${FILE_LABEL[file]}`}
          className="block max-h-[50vh] min-h-48 w-full resize-y rounded-b-xl bg-transparent px-3 py-2 font-mono text-xs leading-relaxed text-foreground outline-none"
          value={state.draft}
          readOnly={readOnly}
          onChange={(event) => onDraftChange(event.currentTarget.value)}
          onBlur={onSave}
          spellCheck={false}
        />
      ) : (
        <div className="max-h-[50vh] overflow-y-auto px-3 py-2 text-sm text-foreground/95">
          {state.disk.trim().length === 0 ? (
            <p className="py-2 text-xs text-muted-foreground">
              <T>This file is empty.</T>
            </p>
          ) : (
            <ChatMarkdown
              text={state.disk}
              previewMarkdownFences
              cwd={undefined}
              isStreaming={false}
              streamingId={`bot-file-${file}`}
              lineBreaks
            />
          )}
        </div>
      )}
    </section>
  );
}

function SettingsRowButton({
  icon,
  label,
  value,
  navigates = true,
  disabled = false,
  onClick,
}: {
  readonly icon: React.ReactNode;
  readonly label: React.ReactNode;
  readonly value?: React.ReactNode;
  /** Chevron means the row opens another page; immediate actions must not promise one. */
  readonly navigates?: boolean;
  readonly disabled?: boolean;
  readonly onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="flex w-full min-w-0 cursor-pointer items-center gap-3 px-3 py-2.5 text-left text-sm transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default disabled:opacity-64 disabled:hover:bg-transparent disabled:hover:text-inherit"
    >
      <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
        {icon}
      </span>
      <span className="min-w-0 flex-1 truncate text-foreground">{label}</span>
      {value !== undefined ? (
        <span className="max-w-[45%] shrink-0 truncate text-xs text-muted-foreground">{value}</span>
      ) : null}
      {navigates ? (
        <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground/70" />
      ) : null}
    </button>
  );
}

function BotRuntimeModeRow({
  value,
  disabled,
  onChange,
}: {
  readonly value: RuntimeMode;
  readonly disabled?: boolean;
  readonly onChange: (mode: RuntimeMode) => void;
}) {
  const gt = useGT();
  const current = resolveRuntimeModeOption(value);
  const CurrentIcon = current.icon;
  return (
    <Menu>
      <MenuTrigger
        render={
          <button
            type="button"
            disabled={disabled}
            aria-label={gt`Permission mode`}
            className="flex w-full min-w-0 cursor-pointer items-center gap-3 px-3 py-2.5 text-left text-sm transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default disabled:opacity-64 disabled:hover:bg-transparent disabled:hover:text-inherit"
          />
        }
      >
        <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
          <CurrentIcon aria-hidden className="size-4" />
        </span>
        <span className="min-w-0 flex-1 truncate text-foreground">
          <T>Permission mode</T>
        </span>
        <span className="max-w-[45%] shrink-0 truncate text-xs text-muted-foreground">
          {current.label}
        </span>
        <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground/70" />
      </MenuTrigger>
      <MenuPopup className="w-72" align="end">
        <MenuRadioGroup
          aria-label={gt`Permission mode`}
          value={value}
          onValueChange={(mode: RuntimeMode) => {
            if (mode !== value) onChange(mode);
          }}
        >
          {runtimeModeOptions.map((mode) => {
            const option = resolveRuntimeModeOption(mode);
            const OptionIcon = option.icon;
            return (
              <MenuRadioItem key={mode} value={mode} closeOnClick>
                <span className="flex items-start gap-2 py-0.5">
                  <OptionIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
                  <span className="grid min-w-0">
                    <span className="truncate">{option.label}</span>
                    <span className="text-wrap text-xs leading-4 text-muted-foreground">
                      {option.description}
                    </span>
                  </span>
                </span>
              </MenuRadioItem>
            );
          })}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}

function SettingsToggleRow({
  icon,
  label,
  description,
  checked,
  disabled,
  onCheckedChange,
}: {
  readonly icon: React.ReactNode;
  readonly label: React.ReactNode;
  readonly description?: React.ReactNode;
  readonly checked: boolean;
  readonly disabled?: boolean;
  readonly onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex min-w-0 items-center gap-3 px-3 py-2.5">
      <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm leading-5 break-words text-foreground">{label}</span>
        {description !== undefined ? (
          <span className="block text-xs leading-4 break-words text-muted-foreground">
            {description}
          </span>
        ) : null}
      </span>
      <Switch
        checked={checked}
        {...(disabled === true ? { disabled } : {})}
        onCheckedChange={onCheckedChange}
      />
    </div>
  );
}

function BotWorkerRoutingSection({
  environmentId,
  bot,
  editable,
  saving,
  onSaveRoutes,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: Bot;
  readonly editable: boolean;
  readonly saving: boolean;
  readonly onSaveRoutes: (routes: ReadonlyArray<BotSwarmRoute>) => Promise<boolean>;
}) {
  const gt = useGT();
  const routes = bot.swarmRoutes ?? [];
  const existingIds = new Set(routes.map((route) => route.id));
  const atLimit = routes.length >= BOT_SWARM_ROUTES_MAX_COUNT;

  const [adding, setAdding] = useState(false);
  const [labelDraft, setLabelDraft] = useState("");
  const [idDraft, setIdDraft] = useState("");
  const [idEdited, setIdEdited] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [descriptionDraft, setDescriptionDraft] = useState("");
  const [modelDraft, setModelDraft] = useState<ModelSelection | null>(null);
  const [submitAttempted, setSubmitAttempted] = useState(false);

  const resetForm = () => {
    setAdding(false);
    setLabelDraft("");
    setIdDraft("");
    setIdEdited(false);
    setAdvancedOpen(false);
    setDescriptionDraft("");
    setModelDraft(null);
    setSubmitAttempted(false);
  };

  const trimmedLabel = labelDraft.trim();
  const trimmedId = idDraft.trim();
  const trimmedDescription = descriptionDraft.trim();

  const labelError = submitAttempted && trimmedLabel.length === 0 ? gt`Enter a route name.` : null;
  const idError =
    trimmedId.length === 0
      ? submitAttempted
        ? gt`Enter a route ID.`
        : null
      : !BOT_SWARM_ROUTE_ID_PATTERN.test(trimmedId)
        ? gt`Route ID must start with a letter or number and use only letters, numbers, ".", "_", ":", or "-".`
        : existingIds.has(trimmedId)
          ? gt`A route with ID "${{ id: trimmedId }}" already exists.`
          : null;
  const modelError =
    submitAttempted && modelDraft === null
      ? gt`Choose a model, account pool, or fallback chain for this route.`
      : null;

  const submitRoute = async () => {
    if (!editable || saving || atLimit) return;
    const hasIdProblem =
      trimmedId.length === 0 ||
      !BOT_SWARM_ROUTE_ID_PATTERN.test(trimmedId) ||
      existingIds.has(trimmedId);
    if (trimmedLabel.length === 0 || hasIdProblem || modelDraft === null) {
      setSubmitAttempted(true);
      if (hasIdProblem && trimmedLabel.length > 0) setAdvancedOpen(true);
      return;
    }
    const nextRoute: BotSwarmRoute = {
      id: trimmedId,
      label: trimmedLabel,
      ...(trimmedDescription.length > 0 ? { description: trimmedDescription } : {}),
      modelSelection: modelDraft,
    };
    const saved = await onSaveRoutes([...routes, nextRoute]);
    if (saved) resetForm();
  };

  const updateRouteModel = async (routeId: string, selection: ModelSelection | null) => {
    if (!editable || saving) return;
    if (selection === null) {
      toastManager.add({
        type: "warning",
        title: gt`Each worker route needs a model or pool.`,
      });
      return;
    }
    const nextRoutes = routes.map((route) =>
      route.id === routeId ? { ...route, modelSelection: selection } : route,
    );
    await onSaveRoutes(nextRoutes);
  };

  const removeRoute = async (routeId: string) => {
    if (!editable || saving) return;
    const nextRoutes = routes.filter((route) => route.id !== routeId);
    await onSaveRoutes(nextRoutes);
  };

  return (
    <section>
      <h3 className="mb-1.5 px-1 text-xs font-medium text-muted-foreground">
        <T>Worker routing</T>
      </h3>
      <SettingsGroup>
        {routes.length === 0 && !adding ? (
          <div className="px-3 py-2.5 text-xs text-muted-foreground">
            <T>No custom routes yet.</T>
          </div>
        ) : null}
        {routes.map((route) => (
          <div
            key={route.id}
            data-swarm-route-id={route.id}
            className="flex min-w-0 flex-col gap-2 px-3 py-2.5"
          >
            <div className="flex min-w-0 items-start gap-2">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                  <span className="min-w-0 text-sm font-medium break-words text-foreground">
                    {route.label}
                  </span>
                  <span className="font-mono text-2xs break-all text-muted-foreground">
                    {route.id}
                  </span>
                </div>
                {route.description !== undefined ? (
                  <p className="mt-0.5 text-xs leading-4 break-words text-muted-foreground">
                    {route.description}
                  </p>
                ) : null}
              </div>
              <Button
                type="button"
                variant="ghost-destructive"
                size="icon-xs"
                aria-label={gt`Remove route ${{ label: route.label }}`}
                disabled={!editable || saving}
                onClick={() => void removeRoute(route.id)}
                className="shrink-0"
              >
                <Trash2Icon aria-hidden />
              </Button>
            </div>
            <div className="flex min-w-0 items-center justify-end">
              <BotModelPicker
                environmentId={environmentId}
                projectId={bot.projectId}
                value={route.modelSelection}
                disabled={!editable || saving}
                onChange={(selection) => void updateRouteModel(route.id, selection)}
              />
            </div>
          </div>
        ))}
        {adding ? (
          <form
            aria-label={gt`Add worker route`}
            className="flex min-w-0 flex-col gap-2.5 px-3 py-3"
            onSubmit={(event) => {
              event.preventDefault();
              void submitRoute();
            }}
          >
            <div className="min-w-0">
              <label
                htmlFor="bot-swarm-route-label"
                className="mb-1 block text-xs font-medium text-muted-foreground"
              >
                <T>Route name</T>
              </label>
              <Input
                id="bot-swarm-route-label"
                size="compact"
                dir="auto"
                maxLength={BOT_SWARM_ROUTE_LABEL_MAX_LENGTH}
                placeholder={gt`Deep architecture`}
                value={labelDraft}
                disabled={!editable || saving}
                aria-invalid={labelError !== null ? true : undefined}
                onChange={(event) => {
                  const nextLabel = event.currentTarget.value;
                  setLabelDraft(nextLabel);
                  if (!idEdited) {
                    setIdDraft(deriveSwarmRouteId(nextLabel, existingIds));
                  }
                }}
              />
              {labelError !== null ? (
                <p role="alert" className="mt-1 text-xs break-words text-destructive">
                  {labelError}
                </p>
              ) : null}
            </div>
            <div className="min-w-0">
              <label
                htmlFor="bot-swarm-route-description"
                className="mb-1 block text-xs font-medium text-muted-foreground"
              >
                <T>Description (optional)</T>
              </label>
              <Input
                id="bot-swarm-route-description"
                size="compact"
                dir="auto"
                maxLength={BOT_SWARM_ROUTE_DESCRIPTION_MAX_LENGTH}
                placeholder={gt`Complex refactoring and design`}
                value={descriptionDraft}
                disabled={!editable || saving}
                onChange={(event) => setDescriptionDraft(event.currentTarget.value)}
              />
            </div>
            <div className="min-w-0">
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-muted-foreground">
                  <T>Model or pool</T>
                </span>
                <span className="flex min-w-0 max-w-full items-center">
                  <BotModelPicker
                    environmentId={environmentId}
                    projectId={bot.projectId}
                    value={modelDraft}
                    disabled={!editable || saving}
                    onChange={(selection) => {
                      setModelDraft(selection);
                      if (selection !== null) setSubmitAttempted(false);
                    }}
                  />
                </span>
              </div>
              {modelError !== null ? (
                <p role="alert" className="mt-1 text-xs break-words text-destructive">
                  {modelError}
                </p>
              ) : modelDraft === null ? (
                <p className="mt-1 text-xs break-words text-muted-foreground">
                  <T>Choose a model, account pool, or fallback chain for this route.</T>
                </p>
              ) : null}
            </div>
            <div className="min-w-0 border-t border-border/60 pt-2">
              <Collapsible
                open={advancedOpen || (idError !== null && trimmedLabel.length > 0)}
                onOpenChange={setAdvancedOpen}
              >
                <CollapsibleTrigger className="group flex w-full items-center gap-1.5 rounded-md py-1 text-left text-xs font-medium text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
                  <ChevronRightIcon
                    aria-hidden
                    className="size-3.5 shrink-0 transition-transform duration-150 group-data-panel-open:rotate-90 motion-reduce:transition-none"
                  />
                  <T>Advanced settings</T>
                </CollapsibleTrigger>
                <CollapsiblePanel>
                  <div className="pt-2">
                    <label
                      htmlFor="bot-swarm-route-id"
                      className="mb-1 block text-xs font-medium text-muted-foreground"
                    >
                      <T>Route ID</T>
                    </label>
                    <Input
                      id="bot-swarm-route-id"
                      size="compact"
                      font="mono"
                      maxLength={BOT_SWARM_ROUTE_ID_MAX_LENGTH}
                      placeholder={gt`deep-architecture`}
                      value={idDraft}
                      disabled={!editable || saving}
                      aria-invalid={idError !== null ? true : undefined}
                      onChange={(event) => {
                        setIdEdited(true);
                        setIdDraft(event.currentTarget.value);
                      }}
                    />
                    <p className="mt-1 text-xs break-words text-muted-foreground">
                      <T>
                        Internal identifier used in settings. Generated automatically from the name.
                      </T>
                    </p>
                    {idError !== null ? (
                      <p role="alert" className="mt-1 text-xs break-words text-destructive">
                        {idError}
                      </p>
                    ) : null}
                  </div>
                </CollapsiblePanel>
              </Collapsible>
            </div>
            <div className="flex items-center justify-end gap-2 pt-0.5">
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={saving}
                onClick={resetForm}
              >
                <T>Cancel</T>
              </Button>
              <Button type="submit" size="xs" disabled={!editable || saving}>
                <T>Save route</T>
              </Button>
            </div>
          </form>
        ) : (
          <div className="flex min-w-0 items-center justify-between gap-2 px-3 py-2">
            {atLimit ? (
              <span className="text-xs text-muted-foreground">
                <T>Up to 16 routes can be configured.</T>
              </span>
            ) : (
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={!editable || saving}
                onClick={() => setAdding(true)}
              >
                <PlusIcon aria-hidden />
                <T>Add route</T>
              </Button>
            )}
          </div>
        )}
      </SettingsGroup>
      <p className="mt-1.5 px-1 text-xs leading-relaxed text-muted-foreground">
        <T>
          Lets the master planner assign jobs to different models, account pools, or fallback
          chains. Active teammate bots in the same project with a model selection are also included
          automatically.
        </T>
      </p>
    </section>
  );
}

export function BotSettingsSheet({
  environmentId,
  bot,
  initialRoutineId,
  open,
  onClose,
  animationDurationMs,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: Bot;
  readonly initialRoutineId?: BotRoutineId | undefined;
  readonly open: boolean;
  readonly onClose: () => void;
  readonly animationDurationMs: number;
}) {
  const gt = useGT();
  const everyLabels = useEveryLabels();
  const readBotFile = useAtomCommand(serverEnvironment.readBotFile, {
    label: "bot file read",
    reportFailure: false,
  });
  const writeBotFile = useAtomCommand(serverEnvironment.writeBotFile, {
    label: "bot file write",
    reportFailure: false,
  });
  const updateBot = useAtomCommand(serverEnvironment.updateBot, {
    label: "bot settings update",
    reportFailure: false,
  });
  const readUsage = useAtomCommand(serverEnvironment.botUsage, {
    label: "bot usage read",
    reportFailure: false,
  });
  const routinesQuery = useEnvironmentQuery(
    serverEnvironment.botsLive({ environmentId, input: {} }),
  );
  const archived = bot.archivedAt !== null;
  const canUpdateBot = useAtomValue(serverEnvironment.updateBot.permissionAtom(environmentId));
  const canWriteFiles = useAtomValue(serverEnvironment.writeBotFile.permissionAtom(environmentId));
  const editable = canUpdateBot && !archived;
  const [page, setPage] = useState<SheetPage>(() =>
    initialRoutineId === undefined ? "root" : "routine-editor",
  );
  const [editingRoutineId, setEditingRoutineId] = useState<BotRoutineId | null>(
    () => initialRoutineId ?? null,
  );
  const [files, setFiles] = useState<Partial<Record<BotFileKind, FileState>>>({});
  const [usage, setUsage] = useState<BotUsageSummary | null>(null);
  const [taskUsage, setTaskUsage] = useState<readonly BotTaskUsage[]>([]);
  const closePendingRef = useRef(false);

  const [nameDraft, setNameDraft] = useState(bot.name);
  const [purposeDraft, setPurposeDraft] = useState(bot.purpose);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [savingAvatar, setSavingAvatar] = useState(false);
  const [savingModel, setSavingModel] = useState(false);
  const [savingReviewModel, setSavingReviewModel] = useState(false);
  const [savingRoutes, setSavingRoutes] = useState(false);

  const reportFailure = (title: string, result: unknown) => {
    if (isAtomCommandInterrupted(result as never)) return;
    const error = squashAtomCommandFailure(result as never);
    toastManager.add({
      type: "error",
      title,
      description: error instanceof Error ? error.message : undefined,
    });
  };

  const patchFile = (file: BotFileKind, patch: (current: FileState) => FileState) => {
    setFiles((current) => {
      const entry = current[file];
      if (entry === undefined) return current;
      return { ...current, [file]: patch(entry) };
    });
  };

  const loadFiles = useEffectEvent(() => {
    let cancelled = false;
    for (const file of ["soul", "memory"] as const) {
      void readBotFile({ environmentId, input: { id: bot.id, file } }).then((result) => {
        if (cancelled) return;
        if (result._tag !== "Success") {
          if (!isAtomCommandInterrupted(result)) {
            toastManager.add({ type: "error", title: gt`Could not read the bot's files` });
          }
          return;
        }
        setFiles((current) => ({
          ...current,
          [file]: {
            disk: result.value.content,
            draft: result.value.content,
            editing: false,
            saving: false,
            conflict: false,
          },
        }));
      });
    }
    return () => {
      cancelled = true;
    };
  });

  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- reads the bot's documents once per session; no live channel exists for file content, so the read is a fetch, not a subscription
  useEffect(() => loadFiles(), []);

  const loadUsage = useEffectEvent(() => {
    let cancelled = false;
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    void readUsage({ environmentId, input: { botId: bot.id, timeZone } }).then((result) => {
      if (cancelled) return;
      if (result._tag !== "Success") {
        if (!isAtomCommandInterrupted(result)) {
          toastManager.add({ type: "error", title: gt`Could not read the bot's usage` });
        }
        return;
      }
      setUsage(result.value.usage);
      setTaskUsage(result.value.tasks);
    });
    return () => {
      cancelled = true;
    };
  });

  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- usage is a point-in-time count read once per panel session; there is no live channel for it, so the read is a fetch, not a subscription
  useEffect(() => loadUsage(), []);

  /** Saves one file with optimistic concurrency. True means nothing blocks closing the sheet:
   * the text landed, there was nothing to write, or the owner is abandoning a conflicted draft
   * they can see. False keeps the sheet open with the conflict or error visible. */
  const saveFile = async (file: BotFileKind): Promise<boolean> => {
    const current = files[file];
    if (current === undefined) return true;
    if (current.conflict) return true;
    if (current.draft === current.disk) return true;
    const content = current.draft;
    patchFile(file, (entry) => ({ ...entry, saving: true }));
    const result = await writeBotFile({
      environmentId,
      input: { id: bot.id, file, content, baseContent: current.disk },
    });
    if (result._tag !== "Success") {
      patchFile(file, (entry) => ({ ...entry, saving: false }));
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Could not save ${FILE_LABEL[file]}`,
          description: error instanceof Error ? error.message : gt`An error occurred.`,
        });
      }
      return false;
    }
    if (result.value.conflict) {
      patchFile(file, (entry) => ({ ...entry, saving: false, conflict: true }));
      return false;
    }
    // The write landed exactly what was sent; anything typed since stays dirty for the next save.
    patchFile(file, (entry) => ({ ...entry, saving: false, disk: content }));
    return true;
  };

  const reloadFile = async (file: BotFileKind) => {
    const result = await readBotFile({ environmentId, input: { id: bot.id, file } });
    if (result._tag !== "Success") return;
    const content = result.value.content;
    patchFile(file, (entry) => ({
      ...entry,
      disk: content,
      draft: content,
      saving: false,
      conflict: false,
    }));
  };

  const overwriteFile = async (file: BotFileKind) => {
    const current = files[file];
    if (current === undefined) return;
    const content = current.draft;
    patchFile(file, (entry) => ({ ...entry, saving: true }));
    const result = await writeBotFile({
      environmentId,
      input: { id: bot.id, file, content },
    });
    if (result._tag !== "Success") {
      patchFile(file, (entry) => ({ ...entry, saving: false }));
      toastManager.add({ type: "error", title: gt`Could not save ${FILE_LABEL[file]}` });
      return;
    }
    patchFile(file, (entry) => ({ ...entry, saving: false, conflict: false, disk: content }));
  };

  /** Commits one identity field when it changed. True when nothing blocks closing the sheet. */
  const commitIdentity = async (field: "name" | "purpose"): Promise<boolean> => {
    const draft = field === "name" ? nameDraft : purposeDraft;
    const original = field === "name" ? bot.name : bot.purpose;
    const trimmed = draft.trim();
    if (trimmed === original) return true;
    if (field === "name" && trimmed.length === 0) {
      toastManager.add({ type: "warning", title: gt`Bot name cannot be empty` });
      setNameDraft(bot.name);
      return true;
    }
    const result = await updateBot({
      environmentId,
      input: field === "name" ? { id: bot.id, name: trimmed } : { id: bot.id, purpose: trimmed },
    });
    if (result._tag !== "Success") {
      reportFailure(
        field === "name" ? gt`Could not rename the bot.` : gt`Could not update the purpose.`,
        result,
      );
      if (field === "name") setNameDraft(bot.name);
      else setPurposeDraft(bot.purpose);
      return false;
    }
    return true;
  };

  const identityKeyDown = (
    field: "name" | "purpose",
    event: React.KeyboardEvent<HTMLInputElement>,
  ) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") {
      event.preventDefault();
      event.currentTarget.blur();
    }
  };

  const selectAvatar = async (avatarHue: number) => {
    if (savingAvatar) return;
    if (bot.avatarHue === avatarHue) {
      setPickerOpen(false);
      return;
    }
    setSavingAvatar(true);
    const result = await updateBot({ environmentId, input: { id: bot.id, avatarHue } });
    setSavingAvatar(false);
    if (result._tag === "Success") setPickerOpen(false);
    else reportFailure(gt`Could not change the bot character.`, result);
  };

  const setModel = async (selection: typeof bot.modelSelection) => {
    if (savingModel) return;
    setSavingModel(true);
    const result = await updateBot({
      environmentId,
      input: { id: bot.id, modelSelection: selection },
    });
    setSavingModel(false);
    if (result._tag !== "Success") reportFailure(gt`Could not update the model.`, result);
  };

  const setReviewModel = async (selection: ModelSelection | null) => {
    if (savingReviewModel) return;
    setSavingReviewModel(true);
    const result = await updateBot({
      environmentId,
      input: { id: bot.id, reviewModelSelection: selection },
    });
    setSavingReviewModel(false);
    if (result._tag !== "Success") reportFailure(gt`Could not update the review model.`, result);
  };

  const saveSwarmRoutes = async (nextRoutes: ReadonlyArray<BotSwarmRoute>): Promise<boolean> => {
    if (savingRoutes) return false;
    setSavingRoutes(true);
    const result = await updateBot({
      environmentId,
      input: { id: bot.id, swarmRoutes: [...nextRoutes] },
    });
    setSavingRoutes(false);
    if (result._tag !== "Success") {
      reportFailure(gt`Could not update worker routes.`, result);
      return false;
    }
    return true;
  };

  const setMaster = async (master: boolean) => {
    const result = await updateBot({
      environmentId,
      input: { id: bot.id, role: master ? "master" : "teammate" },
    });
    if (result._tag !== "Success") reportFailure(gt`Could not change the bot's role.`, result);
  };

  const setPlanGate = async (planGate: boolean) => {
    const result = await updateBot({ environmentId, input: { id: bot.id, planGate } });
    if (result._tag !== "Success") reportFailure(gt`Could not change plan approval.`, result);
  };

  const setReviewGate = async (reviewGate: boolean) => {
    const result = await updateBot({ environmentId, input: { id: bot.id, reviewGate } });
    if (result._tag !== "Success") reportFailure(gt`Could not change the review gate.`, result);
  };

  const setRuntimeMode = async (runtimeMode: RuntimeMode) => {
    const result = await updateBot({ environmentId, input: { id: bot.id, runtimeMode } });
    if (result._tag !== "Success") reportFailure(gt`Could not change the permission mode.`, result);
  };

  const setArchived = async (next: boolean) => {
    const result = await updateBot({ environmentId, input: { id: bot.id, archived: next } });
    if (result._tag !== "Success") {
      reportFailure(
        next ? gt`Could not archive the bot.` : gt`Could not unarchive the bot.`,
        result,
      );
    }
  };

  const requestClose = () => {
    const kinds = ["soul", "memory"] as const;
    const dirtyFiles = kinds.filter((file) => {
      const entry = files[file];
      return entry !== undefined && entry.draft !== entry.disk && !entry.conflict;
    });
    closePendingRef.current = true;
    void Promise.all([
      ...dirtyFiles.map((file) => saveFile(file)),
      commitIdentity("name"),
      commitIdentity("purpose"),
    ]).then((outcomes) => {
      if (!closePendingRef.current) return;
      closePendingRef.current = false;
      if (outcomes.every(Boolean)) {
        onClose();
      }
    });
  };

  const botRoutines = (routinesQuery.data?.routines ?? []).filter(
    (routine) => routine.botId === bot.id,
  );
  const editingRoutine =
    editingRoutineId === null
      ? null
      : (botRoutines.find((routine) => routine.id === editingRoutineId) ?? null);
  const routinesInitialLoadPending = routinesQuery.data === null && routinesQuery.isPending;
  const editingRoutineMissing =
    editingRoutineId !== null && editingRoutine === null && !routinesInitialLoadPending;
  const filePage = page === "soul" || page === "memory" ? page : null;
  // A routine removed elsewhere drops the editor back to the list rather than editing a ghost.
  const effectivePage = page === "routine-editor" && editingRoutineMissing ? "routines" : page;
  const routineEditorLoading =
    editingRoutineId !== null && editingRoutine === null && routinesInitialLoadPending;
  const routineEditorTitle =
    editingRoutine !== null
      ? editingRoutine.name
      : routineEditorLoading
        ? gt`Routines`
        : gt`New routine`;
  const routineEditorSubtitle = routineEditorLoading ? bot.name : gt`Routines`;

  const openRoutineEditor = (id: BotRoutineId | null) => {
    setEditingRoutineId(id);
    setPage("routine-editor");
  };

  return (
    <RightPanelSheet open={open} onClose={requestClose} animationDurationMs={animationDurationMs}>
      <div className="flex h-full min-w-0 flex-col">
        <header className="flex min-w-0 items-center gap-2 border-b border-border/60 px-4 py-3">
          {effectivePage !== "root" ? (
            <>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={
                  effectivePage === "routine-editor"
                    ? gt`Back to routines`
                    : gt`Back to bot settings`
                }
                onClick={() => setPage(effectivePage === "routine-editor" ? "routines" : "root")}
              >
                <ChevronLeftIcon className="size-4" />
              </Button>
              <div className="min-w-0 flex-1">
                <h2 className="truncate text-sm font-semibold text-foreground">
                  {filePage !== null
                    ? FILE_LABEL[filePage]
                    : effectivePage === "routines"
                      ? gt`Routines`
                      : effectivePage === "usage"
                        ? gt`Usage`
                        : effectivePage === "look-around"
                          ? gt`Look around`
                          : routineEditorTitle}
                </h2>
                <p className="truncate text-xs text-muted-foreground">
                  {filePage !== null
                    ? filePage === "soul"
                      ? gt`Instructions`
                      : gt`Memory`
                    : effectivePage === "routines" ||
                        effectivePage === "usage" ||
                        effectivePage === "look-around"
                      ? bot.name
                      : routineEditorSubtitle}
                </p>
              </div>
            </>
          ) : (
            <div className="min-w-0 flex-1">
              <h2 className="truncate text-sm font-semibold text-foreground">
                <T>Bot settings</T>
              </h2>
              <p className="truncate text-xs text-muted-foreground">{bot.name}</p>
            </div>
          )}
          <Button variant="ghost" size="icon-sm" aria-label={gt`Close`} onClick={requestClose}>
            <XIcon className="size-4" />
          </Button>
        </header>

        {filePage !== null ? (
          <div className="min-w-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">
            <p className="text-xs leading-relaxed text-muted-foreground">
              <T>
                The bot reads these documents at the start of every turn and can edit them itself.
                Saving over a change the bot just made is refused rather than silently losing one
                side.
              </T>
            </p>
            <BotFileCard
              key={`${bot.id}:${filePage}`}
              file={filePage}
              readOnly={!canWriteFiles}
              state={files[filePage] ?? null}
              onModeChange={(editing) => patchFile(filePage, (entry) => ({ ...entry, editing }))}
              onDraftChange={(draft) => patchFile(filePage, (entry) => ({ ...entry, draft }))}
              onSave={() => void saveFile(filePage)}
              onReload={() => void reloadFile(filePage)}
              onOverwrite={() => void overwriteFile(filePage)}
            />
          </div>
        ) : effectivePage === "usage" ? (
          <BotUsagePage usage={usage} tasks={taskUsage} botName={bot.name} />
        ) : effectivePage === "look-around" ? (
          <BotLookAroundPage environmentId={environmentId} bot={bot} editable={editable} />
        ) : effectivePage === "routines" ? (
          <BotRoutinesListPage
            environmentId={environmentId}
            bot={bot}
            editable={editable}
            onOpenEditor={(id) => openRoutineEditor(id)}
            onCreate={() => openRoutineEditor(null)}
          />
        ) : effectivePage === "routine-editor" ? (
          routineEditorLoading ? (
            <div className="flex flex-1 items-center justify-center px-4 py-8 text-sm text-muted-foreground">
              <T>Loading…</T>
            </div>
          ) : (
            <BotRoutineEditorPage
              key={editingRoutineId ?? "new"}
              environmentId={environmentId}
              bot={bot}
              routine={editingRoutine}
              editable={editable}
              onDone={() => setPage("routines")}
            />
          )
        ) : (
          <div className="min-w-0 flex-1 space-y-5 overflow-y-auto px-4 py-4">
            <div className="flex flex-col items-center gap-2 pt-2">
              <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
                <PopoverTrigger
                  render={
                    <button
                      type="button"
                      aria-label={gt`Change bot character`}
                      disabled={!editable}
                      className="group relative cursor-pointer rounded-full focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default"
                    />
                  }
                >
                  <BotAvatar hue={bot.avatarHue} still={archived} className="size-16" />
                  {editable ? (
                    <span
                      aria-hidden
                      className="absolute right-0 bottom-0 flex size-5 items-center justify-center rounded-full border border-border/60 bg-card text-muted-foreground shadow-xs transition-colors group-hover:text-foreground"
                    >
                      <PencilIcon className="size-2.5" />
                    </span>
                  ) : null}
                </PopoverTrigger>
                <PopoverPopup
                  align="center"
                  padding="compact"
                  width="md"
                  initialFocus={false}
                  className="max-h-(--available-height) overflow-y-auto"
                  aria-label={gt`Bot character`}
                >
                  <BotCharacterPicker
                    hue={bot.avatarHue}
                    onSelect={(next) => void selectAvatar(next)}
                    disabled={savingAvatar}
                    preview
                  />
                </PopoverPopup>
              </Popover>
            </div>

            <div className="space-y-3">
              <div>
                <label
                  htmlFor="bot-settings-name"
                  className="mb-1 block text-xs font-medium text-muted-foreground"
                >
                  <T>Name</T>
                </label>
                <Input
                  id="bot-settings-name"
                  dir="auto"
                  value={nameDraft}
                  disabled={!editable}
                  onChange={(event) => setNameDraft(event.currentTarget.value)}
                  onBlur={() => void commitIdentity("name")}
                  onKeyDown={(event) => identityKeyDown("name", event)}
                />
              </div>
              <div>
                <label
                  htmlFor="bot-settings-purpose"
                  className="mb-1 block text-xs font-medium text-muted-foreground"
                >
                  <T>Purpose</T>
                </label>
                <Input
                  id="bot-settings-purpose"
                  dir="auto"
                  value={purposeDraft}
                  disabled={!editable}
                  placeholder={gt`What this bot is for`}
                  onChange={(event) => setPurposeDraft(event.currentTarget.value)}
                  onBlur={() => void commitIdentity("purpose")}
                  onKeyDown={(event) => identityKeyDown("purpose", event)}
                />
              </div>
            </div>

            <section>
              <h3 className="mb-1.5 px-1 text-xs font-medium text-muted-foreground">
                <T>Brain</T>
              </h3>
              <SettingsGroup>
                <div className="flex min-w-0 flex-wrap items-center gap-3 px-3 py-2.5">
                  <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
                    <BrainIcon aria-hidden className="size-4" />
                  </span>
                  <span className="min-w-0 flex-1 truncate text-sm text-foreground">
                    <T>Model</T>
                  </span>
                  <span className="ml-auto flex min-w-0 max-w-full items-center">
                    <BotModelPicker
                      environmentId={environmentId}
                      projectId={bot.projectId}
                      value={bot.modelSelection}
                      disabled={!editable || savingModel}
                      onChange={(selection) => void setModel(selection)}
                    />
                  </span>
                </div>
                <div className="flex min-w-0 flex-wrap items-center gap-3 px-3 py-2.5">
                  <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
                    <ScanSearchIcon aria-hidden className="size-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm leading-5 break-words text-foreground">
                      <T>Review model</T>
                    </span>
                    <span className="block text-xs leading-4 break-words text-muted-foreground">
                      {usesWriterModelForReview(bot) ? (
                        <T>Same as the writer, in a fresh thread</T>
                      ) : (
                        <T>Pinned for every fresh-thread review</T>
                      )}
                    </span>
                  </span>
                  <span className="ml-auto flex min-w-0 max-w-full items-center">
                    <BotModelPicker
                      environmentId={environmentId}
                      projectId={bot.projectId}
                      value={bot.reviewModelSelection ?? null}
                      disabled={!editable || savingReviewModel}
                      onChange={(selection) => void setReviewModel(selection)}
                    />
                  </span>
                </div>
              </SettingsGroup>
            </section>

            {bot.role === "master" ? (
              <BotWorkerRoutingSection
                environmentId={environmentId}
                bot={bot}
                editable={editable}
                saving={savingRoutes}
                onSaveRoutes={saveSwarmRoutes}
              />
            ) : null}

            <section>
              <h3 className="mb-1.5 px-1 text-xs font-medium text-muted-foreground">
                <T>Knowledge</T>
              </h3>
              <SettingsGroup>
                <SettingsRowButton
                  icon={<FileTextIcon aria-hidden className="size-4" />}
                  label={<T>Instructions</T>}
                  value="SOUL.md"
                  onClick={() => setPage("soul")}
                />
                <SettingsRowButton
                  icon={<NotebookPenIcon aria-hidden className="size-4" />}
                  label={<T>Memory</T>}
                  value="MEMORY.md"
                  onClick={() => setPage("memory")}
                />
              </SettingsGroup>
              <p className="mt-1.5 px-1 text-xs leading-relaxed text-muted-foreground">
                {gt`How ${{ bot: bot.name }} introduces itself and what it has learned`}
              </p>
            </section>

            <section>
              <SettingsGroup>
                <SettingsRowButton
                  icon={<CalendarClockIcon aria-hidden className="size-4" />}
                  label={<T>Routines</T>}
                  value={botRoutines.length === 0 ? undefined : `${botRoutines.length}`}
                  onClick={() => setPage("routines")}
                />
                <BotRoutineSummary
                  environmentId={environmentId}
                  botId={bot.id}
                  onOpenRoutine={openRoutineEditor}
                />
              </SettingsGroup>
              <p className="mt-1.5 px-1 text-xs leading-relaxed text-muted-foreground">
                <T>Recurring instructions the bot runs on a schedule</T>
              </p>
            </section>

            <section>
              <h3 className="mb-1.5 px-1 text-xs font-medium text-muted-foreground">
                <T>Look around</T>
              </h3>
              <SettingsGroup>
                <SettingsRowButton
                  icon={<ScanSearchIcon aria-hidden className="size-4" />}
                  label={<T>Look around</T>}
                  value={
                    bot.lookAround.enabled
                      ? lookAroundCadenceLabel(bot.lookAround, everyLabels)
                      : undefined
                  }
                  onClick={() => setPage("look-around")}
                />
              </SettingsGroup>
              <p className="mt-1.5 px-1 text-xs leading-relaxed text-muted-foreground">
                <T>Read-only scans that list next steps on your home</T>
              </p>
            </section>

            <section>
              <h3 className="mb-1.5 px-1 text-xs font-medium text-muted-foreground">
                <T>Usage</T>
              </h3>
              <SettingsGroup>
                <SettingsRowButton
                  icon={<GaugeIcon aria-hidden className="size-4" />}
                  label={<T>Usage</T>}
                  value={
                    usage === null || usage.allTime.inputTokens + usage.allTime.outputTokens === 0
                      ? undefined
                      : formatTokensCompact(usage.allTime.inputTokens + usage.allTime.outputTokens)
                  }
                  onClick={() => setPage("usage")}
                />
              </SettingsGroup>
              <p className="mt-1.5 px-1 text-xs leading-relaxed text-muted-foreground">
                <T>Tokens the bot's own turns consumed</T>
              </p>
            </section>

            <section>
              <h3 className="mb-1.5 px-1 text-xs font-medium text-muted-foreground">
                <T>Rules</T>
              </h3>
              <SettingsGroup>
                <SettingsToggleRow
                  icon={<CrownIcon aria-hidden className="size-4" />}
                  label={<T>Master: coordinates the team</T>}
                  checked={bot.role === "master"}
                  disabled={!editable}
                  onCheckedChange={(checked) => void setMaster(checked)}
                />
                <SettingsToggleRow
                  icon={<FileTextIcon aria-hidden className="size-4" />}
                  label={<T>Require plan approval</T>}
                  checked={bot.planGate}
                  disabled={!editable}
                  onCheckedChange={(checked) => void setPlanGate(checked)}
                />
                <SettingsToggleRow
                  icon={<FileTextIcon aria-hidden className="size-4" />}
                  label={<T>Review finished work</T>}
                  checked={bot.reviewGate}
                  disabled={!editable}
                  onCheckedChange={(checked) => void setReviewGate(checked)}
                />
                <BotRuntimeModeRow
                  value={bot.runtimeMode}
                  disabled={!editable}
                  onChange={(mode) => void setRuntimeMode(mode)}
                />
              </SettingsGroup>
              <p className="mt-1.5 px-1 text-xs leading-relaxed text-muted-foreground">
                <T>Applies to unattended work. Conversations always ask before acting.</T>
              </p>
            </section>

            <section>
              <SettingsGroup>
                <SettingsRowButton
                  icon={
                    archived ? (
                      <ArchiveRestoreIcon aria-hidden className="size-4" />
                    ) : (
                      <ArchiveIcon aria-hidden className="size-4" />
                    )
                  }
                  label={archived ? <T>Unarchive bot</T> : <T>Archive bot</T>}
                  navigates={false}
                  disabled={!canUpdateBot}
                  onClick={() => void setArchived(!archived)}
                />
              </SettingsGroup>
            </section>
          </div>
        )}
      </div>
    </RightPanelSheet>
  );
}
