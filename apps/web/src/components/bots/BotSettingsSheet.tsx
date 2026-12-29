import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@stego-dev/client-runtime/state/runtime";
import {
  BOT_MEMORY_LIMIT,
  DEFAULT_BOT_PURPOSE,
  type Bot,
  type BotRoutineId,
  type BotTaskUsage,
  type BotUpdateInput,
  type BotUsageSummary,
  type EnvironmentId,
} from "@stego-dev/contracts";
import { T, useGT } from "gt-react";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  BadgeCheckIcon,
  BrainIcon,
  ChevronLeftIcon,
  ClipboardCheckIcon,
  CrownIcon,
  FileTextIcon,
  GaugeIcon,
  HistoryIcon,
  ListChecksIcon,
  NotebookPenIcon,
  PuzzleIcon,
  ScanSearchIcon,
  Trash2Icon,
  WaypointsIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { useSavedDraft } from "~/hooks/useSavedDraft";
import { cn } from "~/lib/utils";
import { usesWriterModelForReview } from "~/state/bots";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { RightPanelSheet } from "../RightPanelSheet";
import { RoutineIcon } from "../RoutineIcon";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { Skeleton } from "../ui/skeleton";
import { toastManager } from "../ui/toast";
import { BotFilePage, useBotFiles } from "./BotFilePage";
import {
  BOT_FILE_NAME,
  isSkillKey,
  skillKey,
  skillName,
  type BotFileKey,
} from "./botKnowledge.logic";
import { BotLearnedPage, BotSkillsPage } from "./BotKnowledgePages";
import { BotLookAroundPage, useEveryLabels } from "./BotLookAroundPage";
import { botToneStyle } from "./BotMessage";
import { BotModelPicker } from "./BotModelPicker";
import { BotProjectRow } from "./BotProjectRow";
import { BotRoutineEditorPage } from "./BotRoutineEditor";
import type { BotRoutineIdea } from "./botRoutineCatalog";
import { BotRoutinesListPage } from "./BotRoutines";
import { BotSettingsHero } from "./BotSettingsHero";
import {
  BotRuntimeModeRow,
  BotSettingsControlRow,
  BotSettingsLinkRow,
  BotSettingsSection,
  BotSettingsToggleRow,
} from "./BotSettingsRows";
import { BotUsagePage, formatTokensCompact } from "./BotUsagePage";
import { BotWorkerRoutes } from "./BotWorkerRoutes";
import { useDeleteBot } from "./useDeleteBot";
import { useMoveBot } from "./useMoveBot";
import { useBotRuntimeMode } from "./useBotRuntimeMode";

type SheetPage =
  | "root"
  | BotFileKey
  | "skills"
  | "learned"
  | "routes"
  | "routines"
  | "routine-editor"
  | "usage"
  | "look-around";

type SavingField = "avatar" | "model" | "review-model" | "routes";

/** The tokens each bot used, read once per opening: there is no live channel for them. */
function useBotUsage(environmentId: EnvironmentId, bot: Bot) {
  const gt = useGT();
  const readUsage = useAtomCommand(serverEnvironment.botUsage, {
    label: "bot usage read",
    reportFailure: false,
  });
  const [usage, setUsage] = useState<BotUsageSummary | null>(null);
  const [tasks, setTasks] = useState<readonly BotTaskUsage[]>([]);
  const load = useEffectEvent(() => {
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
      setTasks(result.value.tasks);
    });
    return () => {
      cancelled = true;
    };
  });
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- usage is a point-in-time count read once per panel session; there is no live channel for it, so the read is a fetch, not a subscription
  useEffect(() => load(), []);
  return { usage, tasks };
}

/** Everything about one bot: who it is, how it thinks, what it may do, and what it does alone. */
export function BotSettingsSheet({
  environmentId,
  bot,
  initialRoutineId,
  initialRoutineIdea,
  initialFile,
  startsOnName = false,
  open,
  onClose,
  animationDurationMs,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: Bot;
  /** Opens on this routine's editor. Null opens a new one, filled from `initialRoutineIdea`. */
  readonly initialRoutineId?: BotRoutineId | null | undefined;
  readonly initialRoutineIdea?: BotRoutineIdea | undefined;
  /** Opens on what the bot keeps in this file. */
  readonly initialFile?: BotFileKey | undefined;
  /** Opens with the name ready to be typed over. */
  readonly startsOnName?: boolean;
  readonly open: boolean;
  readonly onClose: () => void;
  readonly animationDurationMs: number;
}) {
  const gt = useGT();
  const everyLabels = useEveryLabels();
  const updateBot = useAtomCommand(serverEnvironment.updateBot, {
    label: "bot settings update",
    reportFailure: false,
  });
  const { canMove, move } = useMoveBot(environmentId);
  const { canDelete, deleteBot } = useDeleteBot(environmentId);
  const routinesQuery = useEnvironmentQuery(
    serverEnvironment.botsLive({ environmentId, input: {} }),
  );
  const archived = bot.archivedAt !== null;
  const canUpdateBot = useAtomValue(serverEnvironment.updateBot.permissionAtom(environmentId));
  const canWriteFiles = useAtomValue(serverEnvironment.writeBotFile.permissionAtom(environmentId));
  const editable = canUpdateBot && !archived;
  const permissionMode = useBotRuntimeMode(environmentId, bot);
  const learns =
    useAtomValue(serverEnvironment.configValueAtom(environmentId))?.environment.capabilities
      .botLearning === true;
  // A line in the chat still leads to a skill that was deleted since.
  const keeps = (file: string) =>
    !isSkillKey(file) ||
    routinesQuery.data?.skills?.some(
      ({ botId, name }) => botId === bot.id && name === skillName(file),
    ) === true;
  const documents = useBotFiles(
    environmentId,
    bot.id,
    initialFile !== undefined && keeps(initialFile) ? initialFile : undefined,
  );
  const { usage, tasks: taskUsage } = useBotUsage(environmentId, bot);
  const [page, setPage] = useState<SheetPage>(
    initialFile ?? (initialRoutineId === undefined ? "root" : "routine-editor"),
  );
  // The first page is simply there; after that a page comes from the side it was opened from.
  const [direction, setDirection] = useState<"forward" | "back">();
  const [editingRoutineId, setEditingRoutineId] = useState<BotRoutineId | null>(
    initialRoutineId ?? null,
  );
  const [routineIdea, setRoutineIdea] = useState(initialRoutineIdea);
  const closePendingRef = useRef(false);
  // The address drops the request before the sheet has mounted its fields.
  const [nameFirst] = useState(startsOnName);

  const purpose = bot.purpose === DEFAULT_BOT_PURPOSE ? "" : bot.purpose;
  const [nameDraft, setNameDraft] = useSavedDraft(bot.name);
  const [purposeDraft, setPurposeDraft] = useSavedDraft(purpose);
  const [saving, setSaving] = useState<SavingField | null>(null);

  const goTo = (next: SheetPage) => {
    setDirection("forward");
    setPage(next);
  };
  const goBack = (next: SheetPage) => {
    setDirection("back");
    setPage(next);
  };

  /** Sends one change. True when it landed; a failure says `failureTitle` and why. */
  const update = async (
    change: Omit<BotUpdateInput, "id">,
    failureTitle: string,
    field?: SavingField,
  ): Promise<boolean> => {
    if (field !== undefined) {
      if (saving === field) return false;
      setSaving(field);
    }
    const result = await updateBot({ environmentId, input: { ...change, id: bot.id } });
    if (field !== undefined) setSaving(null);
    if (result._tag === "Success") return true;
    if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: failureTitle,
        description: error instanceof Error ? error.message : undefined,
      });
    }
    return false;
  };

  /** Commits one identity field when it changed. True when nothing blocks closing the sheet. */
  const commitIdentity = async (field: "name" | "purpose"): Promise<boolean> => {
    // Left as it was, it is not written back: a saved purpose may not look like a typed one.
    const untouched = field === "name" ? nameDraft === bot.name : purposeDraft === purpose;
    if (!editable || untouched) return true;
    if (field === "name") {
      const name = nameDraft.trim();
      if (name === bot.name) return true;
      if (name === "") {
        toastManager.add({ type: "warning", title: gt`Bot name cannot be empty` });
        setNameDraft(bot.name);
        return true;
      }
      const saved = await update({ name }, gt`Could not rename the bot.`);
      if (!saved) setNameDraft(bot.name);
      return saved;
    }
    const next = purposeDraft.replace(/\s*\n\s*/g, " ").trim();
    if (next === purpose) return true;
    const saved = await update({ purpose: next }, gt`Could not update the purpose.`);
    if (!saved) setPurposeDraft(purpose);
    return saved;
  };

  const requestClose = () => {
    closePendingRef.current = true;
    void Promise.all([
      documents.saveAll().then((outcomes) => outcomes.every(Boolean)),
      commitIdentity("name"),
      commitIdentity("purpose"),
    ]).then((outcomes) => {
      if (!closePendingRef.current) return;
      closePendingRef.current = false;
      if (outcomes.every(Boolean)) onClose();
    });
  };

  const botRoutines = (routinesQuery.data?.routines ?? []).filter(
    (routine) => routine.botId === bot.id,
  );
  const activeRoutineCount = botRoutines.filter(
    (routine) => routine.enabled && routine.nextRunAt !== null,
  ).length;
  const editingRoutine = botRoutines.find((routine) => routine.id === editingRoutineId) ?? null;
  const routinesLoading = routinesQuery.data === null && routinesQuery.isPending;
  const routineMissing = editingRoutineId !== null && editingRoutine === null;
  const skills = (routinesQuery.data?.skills ?? []).filter((skill) => skill.botId === bot.id);
  const learned = (routinesQuery.data?.learned ?? []).filter((entry) => entry.botId === bot.id);
  // A routine or a skill removed elsewhere drops its editor back to the list rather than editing a
  // ghost.
  const shownPage = routinesLoading
    ? page
    : page === "routine-editor" && routineMissing
      ? "routines"
      : keeps(page)
        ? page
        : "skills";
  const filePage =
    shownPage === "soul" || shownPage === "memory" || isSkillKey(shownPage) ? shownPage : null;
  const routes = bot.swarmRoutes ?? [];
  const totalTokens = usage === null ? 0 : usage.allTime.inputTokens + usage.allTime.outputTokens;

  const openRoutineEditor = (id: BotRoutineId | null, idea?: BotRoutineIdea) => {
    setEditingRoutineId(id);
    setRoutineIdea(idea);
    goTo("routine-editor");
  };

  const pageTitle: Record<Exclude<SheetPage, `skill:${string}`>, string> = {
    root: gt`Bot settings`,
    soul: gt`Instructions`,
    memory: gt({ context: "what a bot remembers" })`Memory`,
    skills: gt`Skills`,
    learned: gt`What it learned`,
    routes: gt`Worker routing`,
    routines: gt`Routines`,
    "routine-editor": editingRoutine?.name ?? (routinesLoading ? gt`Routines` : gt`New routine`),
    usage: gt`Usage`,
    "look-around": gt`Look around`,
  };

  const content =
    filePage !== null ? (
      <BotFilePage
        file={filePage}
        asks={learns}
        readOnly={!canWriteFiles}
        state={documents.files[filePage] ?? null}
        onModeChange={(editing) => documents.patch(filePage, (entry) => ({ ...entry, editing }))}
        onDraftChange={(draft) => documents.patch(filePage, (entry) => ({ ...entry, draft }))}
        onSave={() => void documents.save(filePage)}
        onReload={() => void documents.reload(filePage)}
        onOverwrite={() => void documents.overwrite(filePage)}
      />
    ) : shownPage === "skills" ? (
      <BotSkillsPage
        botName={bot.name}
        skills={skills}
        editable={canWriteFiles}
        onOpen={(name) => {
          void documents.load(skillKey(name));
          goTo(skillKey(name));
        }}
        onDelete={documents.deleteSkill}
      />
    ) : shownPage === "learned" ? (
      <BotLearnedPage
        environmentId={environmentId}
        botName={bot.name}
        learned={learned}
        onUndone={(file) => void documents.load(file)}
      />
    ) : shownPage === "usage" ? (
      <BotUsagePage usage={usage} tasks={taskUsage} botName={bot.name} />
    ) : shownPage === "look-around" ? (
      <BotLookAroundPage environmentId={environmentId} bot={bot} editable={editable} />
    ) : shownPage === "routes" ? (
      <BotWorkerRoutes
        environmentId={environmentId}
        bot={bot}
        editable={editable}
        saving={saving === "routes"}
        onSaveRoutes={(next) =>
          update({ swarmRoutes: [...next] }, gt`Could not update worker routes.`, "routes")
        }
      />
    ) : shownPage === "routines" ? (
      <BotRoutinesListPage
        environmentId={environmentId}
        bot={bot}
        editable={editable}
        onOpenEditor={(id) => openRoutineEditor(id)}
        onCreate={(idea) => openRoutineEditor(null, idea)}
      />
    ) : shownPage === "routine-editor" ? (
      routineMissing ? (
        <div role="status" aria-label={gt`Loading routines`} className="flex flex-col gap-4 p-4">
          <Skeleton shape="card" className="h-16" />
          <Skeleton shape="card" className="h-28" />
        </div>
      ) : (
        <BotRoutineEditorPage
          key={editingRoutineId ?? "new"}
          environmentId={environmentId}
          bot={bot}
          routine={editingRoutine}
          idea={routineIdea}
          editable={editable}
          onDone={() => goBack("routines")}
        />
      )
    ) : (
      <ScrollArea focusRing={false} radius="none" className="min-h-0 flex-1">
        <BotSettingsHero
          bot={bot}
          name={nameDraft}
          purpose={purposeDraft}
          savedPurpose={purpose}
          focusName={nameFirst && direction === undefined}
          editable={editable}
          savingAvatar={saving === "avatar"}
          onNameChange={setNameDraft}
          onPurposeChange={setPurposeDraft}
          onCommit={(field) => void commitIdentity(field)}
          onPickCharacter={(avatarHue) => {
            if (avatarHue === bot.avatarHue) return;
            void update({ avatarHue }, gt`Could not change the bot character.`, "avatar");
          }}
        />
        <div className="flex min-w-0 flex-col gap-6 px-4 py-5">
          <BotSettingsSection>
            <BotProjectRow
              environmentId={environmentId}
              bot={bot}
              roster={routinesQuery.data?.bots ?? []}
            />
          </BotSettingsSection>

          <BotSettingsSection title={<T>Brain</T>}>
            <BotSettingsControlRow icon={<BrainIcon />} label={<T>Model</T>}>
              <BotModelPicker
                framed
                environmentId={environmentId}
                projectId={bot.projectId}
                value={bot.modelSelection}
                disabled={!editable || saving === "model"}
                onChange={(modelSelection) =>
                  void update({ modelSelection }, gt`Could not update the model.`, "model")
                }
              />
            </BotSettingsControlRow>
            <BotSettingsControlRow
              icon={<ClipboardCheckIcon />}
              label={<T>Review model</T>}
              hint={
                usesWriterModelForReview(bot) ? (
                  <T>Same as the writer, in a fresh thread</T>
                ) : (
                  <T>Pinned for every fresh-thread review</T>
                )
              }
            >
              <BotModelPicker
                framed
                environmentId={environmentId}
                projectId={bot.projectId}
                value={bot.reviewModelSelection ?? null}
                disabled={!editable || saving === "review-model"}
                onChange={(reviewModelSelection) =>
                  void update(
                    { reviewModelSelection },
                    gt`Could not update the review model.`,
                    "review-model",
                  )
                }
              />
            </BotSettingsControlRow>
            {bot.role === "master" ? (
              <BotSettingsLinkRow
                icon={<WaypointsIcon />}
                label={<T>Worker routing</T>}
                hint={<T>Which models do the jobs it hands out</T>}
                value={routes.length === 0 ? gt`Automatic` : routes.length}
                onClick={() => goTo("routes")}
              />
            ) : null}
          </BotSettingsSection>

          <BotSettingsSection
            title={<T>Rules</T>}
            note={
              <T>
                The permission mode covers conversations and assigned work, from the next message
                on.
              </T>
            }
          >
            <BotSettingsToggleRow
              icon={<ListChecksIcon />}
              label={<T>Require plan approval</T>}
              hint={<T>Shows you a plan before it changes files</T>}
              checked={bot.planGate}
              disabled={!editable}
              onCheckedChange={(planGate) =>
                void update({ planGate }, gt`Could not change plan approval.`)
              }
            />
            <BotSettingsToggleRow
              icon={<BadgeCheckIcon />}
              label={<T>Review finished work</T>}
              hint={<T>A fresh reviewer checks each task first</T>}
              checked={bot.reviewGate}
              disabled={!editable}
              onCheckedChange={(reviewGate) =>
                void update({ reviewGate }, gt`Could not change the review gate.`)
              }
            />
            <BotRuntimeModeRow
              value={permissionMode.mode}
              options={permissionMode.options}
              disabled={!editable}
              onChange={(runtimeMode) =>
                void update({ runtimeMode }, gt`Could not change the permission mode.`)
              }
            />
            {bot.role === "chief" ? null : (
              <BotSettingsToggleRow
                icon={<CrownIcon />}
                label={<T>Captain: leads the project&apos;s bots</T>}
                checked={bot.role === "master"}
                disabled={!editable}
                onCheckedChange={(captain) => {
                  const role = captain ? "master" : "teammate";
                  if (canMove) void move(bot, [{ id: bot.id, role }]);
                  else void update({ role }, gt`Could not change the bot's role.`);
                }}
              />
            )}
          </BotSettingsSection>

          <BotSettingsSection
            title={<T context="what the bot does without being asked">On its own</T>}
          >
            <BotSettingsLinkRow
              icon={<RoutineIcon />}
              label={<T>Routines</T>}
              hint={<T>Work it starts at a time you pick</T>}
              value={activeRoutineCount === 0 ? undefined : activeRoutineCount}
              onClick={() => goTo("routines")}
            />
            <BotSettingsLinkRow
              icon={<ScanSearchIcon />}
              label={<T>Look around</T>}
              hint={
                bot.lookAround.enabled ? (
                  everyLabels[bot.lookAround.every]
                ) : (
                  <T>Read-only scans that list next steps on your home</T>
                )
              }
              value={bot.lookAround.enabled ? gt({ context: "setting that is on" })`On` : undefined}
              onClick={() => goTo("look-around")}
            />
          </BotSettingsSection>

          <BotSettingsSection title={<T>Knowledge</T>}>
            <BotSettingsLinkRow
              icon={<FileTextIcon />}
              label={<T>Instructions</T>}
              hint={BOT_FILE_NAME.soul}
              onClick={() => goTo("soul")}
            />
            <BotSettingsLinkRow
              icon={<NotebookPenIcon />}
              label={<T context="what a bot remembers">Memory</T>}
              hint={
                learns && documents.files.memory !== undefined
                  ? gt`${{ count: documents.files.memory.disk.trim().length }} of ${{ limit: BOT_MEMORY_LIMIT }} characters`
                  : BOT_FILE_NAME.memory
              }
              onClick={() => goTo("memory")}
            />
            {learns ? (
              <>
                <BotSettingsLinkRow
                  icon={<PuzzleIcon />}
                  label={<T>Skills</T>}
                  hint={<T>Ways of working you approved</T>}
                  value={skills.length === 0 ? undefined : skills.length}
                  onClick={() => goTo("skills")}
                />
                <BotSettingsLinkRow
                  icon={<HistoryIcon />}
                  label={<T>What it learned</T>}
                  hint={<T>The latest changes you saved, with a way back</T>}
                  onClick={() => goTo("learned")}
                />
              </>
            ) : null}
          </BotSettingsSection>

          <BotSettingsSection>
            <BotSettingsLinkRow
              icon={<GaugeIcon />}
              label={<T>Usage</T>}
              hint={<T>Tokens the bot's own turns consumed</T>}
              value={totalTokens === 0 ? undefined : formatTokensCompact(totalTokens)}
              onClick={() => goTo("usage")}
            />
            <BotSettingsLinkRow
              icon={archived ? <ArchiveRestoreIcon /> : <ArchiveIcon />}
              label={archived ? <T>Unarchive bot</T> : <T>Archive bot</T>}
              navigates={false}
              disabled={!canUpdateBot}
              onClick={() =>
                void update(
                  { archived: !archived },
                  archived ? gt`Could not unarchive the bot.` : gt`Could not archive the bot.`,
                )
              }
            />
            {canDelete ? (
              <BotSettingsLinkRow
                icon={<Trash2Icon className="text-destructive-foreground" />}
                label={
                  <span className="text-destructive-foreground">
                    <T>Delete bot</T>
                  </span>
                }
                navigates={false}
                onClick={() => void deleteBot(bot)}
              />
            ) : null}
          </BotSettingsSection>
        </div>
      </ScrollArea>
    );

  return (
    <RightPanelSheet open={open} onClose={requestClose} animationDurationMs={animationDurationMs}>
      <div
        style={botToneStyle(bot.avatarHue)}
        className="bot-tone flex h-full min-w-0 flex-col overflow-x-clip"
      >
        <header
          className={cn(
            "flex h-13 shrink-0 items-center gap-2 border-b px-3 transition-colors duration-300 motion-reduce:transition-none",
            shownPage === "root" ? "border-transparent" : "border-border/60",
          )}
        >
          {shownPage === "root" ? null : (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={
                shownPage === "routine-editor"
                  ? gt`Back to routines`
                  : isSkillKey(shownPage)
                    ? gt`Back to skills`
                    : gt`Back to bot settings`
              }
              onClick={() =>
                goBack(
                  shownPage === "routine-editor"
                    ? "routines"
                    : isSkillKey(shownPage)
                      ? "skills"
                      : "root",
                )
              }
            >
              <ChevronLeftIcon />
            </Button>
          )}
          <h2
            key={shownPage}
            className="min-w-0 flex-1 truncate px-1 text-sm font-semibold text-foreground motion-safe:animate-label-in"
          >
            {isSkillKey(shownPage) ? skillName(shownPage) : pageTitle[shownPage]}
          </h2>
          <Button variant="ghost" size="icon-sm" aria-label={gt`Close`} onClick={requestClose}>
            <XIcon />
          </Button>
        </header>
        <div
          key={shownPage}
          data-from={direction}
          className="flex min-h-0 min-w-0 flex-1 flex-col transition-[translate,opacity] duration-350 ease-drawer motion-reduce:transition-none data-[from=back]:starting:-translate-x-8 data-[from=back]:starting:opacity-0 data-[from=forward]:starting:translate-x-8 data-[from=forward]:starting:opacity-0"
        >
          {content}
        </div>
      </div>
    </RightPanelSheet>
  );
}
