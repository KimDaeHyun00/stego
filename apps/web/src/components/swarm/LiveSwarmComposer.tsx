import { useAtomValue } from "@effect/atom-react";
import {
  LIVE_SWARM_EVERYONE,
  LIVE_SWARM_LEAD,
  LIVE_SWARM_POST_MAX_LENGTH,
  type EnvironmentId,
  type LiveSwarmId,
  type LiveSwarmPost,
} from "@stego-dev/contracts";
import { T, useGT } from "gt-react";
import { ChevronDownIcon, UsersRoundIcon, XIcon } from "lucide-react";
import { useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";

import { composerSubmissionIntentForKey } from "~/composer-logic";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { useSoftwareKeyboardOpen } from "~/hooks/useSoftwareKeyboardOpen";
import { primaryServerKeybindingsAtom, serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { reportBotActionFailure } from "../bots/BotDetailHeader";
import { compactBotPreviewText } from "../bots/BotStatus.logic";
import { newSwarmIdempotencyKey } from "../bots/masterSwarm.logic";
import { ComposerActionButton } from "../chat/ComposerActionButton";
import { ComposerSurface, composerMainSurfaceClassName } from "../chat/ComposerSurface";
import { DotMatrix } from "../DotMatrix";
import type { DotMatrixMark } from "../dotMatrix.logic";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { isUnderWay, type LiveSwarmPhase, type SwarmHitch } from "./liveSwarm.logic";
import { PersonFace } from "./LiveSwarmPeople";
import type { LiveSwarmActions } from "./useLiveSwarmActions";
import type { SwarmPeople } from "./useSwarmPeople";

export interface SwarmLetter {
  readonly text: string;
  /** Whom it goes to. Null leaves that to the swarm: whoever asked something, else the master. */
  readonly to: string | null;
}

const EMPTY_LETTER: SwarmLetter = { text: "", to: null };
const letters = new Map<LiveSwarmId, SwarmLetter>();

/** What the owner is writing to a swarm. It is still there after looking at something else. */
export function useSwarmLetter(swarmId: LiveSwarmId) {
  const [letter, setLetter] = useState(() => letters.get(swarmId) ?? EMPTY_LETTER);
  const write = (patch: Partial<SwarmLetter>) => {
    const next = { ...(letters.get(swarmId) ?? EMPTY_LETTER), ...patch };
    letters.set(swarmId, next);
    setLetter(next);
  };
  return [letter, write] as const;
}

/** What the whole swarm waits for, right above where the owner writes. */
function SwarmBar({
  mark,
  children,
  action,
}: {
  readonly mark: DotMatrixMark;
  readonly children: ReactNode;
  readonly action?: ReactNode;
}) {
  return (
    <div className="mx-auto mb-2 flex w-full max-w-(--chat-content-max-width) min-w-0 flex-wrap items-center gap-x-3 gap-y-2 glass-panel rounded-xl px-3.5 py-2.5 transition-[opacity,translate] duration-300 ease-drawer starting:translate-y-1.5 starting:opacity-0 motion-reduce:transition-none">
      <DotMatrix mark={mark} />
      <p className="min-w-48 flex-1 text-sm leading-5 text-pretty text-foreground">{children}</p>
      {action === undefined ? null : <div className="flex shrink-0 gap-2">{action}</div>}
    </div>
  );
}

/** Why nobody goes on, and what the owner can do about it besides writing. */
function HitchBar({
  hitch,
  lead,
  actions,
  onOpenLead,
}: {
  readonly hitch: SwarmHitch;
  /** The master's name. */
  readonly lead: string;
  readonly actions: LiveSwarmActions;
  readonly onOpenLead: () => void;
}) {
  const gt = useGT();
  switch (hitch.why) {
    case "nothing_left":
      return (
        <SwarmBar mark="problem">
          {gt`Nobody is working, and ${{ bot: lead }} has handed out nothing new. Tell it how to go on.`}
        </SwarmBar>
      );
    case "only_talk":
      return (
        <SwarmBar
          mark="paused"
          action={actions.canOperate ? <GoOn actions={actions} /> : undefined}
        >
          {gt`The team wrote a lot and got nothing done, so Stego paused it to save your usage. Tell ${{ bot: lead }} what to change, or let them go on.`}
        </SwarmBar>
      );
    case "lead_down":
      return (
        <SwarmBar
          mark={hitch.state === "failed" ? "failed" : "scheduled"}
          action={
            actions.canOperate ? (
              <>
                <Button size="sm-touch" variant="outline" onClick={onOpenLead}>
                  <T>Change the model</T>
                </Button>
                <Button
                  size="sm-touch"
                  disabled={actions.busy !== null}
                  onClick={() => void actions.retry(LIVE_SWARM_LEAD)}
                >
                  {actions.busy === `retry:${LIVE_SWARM_LEAD}` ? <Spinner size="xs" /> : null}
                  <T>Try again</T>
                </Button>
              </>
            ) : undefined
          }
        >
          {hitch.state === "failed"
            ? gt`${{ bot: lead }} stopped with an error, so nobody leads the team.`
            : gt`${{ bot: lead }} is out of usage, so nobody leads the team.`}
          {hitch.words === "" ? null : (
            <span className="mt-0.5 line-clamp-2 text-xs leading-4.5 wrap-anywhere text-muted-foreground">
              {hitch.words}
            </span>
          )}
        </SwarmBar>
      );
  }
}

function GoOn({ actions }: { readonly actions: LiveSwarmActions }) {
  return (
    <Button size="sm-touch" disabled={actions.busy !== null} onClick={() => void actions.resume()}>
      {actions.busy === "resume" ? <Spinner size="xs" /> : null}
      <T context="button that lets a paused swarm go on">Go on</T>
    </Button>
  );
}

function RecipientMenu({
  recipient,
  people,
  open,
  onOpenChange,
  onPick,
  returnFocusTo,
}: {
  readonly recipient: string;
  readonly people: SwarmPeople;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onPick: (handle: string) => void;
  readonly returnFocusTo: RefObject<HTMLTextAreaElement | null>;
}) {
  const gt = useGT();
  const name = people.nameOf(recipient);
  return (
    <Menu open={open} onOpenChange={onOpenChange}>
      <MenuTrigger
        render={
          <Button
            size="sm-pill"
            variant="secondary"
            aria-label={gt`Goes to ${{ name }}. Change`}
            className="-order-1"
          />
        }
      >
        {recipient === LIVE_SWARM_EVERYONE ? (
          <UsersRoundIcon aria-hidden />
        ) : (
          <PersonFace handle={recipient} people={people} className="-ms-1.5 size-5" />
        )}
        <span className="max-w-36 truncate">{name}</span>
        <ChevronDownIcon aria-hidden className="size-3.5 text-muted-foreground" />
      </MenuTrigger>
      <MenuPopup align="start" side="top" finalFocus={returnFocusTo}>
        {people.members.map((person) => (
          <MenuItem key={person.handle} onClick={() => onPick(person.handle)}>
            <PersonFace handle={person.handle} people={people} className="size-5" />
            <span className="max-w-64 min-w-0 truncate">{person.name}</span>
          </MenuItem>
        ))}
        <MenuItem onClick={() => onPick(LIVE_SWARM_EVERYONE)}>
          <UsersRoundIcon aria-hidden />
          {people.nameOf(LIVE_SWARM_EVERYONE)}
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}

/**
 * Where the owner speaks to the swarm: to the master unless they pick somebody else. While a
 * question is open the words are its answer, and what was begun for one person never turns into a
 * message for another.
 */
export function LiveSwarmComposer({
  swarmId,
  environmentId,
  phase,
  hitch,
  question,
  people,
  teamSize,
  taskCount,
  letter,
  onWrite,
  actions,
  inputRef,
  onOpenPerson,
  onSent,
}: {
  readonly swarmId: LiveSwarmId;
  readonly environmentId: EnvironmentId;
  readonly phase: LiveSwarmPhase;
  /** What a stuck swarm is stuck on. */
  readonly hitch: SwarmHitch | null;
  readonly question: LiveSwarmPost | null;
  /** Those who can still read something. */
  readonly people: SwarmPeople;
  readonly teamSize: number;
  readonly taskCount: number;
  readonly letter: SwarmLetter;
  readonly onWrite: (patch: Partial<SwarmLetter>) => void;
  readonly actions: LiveSwarmActions;
  readonly inputRef: RefObject<HTMLTextAreaElement | null>;
  readonly onOpenPerson: (handle: string) => void;
  readonly onSent: () => void;
}) {
  const gt = useGT();
  const settings = useEnvironmentSettings(environmentId);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const isSoftwareKeyboardOpen = useSoftwareKeyboardOpen();
  const canPost = useAtomValue(serverEnvironment.postToLiveSwarm.permissionAtom(environmentId));
  const post = useAtomCommand(serverEnvironment.postToLiveSwarm, {
    label: "live swarm post",
    reportFailure: false,
  });
  const [picking, setPicking] = useState(false);
  const [sending, setSending] = useState(false);
  /** Kept until the words change, so that sending the same again after a lost answer posts it once. */
  const requestIdRef = useRef<string | null>(null);

  const lead = people.nameOf(LIVE_SWARM_LEAD);
  const asker = question?.from ?? null;
  const picked = letter.to !== null && people.known(letter.to) !== null ? letter.to : null;
  const recipient = picked ?? asker ?? LIVE_SWARM_LEAD;
  const answering = question !== null && recipient === asker;
  const name = people.nameOf(recipient);
  const body = letter.text.trim();
  const over = body.length - LIVE_SWARM_POST_MAX_LENGTH;
  const ready = body !== "" && over <= 0 && canPost && !sending;
  /** Whom the next words go to: whoever was picked, but an answer and the master are no pick. */
  const next = answering || recipient === LIVE_SWARM_LEAD ? null : recipient;

  const pick = (to: string) => {
    onWrite({ to });
    inputRef.current?.focus();
  };
  const send = async () => {
    if (!ready) return;
    const clientRequestId = requestIdRef.current ?? newSwarmIdempotencyKey();
    requestIdRef.current = clientRequestId;
    setSending(true);
    const result = await post({
      environmentId,
      input: { swarmId, to: [recipient], body, clientRequestId },
    }).finally(() => setSending(false));
    if (result._tag === "Success") {
      requestIdRef.current = null;
      onWrite({ text: "", to: next });
      onSent();
      return;
    }
    reportBotActionFailure(result, gt`Could not post this`);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "@" && letter.text === "" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      setPicking(true);
      return;
    }
    const intent = composerSubmissionIntentForKey({
      event: event.nativeEvent,
      keybindings,
      context: {},
      isSoftwareKeyboardOpen,
      isDraftThread: false,
      sendShortcut: settings.sendShortcut,
      prompt: letter.text,
    });
    if (intent !== "foreground") return;
    event.preventDefault();
    void send();
  };

  const placeholder = answering
    ? gt`Your answer to ${{ bot: name }}`
    : !isUnderWay(phase) && phase !== "approval"
      ? gt`Write to ${{ bot: name }} and the swarm goes on`
      : recipient === LIVE_SWARM_LEAD
        ? gt`Ask for a change, or how it is going`
        : recipient === LIVE_SWARM_EVERYONE
          ? gt`Tell everyone something`
          : gt`Write to ${{ name }}`;

  return (
    <div className="shrink-0 px-4 pt-2 pb-4 sm:px-6">
      {phase === "approval" ? (
        <SwarmBar
          mark="approve"
          action={
            actions.canOperate ? (
              <>
                <Button size="sm-touch" variant="outline" onClick={() => pick(LIVE_SWARM_LEAD)}>
                  <T>Ask for changes</T>
                </Button>
                <Button
                  size="sm-touch"
                  disabled={actions.busy !== null}
                  onClick={() => void actions.approve()}
                >
                  {actions.busy === "approve" ? <Spinner size="xs" /> : null}
                  <T>Start the team</T>
                </Button>
              </>
            ) : undefined
          }
        >
          {gt`The plan is ready: ${{ members: teamSize }} members, ${{ tasks: taskCount }} tasks. Nobody starts before you say so.`}
        </SwarmBar>
      ) : phase === "stopped" ? (
        <SwarmBar
          mark="paused"
          action={actions.canOperate ? <GoOn actions={actions} /> : undefined}
        >
          <T>Paused. Everyone keeps their place and rests until you let them go on.</T>
        </SwarmBar>
      ) : hitch === null ? null : (
        <HitchBar
          hitch={hitch}
          lead={lead}
          actions={actions}
          onOpenLead={() => onOpenPerson(LIVE_SWARM_LEAD)}
        />
      )}
      <ComposerSurface.Shell>
        <ComposerSurface.Host>
          <form
            aria-label={gt`Write to the swarm`}
            className={composerMainSurfaceClassName()}
            onSubmit={(event) => {
              event.preventDefault();
              void send();
            }}
          >
            <div data-chat-composer-main-surface="true">
              <div
                className="rounded-2xl"
                data-inline-prompt={(!answering && !letter.text.includes("\n")) || undefined}
              >
                <ComposerSurface.Body className="px-1.5 pt-1.5 pb-0 text-base sm:text-sm">
                  {answering ? (
                    <div className="mb-1 flex items-center gap-2.5 rounded-xl bg-foreground/5 py-1.5 pr-1.5 pl-2.5 transition-[opacity,translate] duration-300 ease-drawer starting:translate-y-1.5 starting:opacity-0 motion-reduce:transition-none">
                      <PersonFace handle={recipient} people={people} className="size-6" />
                      <span className="min-w-0 flex-1 text-xs leading-4">
                        <span className="block font-medium text-foreground">
                          {gt`Answering ${{ bot: name }}`}
                        </span>
                        <span className="block truncate text-muted-foreground">
                          {compactBotPreviewText(question.body)}
                        </span>
                      </span>
                      {recipient === LIVE_SWARM_LEAD ? null : (
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          aria-label={gt`Write to ${{ name: lead }} instead`}
                          onClick={() => pick(LIVE_SWARM_LEAD)}
                        >
                          <XIcon aria-hidden />
                        </Button>
                      )}
                    </div>
                  ) : null}
                  <Textarea
                    ref={inputRef}
                    unstyled
                    rows={1}
                    dir="auto"
                    value={letter.text}
                    readOnly={sending}
                    disabled={!canPost}
                    onChange={(event) => {
                      requestIdRef.current = null;
                      const text = event.target.value;
                      onWrite({ text, to: text === "" ? next : recipient });
                    }}
                    onKeyDown={onKeyDown}
                    placeholder={placeholder}
                    aria-label={answering ? placeholder : gt`Write to ${{ name }}`}
                    aria-invalid={over > 0}
                    className="flex w-full"
                  />
                </ComposerSurface.Body>
                <ComposerSurface.Footer className="gap-2">
                  <RecipientMenu
                    recipient={recipient}
                    people={people}
                    open={picking}
                    onOpenChange={setPicking}
                    onPick={(to) => onWrite({ to })}
                    returnFocusTo={inputRef}
                  />
                  <span data-composer-spacer="" className="min-w-0 flex-1" />
                  {over > 0 ? (
                    <span role="status" className="text-xs text-warning-foreground tabular-nums">
                      {gt`${{ count: over }} characters too long`}
                    </span>
                  ) : null}
                  <ComposerActionButton
                    type="submit"
                    action={sending ? "busy" : "send"}
                    disabled={!ready}
                    aria-label={gt`Send to ${{ name }}`}
                  />
                </ComposerSurface.Footer>
              </div>
            </div>
          </form>
        </ComposerSurface.Host>
      </ComposerSurface.Shell>
    </div>
  );
}
