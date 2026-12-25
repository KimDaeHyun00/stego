import type { RuntimeMode } from "@stego-dev/contracts";
import { T, useGT } from "gt-react";
import { ChevronRightIcon, ChevronsUpDownIcon } from "lucide-react";
import { useId, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import type { RuntimeModeOption } from "../chat/ComposerFooterControls";
import { resolveRuntimeModeOption } from "../chat/runtimeModeConfig";
import { SettingsGroup } from "../settings/SettingsGroup";
import { Button } from "../ui/button";
import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "../ui/menu";
import { Switch } from "../ui/switch";

const rowClassName = "flex min-h-12 w-full min-w-0 items-center gap-3 px-3 py-2 text-start";
const pressableRowClassName =
  "group/row cursor-pointer outline-hidden transition-colors hover:bg-foreground/4 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default disabled:opacity-64 disabled:hover:bg-transparent motion-reduce:transition-none";

/** A titled group of rows, with what applies to all of them said once below. */
export function BotSettingsSection({
  title,
  note,
  children,
}: {
  readonly title?: ReactNode;
  readonly note?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <section className="flex min-w-0 flex-col gap-1.5">
      {title === undefined ? null : (
        <h3 className="px-1 text-xs font-medium text-muted-foreground">{title}</h3>
      )}
      <SettingsGroup className="overflow-clip">{children}</SettingsGroup>
      {note === undefined ? null : (
        <p className="px-1 text-xs leading-5 text-muted-foreground">{note}</p>
      )}
    </section>
  );
}

export function SettingsRowIcon({ children }: { readonly children: ReactNode }) {
  return (
    <span
      aria-hidden
      className="flex size-4 shrink-0 items-center justify-center text-icon-muted [&>svg]:size-4"
    >
      {children}
    </span>
  );
}

function RowText({
  id,
  label,
  hint,
}: {
  readonly id?: string;
  readonly label: ReactNode;
  readonly hint?: ReactNode;
}) {
  return (
    <span className="flex min-w-0 flex-1 flex-col">
      <span id={id} className="text-sm leading-5 wrap-anywhere text-foreground">
        {label}
      </span>
      {hint === undefined ? null : (
        <span className="text-xs leading-4.5 wrap-anywhere text-muted-foreground">{hint}</span>
      )}
    </span>
  );
}

/** A row that opens a page of its own, or does its one thing right away. */
export function BotSettingsLinkRow({
  icon,
  label,
  hint,
  value,
  navigates = true,
  disabled = false,
  onClick,
}: {
  readonly icon: ReactNode;
  readonly label: ReactNode;
  readonly hint?: ReactNode;
  readonly value?: ReactNode;
  /** The chevron promises another page; an immediate action must not. */
  readonly navigates?: boolean;
  readonly disabled?: boolean;
  readonly onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cn(rowClassName, pressableRowClassName)}
    >
      <SettingsRowIcon>{icon}</SettingsRowIcon>
      <RowText label={label} hint={hint} />
      {value === undefined ? null : (
        <span className="max-w-[45%] shrink-0 truncate text-xs text-muted-foreground tabular-nums">
          {value}
        </span>
      )}
      {navigates ? (
        <ChevronRightIcon
          aria-hidden
          className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-hover/row:translate-x-0.5 motion-reduce:transition-none"
        />
      ) : null}
    </button>
  );
}

export function BotSettingsToggleRow({
  icon,
  label,
  hint,
  checked,
  disabled = false,
  onCheckedChange,
}: {
  readonly icon: ReactNode;
  readonly label: ReactNode;
  readonly hint?: ReactNode;
  readonly checked: boolean;
  readonly disabled?: boolean;
  readonly onCheckedChange: (checked: boolean) => void;
}) {
  const labelId = useId();
  return (
    <div className={rowClassName}>
      <SettingsRowIcon>{icon}</SettingsRowIcon>
      <RowText id={labelId} label={label} hint={hint} />
      <Switch
        aria-labelledby={labelId}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onCheckedChange}
      />
    </div>
  );
}

/** A row whose control is wide enough to need a line of its own when the panel is narrow. */
export function BotSettingsControlRow({
  icon,
  label,
  hint,
  children,
}: {
  readonly icon: ReactNode;
  readonly label: ReactNode;
  readonly hint?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div className={cn(rowClassName, "flex-wrap")}>
      <SettingsRowIcon>{icon}</SettingsRowIcon>
      <span className={cn("flex flex-1", hint === undefined ? "min-w-16" : "min-w-32")}>
        <RowText label={label} hint={hint} />
      </span>
      <span className="ms-auto flex max-w-full min-w-0 items-center">{children}</span>
    </div>
  );
}

export function BotRuntimeModeRow({
  value,
  options,
  disabled = false,
  onChange,
}: {
  readonly value: RuntimeMode;
  readonly options: ReadonlyArray<RuntimeModeOption>;
  readonly disabled?: boolean;
  readonly onChange: (mode: RuntimeMode) => void;
}) {
  const gt = useGT();
  const current = resolveRuntimeModeOption(value);
  const CurrentIcon = current.icon;
  return (
    <BotSettingsControlRow icon={<CurrentIcon />} label={<T>Permission mode</T>}>
      <Menu>
        <MenuTrigger
          render={
            <Button
              variant="outline"
              size="sm"
              disabled={disabled}
              aria-label={gt`Permission mode: ${{ mode: current.label }}`}
              className="max-w-full"
            />
          }
        >
          <span className="min-w-0 truncate">{current.label}</span>
          <ChevronsUpDownIcon aria-hidden className="size-3 text-muted-foreground" />
        </MenuTrigger>
        <MenuPopup className="w-72" align="end">
          <MenuRadioGroup
            aria-label={gt`Permission mode`}
            value={value}
            onValueChange={(mode: RuntimeMode) => {
              if (mode !== value) onChange(mode);
            }}
          >
            {options.map((option) => {
              const OptionIcon = option.icon;
              return (
                <MenuRadioItem
                  key={option.mode}
                  value={option.mode}
                  disabled={option.disabledReason !== undefined}
                  closeOnClick
                >
                  <span className="flex items-start gap-2 py-0.5">
                    <OptionIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
                    <span className="grid min-w-0">
                      <span className="truncate">{option.label}</span>
                      <span className="text-wrap text-xs leading-4 text-muted-foreground">
                        {option.disabledReason ?? option.description}
                      </span>
                    </span>
                  </span>
                </MenuRadioItem>
              );
            })}
          </MenuRadioGroup>
        </MenuPopup>
      </Menu>
    </BotSettingsControlRow>
  );
}
