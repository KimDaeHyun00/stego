import { useGT } from "gt-react";
import { CalendarIcon, ClockIcon } from "lucide-react";
import { useRef, useState, type ComponentProps } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import { formatTimeOfDay, weekStartsOn } from "../timestampFormat";
import { Button } from "./ui/button";
import { Calendar } from "./ui/calendar";
import { InputGroup, InputGroupAddon, InputGroupInput } from "./ui/input-group";
import { Popover, PopoverPopup, PopoverTrigger } from "./ui/popover";
import { Select, SelectItem, SelectPopup, SelectTrigger } from "./ui/select";

const pad = (value: number) => String(value).padStart(2, "0");
const HALF_HOURS = Array.from(
  { length: 48 },
  (_, index) => `${pad(Math.floor(index / 2))}:${index % 2 === 0 ? "00" : "30"}`,
);

type FieldSize = "sm" | "default";

/** A time of day as "HH:MM": typed into its parts, or picked from the half hours. */
export function TimeField({
  value,
  size = "default",
  disabled = false,
  className,
  onChange,
  ...props
}: Omit<
  ComponentProps<typeof InputGroupInput>,
  "type" | "value" | "onChange" | "className" | "disabled" | "nativeInput" | "unstyled" | "size"
> & {
  readonly value: string;
  readonly size?: FieldSize;
  readonly disabled?: boolean;
  readonly className?: string;
  readonly onChange: (value: string) => void;
}) {
  const gt = useGT();
  const listRef = useRef<HTMLDivElement>(null);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  // A time between two half hours is in the list too, so the list opens where the field stands.
  const choices =
    value === "" || HALF_HOURS.includes(value) ? HALF_HOURS : [...HALF_HOURS, value].toSorted();
  return (
    <InputGroup className={className}>
      <InputGroupInput
        type="time"
        nativeInput
        size={size}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.currentTarget.value)}
        {...props}
      />
      <InputGroupAddon align="inline-end">
        <Select
          value={value}
          disabled={disabled}
          onOpenChange={(open) => {
            if (!open) return;
            // The list opens on the time that is set, with the hours around it in sight.
            requestAnimationFrame(() =>
              requestAnimationFrame(() =>
                listRef.current
                  ?.querySelector("[data-selected]")
                  ?.scrollIntoView({ block: "center" }),
              ),
            );
          }}
          onValueChange={(time) => {
            if (time) onChange(time);
          }}
        >
          <SelectTrigger
            variant="ghost"
            size="xs"
            aria-label={gt`Choose a time`}
            icon={<ClockIcon aria-hidden />}
          />
          <SelectPopup
            ref={listRef}
            align="end"
            alignItemWithTrigger={false}
            matchTriggerWidth={false}
            className="max-h-64"
          >
            {choices.map((time) => (
              <SelectItem key={time} value={time}>
                {formatTimeOfDay(time, timestampFormat)}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </InputGroupAddon>
    </InputGroup>
  );
}

/** A day, picked from a calendar. */
export function DateField({
  value,
  min,
  label,
  onChange,
  ...props
}: Omit<ComponentProps<typeof Button>, "value" | "onChange" | "variant" | "className" | "size"> & {
  readonly size?: FieldSize;
  readonly value: Date | null;
  /** Days before this one cannot be picked. */
  readonly min?: Date;
  /** What the calendar is for. */
  readonly label: string;
  readonly onChange: (value: Date) => void;
}) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={<Button variant="field" className="w-full justify-between" {...props} />}
      >
        {value === null
          ? gt`Choose a date`
          : value.toLocaleDateString(locale, { month: "short", day: "numeric", year: "numeric" })}
        <CalendarIcon aria-hidden />
      </PopoverTrigger>
      <PopoverPopup align="start" aria-label={label}>
        <Calendar
          mode="single"
          required
          selected={value ?? undefined}
          {...(value === null ? {} : { defaultMonth: value })}
          {...(weekStartsOn === undefined ? {} : { weekStartsOn })}
          {...(min === undefined ? {} : { disabled: { before: min } })}
          onSelect={(day: Date) => {
            onChange(day);
            setOpen(false);
          }}
        />
      </PopoverPopup>
    </Popover>
  );
}

/** A day and a time, kept as the `datetime-local` value forms already store. */
export function DateTimeField({
  value,
  min,
  label,
  size = "default",
  disabled = false,
  onChange,
}: {
  readonly value: string;
  readonly min?: Date;
  readonly label: string;
  readonly size?: FieldSize;
  readonly disabled?: boolean;
  readonly onChange: (value: string) => void;
}) {
  const [date = "", time = ""] = value.split("T");
  const day = new Date(`${date}T00:00`);
  return (
    <div role="group" aria-label={label} className="grid grid-cols-2 gap-2">
      <DateField
        value={Number.isNaN(day.getTime()) ? null : day}
        label={label}
        size={size}
        disabled={disabled}
        {...(min === undefined ? {} : { min })}
        onChange={(next) =>
          onChange(
            `${next.getFullYear()}-${pad(next.getMonth() + 1)}-${pad(next.getDate())}T${time === "" ? "09:00" : time}`,
          )
        }
      />
      <TimeField
        aria-label={label}
        value={time}
        size={size}
        disabled={disabled || date === ""}
        onChange={(next) => onChange(`${date}T${next}`)}
      />
    </div>
  );
}
