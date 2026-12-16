import type { Bot, BotLookAroundEvery, EnvironmentId } from "@stego-dev/contracts";
import { isAtomCommandInterrupted } from "@stego-dev/client-runtime/state/runtime";
import { T, useGT } from "gt-react";
import {
  CalendarClockIcon,
  ChevronRightIcon,
  ClockIcon,
  ScanSearchIcon,
  TextCursorInputIcon,
} from "lucide-react";
import { useState } from "react";

import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { cn } from "~/lib/utils";
import { toastManager } from "~/components/ui/toast";
import { SettingsGroup } from "../settings/SettingsGroup";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "../ui/menu";
import { Switch } from "../ui/switch";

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

/** The cadence as one short clause, for the settings row's trailing value. */
export function lookAroundCadenceLabel(
  lookAround: Bot["lookAround"],
  labels: Record<BotLookAroundEvery, string>,
): string | undefined {
  return lookAround.enabled ? labels[lookAround.every] : undefined;
}

/**
 * The bot's look-around page: whether it scans, when, and what for. Scans are read-only by
 * construction — plan mode is the enforcement — so the page can say so plainly.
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
  const everyLabels = useEveryLabels();
  const updateBot = useAtomCommand(serverEnvironment.updateBot, {
    label: "bot look-around update",
    reportFailure: false,
  });
  const runNow = useAtomCommand(serverEnvironment.runBotLookAroundNow, {
    label: "bot look-around run now",
    reportFailure: false,
  });
  const [focusDraft, setFocusDraft] = useState(bot.lookAround.focus);
  const [scanStarting, setScanStarting] = useState(false);

  const save = async (patch: Partial<Bot["lookAround"]>) => {
    const result = await updateBot({
      environmentId,
      input: {
        id: bot.id,
        lookAround: {
          enabled: bot.lookAround.enabled,
          every: bot.lookAround.every,
          weekdaysOnly: bot.lookAround.weekdaysOnly,
          focus: bot.lookAround.focus,
          ...patch,
        },
      },
    });
    if (result._tag !== "Success" && !isAtomCommandInterrupted(result)) {
      toastManager.add({ type: "error", title: gt`Could not change look-around settings.` });
    }
  };

  const commitFocus = async () => {
    const trimmed = focusDraft.trim();
    if (trimmed === bot.lookAround.focus) return;
    await save({ focus: trimmed });
  };

  const lookNow = async () => {
    if (scanStarting) return;
    setScanStarting(true);
    try {
      const result = await runNow({ environmentId, input: { botId: bot.id } });
      if (result._tag === "Success") {
        toastManager.add({
          type: "success",
          title: result.value.started
            ? gt`The bot is looking around. Suggestions appear on your home.`
            : gt`A scan is already running.`,
        });
      } else if (!isAtomCommandInterrupted(result)) {
        toastManager.add({ type: "error", title: gt`Could not start the scan.` });
      }
    } finally {
      setScanStarting(false);
    }
  };

  const enabled = bot.lookAround.enabled;
  return (
    <div className="scrollbar-gutter-both flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-md flex-col gap-5 px-4 py-5">
        <header className="flex items-start gap-3">
          <span
            className={cn(
              "flex size-9 shrink-0 items-center justify-center rounded-xl border shadow-xs/5 transition-colors motion-reduce:transition-none",
              enabled
                ? "border-primary/25 bg-primary/8 text-primary"
                : "border-border/60 bg-card/50 text-muted-foreground",
            )}
          >
            <ScanSearchIcon aria-hidden className="size-4.5" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-start justify-between gap-3">
              <h3 className="min-w-0 flex-1 pt-0.5 text-base leading-6 font-semibold break-words text-foreground">
                <T>Look around</T>
              </h3>
              <Switch
                aria-label={gt`Look around`}
                checked={enabled}
                disabled={!editable}
                onCheckedChange={(checked) => void save({ enabled: checked })}
                className="mt-1"
              />
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
              <T>
                The bot reads what it can a few times a day and lists next steps on your home. Scans
                only read: anything it would change becomes a suggestion, never a mutation.
              </T>
            </p>
          </div>
        </header>

        {enabled ? (
          <SettingsGroup className="overflow-hidden">
            <Menu>
              <MenuTrigger
                render={
                  <button
                    type="button"
                    disabled={!editable}
                    aria-label={gt`How often`}
                    className="flex w-full cursor-pointer items-center gap-3 px-3 py-2.5 text-left text-sm transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default disabled:opacity-64 disabled:hover:bg-transparent disabled:hover:text-inherit"
                  />
                }
              >
                <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
                  <CalendarClockIcon aria-hidden className="size-4" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm leading-5 break-words text-foreground">
                    <T>How often</T>
                  </span>
                  <span className="mt-0.5 block text-xs leading-4 break-words text-muted-foreground">
                    {everyLabels[bot.lookAround.every]}
                  </span>
                </span>
                <ChevronRightIcon
                  aria-hidden
                  className="size-3.5 shrink-0 text-muted-foreground/70"
                />
              </MenuTrigger>
              <MenuPopup className="w-72" align="end">
                <MenuRadioGroup
                  aria-label={gt`How often`}
                  value={bot.lookAround.every}
                  onValueChange={(every: BotLookAroundEvery) => {
                    if (every !== bot.lookAround.every) void save({ every });
                  }}
                >
                  {EVERY_ORDER.map((every) => (
                    <MenuRadioItem key={every} value={every} closeOnClick>
                      <span className="block text-wrap leading-5">{everyLabels[every]}</span>
                    </MenuRadioItem>
                  ))}
                </MenuRadioGroup>
              </MenuPopup>
            </Menu>

            <div className="flex items-center gap-3 px-3 py-2.5">
              <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
                <ClockIcon aria-hidden className="size-4" />
              </span>
              <span className="min-w-0 flex-1 text-sm leading-5 break-words text-foreground">
                <T>Weekdays only</T>
              </span>
              <Switch
                aria-label={gt`Weekdays only`}
                checked={bot.lookAround.weekdaysOnly}
                disabled={!editable}
                onCheckedChange={(checked) => void save({ weekdaysOnly: checked })}
              />
            </div>

            <div className="flex items-start gap-3 px-3 py-3">
              <span className="mt-1 flex size-4 shrink-0 items-center justify-center text-muted-foreground">
                <TextCursorInputIcon aria-hidden className="size-4" />
              </span>
              <div className="min-w-0 flex-1">
                <label
                  htmlFor="bot-look-around-focus"
                  className="block text-sm leading-5 break-words text-foreground"
                >
                  <T>What to look for</T>
                </label>
                <Input
                  id="bot-look-around-focus"
                  value={focusDraft}
                  disabled={!editable}
                  placeholder={gt`Anything waiting on you: failing checks, unfinished work, follow-ups you promised`}
                  onChange={(event) => setFocusDraft(event.currentTarget.value)}
                  onBlur={() => void commitFocus()}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                    if (event.key === "Enter") {
                      event.preventDefault();
                      event.currentTarget.blur();
                    }
                  }}
                  className="mt-2"
                />
              </div>
            </div>
          </SettingsGroup>
        ) : null}

        <section className="rounded-xl border border-border/60 bg-card/40 shadow-xs/5">
          <div className="space-y-1.5 px-3 py-3">
            {bot.lookAround.lastRunAt !== null ? (
              <p className="text-xs leading-5 break-words text-muted-foreground">
                {gt`Last looked ${new Date(bot.lookAround.lastRunAt).toLocaleString()}`}
              </p>
            ) : (
              <p className="text-xs leading-5 break-words text-muted-foreground">
                <T>Has not looked yet</T>
              </p>
            )}
            {bot.lookAround.nextRunAt !== null ? (
              <p className="text-xs leading-5 break-words text-muted-foreground">
                {gt`Next look ${new Date(bot.lookAround.nextRunAt).toLocaleString()}`}
              </p>
            ) : null}
          </div>
          <div className="border-t border-border/60 px-3 py-3">
            <Button
              variant="default"
              size="sm-multiline"
              disabled={!editable || scanStarting}
              aria-busy={scanStarting}
              onClick={() => void lookNow()}
              className="w-full"
            >
              <ScanSearchIcon aria-hidden className="size-3.5" />
              <T>Look now</T>
            </Button>
          </div>
        </section>
      </div>
    </div>
  );
}
