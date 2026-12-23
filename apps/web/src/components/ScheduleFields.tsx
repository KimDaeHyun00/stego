import { msg, T, useGT, useLocale, useMessages } from "gt-react";

import { useFormattingLocale } from "~/i18n/I18nProvider";
import { weekdayShortLabel } from "./settings/scheduledTasksSettings.logic";
import {
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
} from "./ui/number-field";
import { Toggle } from "./ui/toggle";

const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;
const WEEKDAY_SHORT = [
  msg({ context: "two-letter Sunday" })`Su`,
  msg({ context: "two-letter Monday" })`Mo`,
  msg({ context: "two-letter Tuesday" })`Tu`,
  msg({ context: "two-letter Wednesday" })`We`,
  msg({ context: "two-letter Thursday" })`Th`,
  msg({ context: "two-letter Friday" })`Fr`,
  msg({ context: "two-letter Saturday" })`Sa`,
] as const;
const INTERVAL_CHOICES = [15, 30, 60, 180, 720] as const;

/** The answers people reach for first, in front of the field that takes any answer. */
export function QuickPicks<Value>({
  label,
  choices,
  isPicked,
  disabled = false,
  onPick,
}: {
  readonly label: string;
  readonly choices: ReadonlyArray<{
    readonly key: string;
    readonly label: string;
    readonly value: Value;
  }>;
  readonly isPicked: (value: Value) => boolean;
  readonly disabled?: boolean;
  readonly onPick: (value: Value) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
      {choices.map((choice) => (
        <Toggle
          key={choice.key}
          variant="outline"
          size="chip"
          pressed={isPicked(choice.value)}
          disabled={disabled}
          onPressedChange={() => onPick(choice.value)}
        >
          {choice.label}
        </Toggle>
      ))}
    </div>
  );
}

/** The days of the week something runs on, 0 for Sunday. */
export function WeekdaysField({
  value,
  disabled = false,
  onChange,
}: {
  readonly value: ReadonlySet<number>;
  readonly disabled?: boolean;
  readonly onChange: (value: ReadonlySet<number>) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const locale = useLocale();
  return (
    <div role="group" aria-label={gt`Days to run`} className="grid grid-cols-7 gap-1">
      {WEEKDAY_ORDER.map((day) => (
        <Toggle
          key={day}
          variant="outline"
          size="chip"
          pressed={value.has(day)}
          aria-label={weekdayShortLabel(day, locale)}
          disabled={disabled}
          onPressedChange={(on) => {
            const next = new Set(value);
            if (on) next.add(day);
            else next.delete(day);
            onChange(next);
          }}
        >
          {messages(WEEKDAY_SHORT[day])}
        </Toggle>
      ))}
    </div>
  );
}

/** "Every 60 minutes", as the text a form keeps: picked, stepped or typed. */
export function IntervalField({
  value,
  disabled = false,
  onChange,
}: {
  readonly value: string;
  readonly disabled?: boolean;
  readonly onChange: (minutes: string) => void;
}) {
  const gt = useGT();
  const locale = useFormattingLocale();
  return (
    <>
      <QuickPicks
        label={gt`Interval in minutes`}
        choices={INTERVAL_CHOICES.map((minutes) => ({
          key: String(minutes),
          value: minutes,
          label:
            minutes < 60
              ? gt({ context: "short interval" })`${{ minutes }} min`
              : gt({ context: "short interval" })`${{ hours: minutes / 60 }} h`,
        }))}
        isPicked={(minutes) => Number(value) === minutes}
        disabled={disabled}
        onPick={(minutes) => onChange(String(minutes))}
      />
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <T context="connects the frequency and the interval, as in Interval every 60 minutes">
          every
        </T>
        <div className="w-32">
          <NumberField
            size="sm"
            key={locale ?? "system"}
            min={1}
            {...(locale === undefined ? {} : { locale })}
            value={value === "" ? null : Number(value)}
            disabled={disabled}
            onValueChange={(minutes) => onChange(minutes === null ? "" : String(minutes))}
          >
            <NumberFieldGroup>
              <NumberFieldDecrement aria-label={gt`Decrease duration`} />
              <NumberFieldInput aria-label={gt`Interval in minutes`} />
              <NumberFieldIncrement aria-label={gt`Increase duration`} />
            </NumberFieldGroup>
          </NumberField>
        </div>
        <T>minutes</T>
      </div>
    </>
  );
}
