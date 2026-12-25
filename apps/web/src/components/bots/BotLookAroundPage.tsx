import { isAtomCommandInterrupted } from "@stego-dev/client-runtime/state/runtime";
import type { Bot, BotLookAroundEvery, EnvironmentId } from "@stego-dev/contracts";
import { T, useGT, useMessages } from "gt-react";
import { CalendarDaysIcon, ScanSearchIcon } from "lucide-react";
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useSavedDraft } from "~/hooks/useSavedDraft";
import { cn } from "~/lib/utils";
import { botStandaloneScanShells, isBotShellActive } from "~/state/bots";
import { useQuietThreadShells } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatRelativeTimeLabel, formatUpcomingTimestamp } from "../../timestampFormat";
import { DotMatrix } from "../DotMatrix";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel } from "../ui/collapsible";
import { Label } from "../ui/label";
import { Radio, RadioGroup } from "../ui/radio-group";
import { ScrollArea } from "../ui/scroll-area";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { BotAvatar } from "./BotAvatar";
import { BotLookAroundScanCard } from "./BotLookAroundScanCard";
import { BotSettingsSection, BotSettingsToggleRow } from "./BotSettingsRows";
import { useServerClockNote } from "./useServerTimeZone";

const EVERY_ORDER: ReadonlyArray<BotLookAroundEvery> = [
  "every-4h",
  "every-2h",
  "twice-daily",
  "mornings",
];

export function useEveryLabels(): Record<BotLookAroundEvery, string> {
  const gt = useGT();
  return {
    "every-4h": gt`Every 4 hours, 8 AM to 8 PM`,
    "every-2h": gt`Every 2 hours, 8 AM to 8 PM`,
    "twice-daily": gt`Twice a day, 8 AM and 1 PM`,
    mornings: gt`Each morning at 8 AM`,
  };
}

/**
 * The bot's look-around page: whether it scans, when, and what for. Scans are read-only by
 * construction, plan mode enforces it, so the page can say so plainly.
 */
export function BotLookAroundPage({
  environmentId,
  bot,
  editable,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: Bot;
  readonly editable: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const fieldId = useId();
  const everyLabels = useEveryLabels();
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const updateBot = useAtomCommand(serverEnvironment.updateBot, {
    label: "bot look-around update",
    reportFailure: false,
  });
  const runNow = useAtomCommand(serverEnvironment.runBotLookAroundNow, {
    label: "bot look-around run now",
    reportFailure: false,
  });
  const botsLiveQuery = useEnvironmentQuery(
    serverEnvironment.botsLive({ environmentId, input: {} }),
  );
  const scanShells = botStandaloneScanShells(
    useQuietThreadShells(),
    botsLiveQuery.data?.tasks ?? [],
    environmentId,
    { botId: bot.id },
  );
  const { lookAround } = bot;
  const latestScan = scanShells[0] ?? null;
  const hasActiveScan = latestScan !== null && isBotShellActive(latestScan);
  const [focusDraft, setFocusDraft] = useSavedDraft(lookAround.focus);
  // What went out last. The bot itself says so only once the server has answered.
  const sentFocusRef = useRef<string | null>(null);
  const clockNote = useServerClockNote(environmentId);
  const [scanStarting, setScanStarting] = useState(false);
  const scanning = hasActiveScan || scanStarting;

  // Every change carries the words in the field: a switch pressed right after typing must not
  // send the ones from before.
  const save = async (patch: Partial<Bot["lookAround"]> = {}) => {
    const focus = focusDraft.trim();
    sentFocusRef.current = focus;
    const result = await updateBot({
      environmentId,
      input: {
        id: bot.id,
        lookAround: {
          enabled: lookAround.enabled,
          every: lookAround.every,
          weekdaysOnly: lookAround.weekdaysOnly,
          focus,
          ...patch,
        },
      },
    });
    if (result._tag === "Success") return;
    if (sentFocusRef.current === focus) sentFocusRef.current = null;
    if (!isAtomCommandInterrupted(result)) {
      toastManager.add({ type: "error", title: gt`Could not change look-around settings.` });
    }
  };

  const commitFocus = () => {
    if (editable && focusDraft.trim() !== (sentFocusRef.current ?? lookAround.focus)) void save();
  };
  const leave = useEffectEvent(commitFocus);
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- a page that closes takes its field away without a blur, so what was typed is saved on the way out
  useEffect(() => () => leave(), []);

  const lookNow = async () => {
    if (scanning) return;
    setScanStarting(true);
    const result = await runNow({ environmentId, input: { botId: bot.id } }).finally(() => {
      setScanStarting(false);
    });
    if (result._tag === "Success") {
      if (!result.value.started) {
        toastManager.add({ type: "info", title: gt`A scan is already running.` });
      }
    } else if (!isAtomCommandInterrupted(result)) {
      toastManager.add({ type: "error", title: gt`Could not start the scan.` });
    }
  };

  const headline = scanning
    ? gt`${{ bot: bot.name }} is looking around`
    : lookAround.enabled
      ? gt`${{ bot: bot.name }} keeps an eye out`
      : gt`${{ bot: bot.name }} looks when you ask`;
  const times = [
    lookAround.lastRunAt === null
      ? gt`Has not looked yet`
      : gt`Last looked ${formatRelativeTimeLabel(lookAround.lastRunAt, nowMs, messages)}`,
    ...(lookAround.nextRunAt === null
      ? []
      : [
          gt`Next look ${formatUpcomingTimestamp(lookAround.nextRunAt, timestampFormat, nowMs, undefined, messages)}`,
        ]),
  ].join(" · ");
  const subline = scanning ? gt`What it finds shows up on your home` : times;
  return (
    <ScrollArea focusRing={false} radius="none" className="min-h-0 flex-1">
      <div className="flex shrink-0 flex-col items-center gap-3 px-6 pt-5 pb-1 text-center">
        <BotAvatar
          hue={bot.avatarHue}
          face={scanning ? "working" : undefined}
          still={!lookAround.enabled && !scanning}
          large
          className="size-16"
        />
        <div key={headline} className="flex flex-col gap-0.5 motion-safe:animate-label-in">
          <h3 className="text-sm leading-5 font-medium text-balance text-foreground">{headline}</h3>
          <p className="text-xs leading-5 text-muted-foreground">{subline}</p>
        </div>
        <Button
          size="sm"
          variant="outline"
          disabled={!editable || scanning}
          aria-busy={scanStarting}
          onClick={() => void lookNow()}
        >
          {scanning ? <DotMatrix mark="scanning" /> : null}
          {scanning ? <T>Scan in progress</T> : <T>Look now</T>}
        </Button>
      </div>
      <div className="flex min-w-0 flex-col gap-5 px-4 py-5">
        {latestScan === null ? null : (
          <BotLookAroundScanCard
            environmentId={environmentId}
            botName={bot.name}
            shell={latestScan}
          />
        )}
        <BotSettingsSection
          note={
            <T>
              The bot reads what it can and lists next steps on your home. It only reads: anything
              it would change becomes a suggestion for you to start.
            </T>
          }
        >
          <BotSettingsToggleRow
            icon={<ScanSearchIcon />}
            label={<T>Look around on its own</T>}
            checked={lookAround.enabled}
            disabled={!editable}
            onCheckedChange={(enabled) => void save({ enabled })}
          />
        </BotSettingsSection>
        <Collapsible open={lookAround.enabled}>
          <CollapsiblePanel>
            <div className="flex flex-col gap-5">
              <BotSettingsSection
                title={<span id={`${fieldId}-every`}>{gt`How often`}</span>}
                note={clockNote ?? undefined}
              >
                <RadioGroup
                  aria-labelledby={`${fieldId}-every`}
                  value={lookAround.every}
                  disabled={!editable}
                  onValueChange={(every: BotLookAroundEvery) => {
                    if (every !== lookAround.every) void save({ every });
                  }}
                >
                  <div className="flex flex-col">
                    {EVERY_ORDER.map((every) => (
                      <label
                        key={every}
                        className={cn(
                          "flex min-h-11 cursor-pointer items-center gap-3 px-3 text-sm transition-colors hover:bg-foreground/4 motion-reduce:transition-none",
                          every === lookAround.every ? "text-foreground" : "text-secondary-label",
                        )}
                      >
                        <Radio value={every} />
                        {everyLabels[every]}
                      </label>
                    ))}
                  </div>
                </RadioGroup>
                <BotSettingsToggleRow
                  icon={<CalendarDaysIcon />}
                  label={<T>Weekdays only</T>}
                  checked={lookAround.weekdaysOnly}
                  disabled={!editable}
                  onCheckedChange={(weekdaysOnly) => void save({ weekdaysOnly })}
                />
              </BotSettingsSection>
              <div className="flex min-w-0 flex-col gap-2 pb-px">
                <Label htmlFor={`${fieldId}-focus`}>
                  <T>What to look for</T>
                </Label>
                <Textarea
                  id={`${fieldId}-focus`}
                  dir="auto"
                  rows={2}
                  value={focusDraft}
                  disabled={!editable}
                  placeholder={gt`Anything waiting on you: failing checks, unfinished work, follow-ups you promised`}
                  onChange={(event) => setFocusDraft(event.currentTarget.value)}
                  onBlur={commitFocus}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" || event.shiftKey) return;
                    if (event.nativeEvent.isComposing) return;
                    event.preventDefault();
                    event.currentTarget.blur();
                  }}
                />
              </div>
            </div>
          </CollapsiblePanel>
        </Collapsible>
      </div>
    </ScrollArea>
  );
}
