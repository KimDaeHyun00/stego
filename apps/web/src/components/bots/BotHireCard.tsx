import {
  type Bot,
  BOT_SUGGESTION_ASK_MAX_LENGTH,
  type BotHireMember,
  type EnvironmentId,
  hireMembers,
} from "@stego-dev/contracts";
import * as Equal from "effect/Equal";
import { T, useGT } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { useRef, useState } from "react";

import { cn } from "~/lib/utils";
import type { BotHireRequest } from "~/state/bots";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { DotMatrix } from "../DotMatrix";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { BotAvatar } from "./BotAvatar";
import { reportBotActionFailure } from "./BotDetailHeader";
import { BotHireMemberDialog } from "./BotHireMemberDialog";
import { arriveClassName } from "./BotMessage";
import { BotModelName } from "./BotModelName";
import { BotRoleTag } from "./BotStatus";
import { useBotProjectName } from "./useBotProjectName";

/** One proposed bot at a glance. It opens everything there is to read and to change about it. */
function HireRow({
  environmentId,
  member,
  leads,
  joins,
  onOpen,
}: {
  readonly environmentId: EnvironmentId;
  readonly member: BotHireMember;
  readonly leads: boolean;
  readonly joins: boolean;
  readonly onOpen: () => void;
}) {
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      onClick={onOpen}
      className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-start outline-hidden transition-colors duration-150 hover:bg-foreground/4 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring pointer-coarse:py-2.5 motion-reduce:transition-none"
    >
      {member.avatarHue === undefined ? null : (
        <span
          className={cn(
            "flex shrink-0 transition-[opacity,scale] duration-350 ease-spring-pop motion-reduce:transition-none",
            !joins && "scale-90 opacity-50",
          )}
        >
          <BotAvatar hue={member.avatarHue} still className="size-8" />
        </span>
      )}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="min-w-0 truncate text-sm leading-5 font-medium text-foreground">
            {member.name}
          </span>
          <BotRoleTag role={leads ? "master" : "teammate"} name={member.name} />
          <span className="ms-auto flex min-w-0">
            <BotModelName selection={member.modelSelection} environmentId={environmentId} />
          </span>
        </span>
        <span className="line-clamp-2 text-xs leading-4.5 wrap-anywhere text-muted-foreground">
          {member.purpose}
        </span>
      </span>
      <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
    </button>
  );
}

/**
 * A bot asks its owner for others, one or whole teams, and one answer settles them all. It goes
 * back to that bot in the owner's language, so it goes on with the work. What the card lists
 * follows Paperclip's HireAgentPayload, and asking for changes its approvals (MIT).
 */
export function BotHireCard({
  environmentId,
  request,
  bot,
  bots,
  canDecide,
}: {
  readonly environmentId: EnvironmentId;
  readonly request: BotHireRequest;
  /** The one that asks. */
  readonly bot: Bot;
  /** All there are. */
  readonly bots: ReadonlyArray<Bot>;
  readonly canDecide: boolean;
}) {
  const gt = useGT();
  const projectName = useBotProjectName(environmentId);
  const create = useAtomCommand(serverEnvironment.startBotSuggestion, {
    label: "bot hire approve",
    reportFailure: false,
  });
  const refuse = useAtomCommand(serverEnvironment.dismissBotSuggestion, {
    label: "bot hire refuse",
    reportFailure: false,
  });
  const [deciding, setDeciding] = useState<"create" | "refuse" | "change" | null>(null);
  const [edits, setEdits] = useState<Readonly<Record<number, Partial<BotHireMember>>>>({});
  const [leftOut, setLeftOut] = useState<ReadonlyArray<number>>([]);
  const [opened, setOpened] = useState<number | null>(null);
  /** What the owner wants different, while they write it. */
  const [wish, setWish] = useState<string | null>(null);
  const wishButtonRef = useRef<HTMLButtonElement>(null);

  const { hire, id, why } = request;
  const busy = !canDecide || deciding !== null;
  const proposed = hireMembers(hire);
  const several = proposed.length > 1;
  const members = proposed.map((member, index) => ({ ...member, ...edits[index] }));
  const joining = members.filter((_, index) => !leftOut.includes(index));
  // The server seats the first of a project that nobody leads yet.
  const leads = (member: BotHireMember) =>
    joining.find((other) => other.projectId === member.projectId) === member &&
    !bots.some(
      (mate) =>
        mate.archivedAt === null && mate.role === "master" && mate.projectId === member.projectId,
    );
  const setJoins = (index: number, joins: boolean) =>
    setLeftOut((current) =>
      joins ? current.filter((other) => other !== index) : [...current, index],
    );

  // The bot knows them by the names it proposed.
  const missing = proposed.flatMap(({ name }, index) => (leftOut.includes(index) ? [name] : []));
  const edited = proposed.flatMap((member, index) =>
    leftOut.includes(index) || Equal.equals(member, members[index]) ? [] : [member.name],
  );
  const approval = !several
    ? gt`Yes, add ${{ bot: hire.name }}. Go on with the work it is for.`
    : missing.length === 0
      ? gt`Yes, create them all and start the work.`
      : gt`Yes, but without ${{ bots: missing.join(", ") }}. Start the work.`;
  const words = wish?.trim() ?? "";

  // A decision that went through keeps the card busy until the request leaves the list.
  const decide = async (decision: "create" | "refuse" | "change") => {
    setDeciding(decision);
    const result =
      decision === "create"
        ? await create({
            environmentId,
            input: {
              id,
              members: joining,
              message:
                edited.length === 0
                  ? approval
                  : `${approval} ${gt`I changed ${{ bots: edited.join(", ") }}.`}`,
            },
          })
        : await refuse({
            environmentId,
            input: {
              id,
              message:
                decision === "change" ? words : gt`Not now. Go on without ${{ bot: hire.name }}.`,
            },
          });
    if (result._tag === "Success") return;
    setDeciding(null);
    reportBotActionFailure(result, gt`Could not send your answer. Try again.`);
  };

  const heading = several
    ? gt`${{ bot: bot.name }} proposes ${{ count: proposed.length }} bots`
    : gt`${{ bot: bot.name }} wants to add ${{ name: hire.name }}`;
  return (
    <section
      aria-label={heading}
      className={cn(
        "flex max-h-[min(26rem,40dvh)] w-full min-w-0 shrink-0 flex-col glass-panel rounded-xl px-3.5 py-3 starting:translate-y-2",
        arriveClassName,
      )}
    >
      <h3 className="flex min-w-0 shrink-0 items-center gap-2 text-xs font-medium text-foreground">
        <DotMatrix mark="approve" />
        <span className="min-w-0 wrap-anywhere">{heading}</span>
      </h3>
      <div className="-mx-2 mt-2 flex min-h-0 flex-col gap-2 overflow-y-auto px-2 text-xs leading-5">
        <p className="text-pretty wrap-anywhere text-foreground">{why}</p>
        {[...new Set(members.map((member) => member.projectId))].map((projectId) => (
          <div key={projectId} className="flex min-w-0 flex-col gap-0.5">
            <h4 className="truncate font-medium text-muted-foreground">{projectName(projectId)}</h4>
            <ul className="-mx-2 flex flex-col">
              {members.map((member, index) =>
                member.projectId === projectId ? (
                  <li key={proposed[index]!.name} className="flex min-w-0 items-center">
                    {several ? (
                      <label className="flex shrink-0 cursor-pointer items-center self-stretch ps-2 has-data-disabled:cursor-not-allowed">
                        <Checkbox
                          aria-label={member.name}
                          checked={!leftOut.includes(index)}
                          disabled={busy}
                          onCheckedChange={(joins) => setJoins(index, joins)}
                        />
                      </label>
                    ) : null}
                    <HireRow
                      environmentId={environmentId}
                      member={member}
                      leads={leads(member)}
                      joins={!leftOut.includes(index)}
                      onOpen={() => setOpened(index)}
                    />
                  </li>
                ) : null,
              )}
            </ul>
          </div>
        ))}
      </div>
      <form
        className="mt-2.5 flex shrink-0 flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy && words !== "") void decide("change");
        }}
      >
        {wish === null ? (
          <p role="status" className="text-xs leading-5 text-pretty text-muted-foreground">
            {missing.length + edited.length === 0 ? (
              <T>Nothing is created until you approve.</T>
            ) : (
              // A yes in words applies the proposal as the server has it.
              <T>Your changes only apply if you approve here, not in the chat.</T>
            )}
          </p>
        ) : (
          <Textarea
            autoFocus
            size="sm"
            rows={2}
            dir="auto"
            aria-label={gt`What should be different?`}
            placeholder={gt`What should be different?`}
            maxLength={BOT_SUGGESTION_ASK_MAX_LENGTH}
            value={wish}
            disabled={busy}
            onChange={(event) => setWish(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              } else if (event.key === "Escape") {
                event.preventDefault();
                setWish(null);
                wishButtonRef.current?.focus();
              }
            }}
          />
        )}
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          <Button
            ref={wishButtonRef}
            variant="ghost"
            size="xs"
            className="-ms-2 me-auto"
            disabled={busy}
            onClick={() => setWish(wish === null ? "" : null)}
          >
            {wish === null ? <T>Ask for changes</T> : <T>Cancel</T>}
          </Button>
          {wish === null ? (
            <>
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => void decide("refuse")}
              >
                {deciding === "refuse" ? <Spinner size="sm" /> : null}
                <T context="refuses a bot that asked for one more bot">Not now</T>
              </Button>
              <Button
                size="xs"
                disabled={busy || joining.length === 0}
                onClick={() => void decide("create")}
              >
                {deciding === "create" ? <Spinner size="sm" /> : null}
                {joining.length > 1 ? gt`Create ${{ count: joining.length }} bots` : <T>Add bot</T>}
              </Button>
            </>
          ) : (
            <Button type="submit" size="xs" disabled={busy || words === ""}>
              {deciding === "change" ? <Spinner size="sm" /> : null}
              <T>Send</T>
            </Button>
          )}
        </div>
      </form>
      {opened === null ? null : (
        <BotHireMemberDialog
          environmentId={environmentId}
          id={`${id}:${opened}`}
          member={members[opened]!}
          leads={leads(members[opened]!)}
          // Only a server that lists the members takes them back changed.
          readOnly={busy || hire.members === undefined}
          onChange={(edit) =>
            setEdits((current) => ({ ...current, [opened]: { ...current[opened], ...edit } }))
          }
          onLeaveOut={
            several && !busy && !leftOut.includes(opened)
              ? () => {
                  setJoins(opened, false);
                  setOpened(null);
                }
              : null
          }
          onClose={() => setOpened(null)}
        />
      )}
    </section>
  );
}
