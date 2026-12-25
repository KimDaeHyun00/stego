import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@stego-dev/client-runtime/state/runtime";
import {
  type Bot,
  type BotTask,
  type BotUpdateInput,
  type EnvironmentId,
} from "@stego-dev/contracts";
import { T, useGT, useMessages } from "gt-react";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  FilesIcon,
  HistoryIcon,
  MessageSquareIcon,
  MoreHorizontalIcon,
  PanelRightIcon,
  PencilIcon,
  SettingsIcon,
  Trash2Icon,
  WaypointsIcon,
} from "lucide-react";
import { useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from "react";

import { isElectron } from "~/env";
import { tickTextContent } from "~/lib/tickTextContent";
import { cn } from "~/lib/utils";
import type { BotActivity } from "~/state/bots";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "~/workspaceTitlebar";
import { formatWorkingTimerNow } from "../chat/TimelineWorkGroupRows.logic";
import { Button } from "../ui/button";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";
import { BotAvatar } from "./BotAvatar";
import { BotCharacterPicker } from "./BotCharacterPicker";
import { BotHistoryList } from "./BotHistoryList";
import { BotStatusMark } from "./BotStatus";
import { classifyBotStatus } from "./BotStatus.logic";
import { Segmented } from "../Segmented";
import { PhaseMark } from "../swarm/LiveSwarmPeople";
import { botCharacter } from "./botCharacters";
import { botLine } from "./botRecipes";
import { useDeleteBot } from "./useDeleteBot";
import { useMoveBot } from "./useMoveBot";

export type BotSurface = "chat" | "swarm";

export function reportBotActionFailure(
  result: AtomCommandResult<unknown, unknown>,
  fallback: string,
) {
  if (isAtomCommandInterrupted(result)) return;
  if (result._tag !== "Failure") return;
  const failure = squashAtomCommandFailure(result);
  toastManager.add({
    type: "error",
    title: failure instanceof Error ? failure.message : fallback,
  });
}

type StatusTone = "working" | "approval" | "answer" | "stuck" | "quiet";

function useBotStatus({
  bot,
  activity,
}: {
  readonly bot: Bot;
  readonly activity: BotActivity;
}): { readonly label: string; readonly tone: StatusTone } | null {
  const gt = useGT();
  if (bot.archivedAt !== null) {
    return { label: gt({ context: "sidebar section, archived bots" })`Archived`, tone: "quiet" };
  }
  const status = classifyBotStatus(activity);
  switch (status) {
    case "approval":
      return { label: gt`Needs approval`, tone: status };
    case "answer":
      return { label: gt`Answer needed`, tone: status };
    case "stuck":
      return {
        label: gt({ context: "state of a swarm that cannot go on alone" })`Stuck`,
        tone: status,
      };
    case "working":
      return { label: gt`Working`, tone: status };
    case "idle":
      return null;
  }
}

const statusToneClassName: Record<StatusTone, string> = {
  working: "text-secondary-label",
  approval: "text-warning-foreground",
  answer: "text-info-foreground",
  stuck: "text-warning-foreground",
  quiet: "text-muted-foreground",
};

function StatusLabel({
  label,
  tone,
  since,
  environmentId,
}: {
  readonly label: string;
  readonly tone: StatusTone;
  readonly since: string | null;
  readonly environmentId: EnvironmentId;
}) {
  return (
    // Keyed by the words, so each new state rises into place instead of swapping under the reader.
    <span
      key={label}
      className={cn(
        "flex shrink-0 items-center gap-1.5 motion-safe:animate-label-in @max-[30rem]/bot-header:min-w-0 @max-[30rem]/bot-header:shrink",
        statusToneClassName[tone],
      )}
    >
      {tone === "quiet" ? null : <BotStatusMark status={tone} />}
      <span className="min-w-0 truncate">{label}</span>
      {since === null ? null : (
        <span
          ref={tickTextContent(() => formatWorkingTimerNow(since, environmentId), true)}
          className="shrink-0 text-muted-foreground tabular-nums @max-[24rem]/bot-header:hidden"
        />
      )}
    </span>
  );
}

function IdentityField({
  field,
  value,
  onCommit,
  onCancel,
}: {
  readonly field: "name" | "purpose";
  readonly value: string;
  readonly onCommit: (value: string) => void;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") {
      event.preventDefault();
      onCommit(event.currentTarget.value);
    } else if (event.key === "Escape") {
      event.preventDefault();
      onCancel();
    }
  };
  return (
    <input
      autoFocus
      dir="auto"
      aria-label={field === "name" ? gt`Bot name` : gt`Bot purpose`}
      placeholder={field === "name" ? undefined : gt`What this bot is for`}
      className={cn(
        "w-full min-w-0 rounded-sm bg-transparent outline-none ring-1 ring-inset ring-ring/50 focus:ring-ring",
        field === "name"
          ? "text-sm leading-5 font-semibold text-foreground"
          : "text-xs leading-4 text-muted-foreground",
      )}
      defaultValue={value}
      onBlur={(event) => onCommit(event.currentTarget.value)}
      onFocus={(event) => event.currentTarget.select()}
      onKeyDown={onKeyDown}
    />
  );
}

function HeaderButton({
  label,
  pressed,
  onClick,
  children,
  className,
  ref,
  ...attributes
}: {
  readonly label: string;
  readonly pressed: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
  readonly className?: string;
  readonly ref?: Ref<HTMLButtonElement> | undefined;
  readonly "data-right-panel-toggle"?: true;
}) {
  return (
    <SharedTooltipTrigger
      render={
        <Button
          {...attributes}
          ref={ref}
          variant={pressed ? "secondary" : "ghost-muted"}
          size="icon-sm"
          aria-label={label}
          aria-pressed={pressed}
          onClick={onClick}
          className={className}
        />
      }
      label={label}
    >
      {children}
    </SharedTooltipTrigger>
  );
}

/** Who you are talking to and what they are doing right now. */
export function BotDetailHeader({
  bot,
  environmentId,
  activity,
  workingSince,
  switchedAccount,
  runningOn,
  workspaceLabel,
  surface,
  onPickSurface,
  finished,
  allTasks,
  onOpenFinished,
  workOpen,
  workButtonRef,
  onToggleWork,
  onToggleFiles,
  settingsOpen,
  onToggleSettings,
  onOpenSettings,
  onCopyBot,
  renameRequested,
  reserveWindowControls,
}: {
  readonly bot: Bot;
  readonly environmentId: EnvironmentId;
  readonly activity: BotActivity;
  readonly workingSince: string | null;
  readonly switchedAccount: boolean;
  readonly runningOn: { readonly instance: string; readonly model: string } | null;
  readonly workspaceLabel: string;
  readonly surface: BotSurface;
  /** Null for a bot that has a chat only. */
  readonly onPickSurface: ((surface: BotSurface) => void) | null;
  readonly finished: ReadonlyArray<BotTask>;
  readonly allTasks: ReadonlyArray<BotTask>;
  readonly onOpenFinished: (task: BotTask) => void;
  /** Null while there is no work to look into. */
  readonly workOpen: boolean | null;
  readonly workButtonRef: Ref<HTMLButtonElement>;
  readonly onToggleWork: () => void;
  /** Null while the panel of files and pages shows its own toggle. */
  readonly onToggleFiles: (() => void) | null;
  readonly settingsOpen: boolean;
  readonly onToggleSettings: () => void;
  readonly onOpenSettings: () => void;
  readonly onCopyBot: () => void;
  /** True for a moment, when a menu elsewhere opened the page to rename the bot. */
  readonly renameRequested: boolean;
  readonly reserveWindowControls: boolean;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const archived = bot.archivedAt !== null;
  const canUpdate =
    useAtomValue(serverEnvironment.updateBot.permissionAtom(environmentId)) && !archived;
  const updateBot = useAtomCommand(serverEnvironment.updateBot, {
    label: "bot update",
    reportFailure: false,
  });
  const { canMove, move } = useMoveBot(environmentId);
  const { canDelete, deleteBot } = useDeleteBot(environmentId);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [savingAvatar, setSavingAvatar] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const actionsRef = useRef<HTMLDivElement>(null);
  const historyButtonRef = useRef<HTMLButtonElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  // Name and purpose edit in place, as a thread title does; only one at a time.
  const [editing, setEditing] = useState<"name" | "purpose" | null>(null);
  if (editing !== null && !canUpdate) setEditing(null);
  if (renameRequested && canUpdate && editing !== "name") setEditing("name");
  const status = useBotStatus({ bot, activity });

  const update = async (patch: Omit<BotUpdateInput, "id">, fallback: string) => {
    const result = await updateBot({ environmentId, input: { id: bot.id, ...patch } });
    if (result._tag !== "Success") reportBotActionFailure(result, fallback);
    return result._tag === "Success";
  };
  const commitIdentity = (field: "name" | "purpose", rawValue: string) => {
    setEditing(null);
    const value = rawValue.trim();
    if (value === (field === "name" ? bot.name : bot.purpose)) return;
    if (field === "name" && value.length === 0) {
      toastManager.add({ type: "warning", title: gt`Bot name cannot be empty` });
      return;
    }
    void (field === "name"
      ? update({ name: value }, gt`Could not rename the bot.`)
      : update({ purpose: value }, gt`Could not update the purpose.`));
  };
  const selectAvatar = async (avatarHue: number) => {
    if (savingAvatar || !canUpdate) return;
    if (botCharacter(bot.avatarHue).hue === avatarHue) {
      setPickerOpen(false);
      return;
    }
    setSavingAvatar(true);
    const saved = await update({ avatarHue }, gt`Could not change the bot character.`);
    setSavingAvatar(false);
    if (saved) setPickerOpen(false);
  };

  const avatar = (
    <BotAvatar
      hue={bot.avatarHue}
      activity={activity}
      switched={switchedAccount}
      face={archived ? "sleeping" : undefined}
      still={archived}
      className="size-9 md:size-7"
    />
  );
  // The default purpose is an agent instruction, not something the owner wrote about the bot.
  const purpose = botLine(bot, resolve);
  const historyLabel = gt({ context: "bot detail section" })`History`;
  const filesLabel = gt`Toggle right panel`;
  const hasHistory = finished.length > 0 && surface === "chat";

  return (
    <header
      className={cn(
        "surface-glass @container/bot-header flex min-h-(--workspace-topbar-height) shrink-0 items-center gap-2.5 border-b border-border/60 px-3 sm:px-4",
        isElectron && "drag-region",
        reserveWindowControls && "wco:pr-(--workspace-native-controls-inset)",
        COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
      )}
    >
      {canUpdate ? (
        <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
          <PopoverTrigger
            render={
              <button
                type="button"
                aria-label={gt`Change bot character`}
                className="flex shrink-0 cursor-pointer items-center justify-center rounded-full outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              />
            }
          >
            {avatar}
          </PopoverTrigger>
          <PopoverPopup
            align="start"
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
      ) : (
        avatar
      )}
      {/* One line, as a thread's header has; with less room the status goes under the name. */}
      <div className="flex min-w-0 flex-1 flex-col @min-[36rem]/bot-header:flex-row @min-[36rem]/bot-header:items-center @min-[36rem]/bot-header:gap-2.5">
        {editing === "name" ? (
          <IdentityField
            field="name"
            value={bot.name}
            onCommit={(value) => commitIdentity("name", value)}
            onCancel={() => setEditing(null)}
          />
        ) : canUpdate ? (
          <button
            type="button"
            aria-label={gt`Rename bot`}
            onClick={() => setEditing("name")}
            className="group/bot-name -mx-1 flex max-w-full cursor-text items-center gap-1.5 self-start rounded-sm px-1 text-left outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring @min-[36rem]/bot-header:max-w-1/2 @min-[36rem]/bot-header:shrink-0 @min-[36rem]/bot-header:self-auto"
          >
            <h1 className="min-w-0 truncate text-sm leading-4 font-semibold text-foreground @min-[36rem]/bot-header:leading-5">
              {bot.name}
            </h1>
            <PencilIcon
              aria-hidden
              className="size-3 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/bot-name:opacity-100 group-focus-visible/bot-name:opacity-100"
            />
          </button>
        ) : (
          <h1 className="min-w-0 truncate text-sm leading-4 font-semibold text-foreground @min-[36rem]/bot-header:leading-5">
            {bot.name}
          </h1>
        )}
        {editing === "purpose" ? (
          <IdentityField
            field="purpose"
            value={bot.purpose}
            onCommit={(value) => commitIdentity("purpose", value)}
            onCancel={() => setEditing(null)}
          />
        ) : (
          <p className="flex min-w-0 flex-1 items-center gap-1.5 text-xs leading-4 text-muted-foreground">
            {status === null ? null : (
              <StatusLabel
                key={status.label}
                label={status.label}
                tone={status.tone}
                since={status.tone === "working" ? workingSince : null}
                environmentId={environmentId}
              />
            )}
            {status === null || purpose === null ? null : (
              <span aria-hidden className="@max-[30rem]/bot-header:hidden">
                ·
              </span>
            )}
            {purpose === null ? (
              status === null ? (
                <span className="truncate">{workspaceLabel}</span>
              ) : null
            ) : canUpdate ? (
              <button
                type="button"
                aria-label={gt`Edit purpose`}
                onClick={() => setEditing("purpose")}
                className={cn(
                  "min-w-0 cursor-text truncate rounded-sm text-left outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  status !== null && "@max-[30rem]/bot-header:hidden",
                )}
              >
                {purpose}
              </button>
            ) : (
              <span className={cn("truncate", status !== null && "@max-[30rem]/bot-header:hidden")}>
                {purpose}
              </span>
            )}
          </p>
        )}
        <span role="status" className="sr-only">
          {status === null ? "" : gt`${{ bot: bot.name }}: ${{ status: status.label }}`}
        </span>
      </div>
      {onPickSurface === null ? null : (
        <Segmented
          label={gt`Bot surface`}
          size="sm"
          value={surface}
          onChange={onPickSurface}
          options={[
            {
              value: "chat",
              icon: MessageSquareIcon,
              label: (
                <span className="@max-[42rem]/bot-header:sr-only">
                  <T>Chat</T>
                </span>
              ),
            },
            {
              value: "swarm",
              icon: WaypointsIcon,
              label: (
                <>
                  <span className="@max-[42rem]/bot-header:sr-only">
                    <T>Swarm</T>
                  </span>
                  {activity.swarm === null ? null : <PhaseMark phase={activity.swarm.phase} />}
                </>
              ),
            },
          ]}
        />
      )}
      {/* A narrow header keeps its room for who this is; what leaves the row is in the menu. */}
      <div ref={actionsRef} className="flex shrink-0 items-center gap-0.5">
        {hasHistory ? (
          <Popover open={historyOpen} onOpenChange={setHistoryOpen}>
            <SharedTooltipTrigger
              render={
                <PopoverTrigger
                  render={
                    <Button
                      ref={historyButtonRef}
                      variant={historyOpen ? "secondary" : "ghost-muted"}
                      size="icon-sm"
                      aria-label={historyLabel}
                      className="@max-[30rem]/bot-header:hidden"
                    />
                  }
                />
              }
              label={historyLabel}
            >
              <HistoryIcon />
            </SharedTooltipTrigger>
            <PopoverPopup
              align="end"
              width="lg"
              padding="none"
              aria-label={historyLabel}
              anchor={actionsRef}
              finalFocus={() =>
                historyButtonRef.current?.checkVisibility() === false ? menuButtonRef.current : true
              }
            >
              <BotHistoryList
                tasks={finished}
                allTasks={allTasks}
                onOpen={(task) => {
                  setHistoryOpen(false);
                  onOpenFinished(task);
                }}
              />
            </PopoverPopup>
          </Popover>
        ) : null}
        {workOpen === null ? null : (
          <HeaderButton
            ref={workButtonRef}
            label={gt`View work detail`}
            pressed={workOpen}
            onClick={onToggleWork}
            className="@max-[30rem]/bot-header:hidden"
          >
            <PanelRightIcon />
          </HeaderButton>
        )}
        {onToggleFiles === null ? null : (
          <HeaderButton
            label={filesLabel}
            pressed={false}
            onClick={onToggleFiles}
            className="@max-[30rem]/bot-header:hidden"
            data-right-panel-toggle
          >
            <FilesIcon />
          </HeaderButton>
        )}
        <HeaderButton
          label={gt`Bot settings`}
          pressed={settingsOpen}
          onClick={onToggleSettings}
          className="@max-[36rem]/bot-header:hidden"
        >
          <SettingsIcon />
        </HeaderButton>
        <Menu>
          <MenuTrigger
            render={
              <Button
                ref={menuButtonRef}
                variant="ghost-muted"
                size="icon-sm"
                aria-label={gt`Bot actions`}
              />
            }
          >
            <MoreHorizontalIcon />
          </MenuTrigger>
          <MenuPopup align="end">
            {runningOn === null ? null : (
              <>
                <MenuGroup>
                  <MenuGroupLabel className="max-w-64 whitespace-normal">
                    {gt`Running on ${{ instance: runningOn.instance }} · ${{ model: runningOn.model }}`}
                    {switchedAccount ? (
                      <>
                        {" · "}
                        {gt`account switched`}
                      </>
                    ) : null}
                  </MenuGroupLabel>
                </MenuGroup>
                <MenuSeparator />
              </>
            )}
            <MenuGroup>
              <MenuGroupLabel className="max-w-64">
                <span className="block truncate">{workspaceLabel}</span>
              </MenuGroupLabel>
              {hasHistory ? (
                <MenuItem onClick={() => setHistoryOpen(true)}>
                  <HistoryIcon aria-hidden />
                  {historyLabel}
                </MenuItem>
              ) : null}
              {workOpen === null ? null : (
                <MenuItem onClick={onToggleWork}>
                  <PanelRightIcon aria-hidden />
                  {workOpen ? <T>Hide work detail</T> : <T>View work detail</T>}
                </MenuItem>
              )}
              {onToggleFiles === null ? null : (
                <MenuItem onClick={onToggleFiles}>
                  <FilesIcon aria-hidden />
                  {filesLabel}
                </MenuItem>
              )}
              <MenuItem onClick={() => setEditing("name")} disabled={!canUpdate}>
                <PencilIcon aria-hidden />
                <T>Rename bot</T>
              </MenuItem>
              <MenuItem onClick={() => setEditing("purpose")} disabled={!canUpdate}>
                <PencilIcon aria-hidden />
                <T>Edit purpose</T>
              </MenuItem>
              <MenuItem onClick={onOpenSettings}>
                <SettingsIcon aria-hidden />
                <T>Bot settings</T>
              </MenuItem>
            </MenuGroup>
            <MenuSeparator />
            <MenuCheckboxItem
              variant="switch"
              checked={bot.planGate}
              onCheckedChange={(checked) =>
                void update({ planGate: checked === true }, gt`Could not update plan approval.`)
              }
            >
              <T>Require plan approval</T>
            </MenuCheckboxItem>
            {bot.role === "chief" ? null : (
              <>
                <MenuCheckboxItem
                  variant="switch"
                  checked={bot.role === "master"}
                  onCheckedChange={(checked) => {
                    const role = checked === true ? "master" : "teammate";
                    if (canMove && !archived) void move(bot, [{ id: bot.id, role }]);
                    else void update({ role }, gt`Could not update the team role.`);
                  }}
                >
                  <T>Captain: leads the project&apos;s bots</T>
                </MenuCheckboxItem>
                <MenuSeparator />
                <MenuItem onClick={onCopyBot}>
                  <T>Copy to another project</T>
                </MenuItem>
              </>
            )}
            <MenuSeparator />
            {archived ? (
              <MenuItem
                onClick={() => void update({ archived: false }, gt`Could not unarchive the bot.`)}
              >
                <ArchiveRestoreIcon aria-hidden />
                <T>Unarchive bot</T>
              </MenuItem>
            ) : (
              <MenuItem
                onClick={() => void update({ archived: true }, gt`Could not archive the bot.`)}
              >
                <ArchiveIcon aria-hidden />
                <T>Archive bot</T>
              </MenuItem>
            )}
            {canDelete ? (
              <MenuItem variant="destructive" onClick={() => void deleteBot(bot)}>
                <Trash2Icon aria-hidden />
                <T>Delete bot</T>
              </MenuItem>
            ) : null}
          </MenuPopup>
        </Menu>
      </div>
    </header>
  );
}
