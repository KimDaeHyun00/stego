import type { ProviderDriverKind } from "@stego-dev/contracts";
import { T, useGT } from "gt-react";
import { ArrowDownIcon, ArrowUpIcon, ChevronRightIcon } from "lucide-react";
import { useId, type ReactNode } from "react";

import { useListMotion } from "../../hooks/useListMotion";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Button } from "../ui/button";
import { CheckboxMark } from "../ui/checkbox";
import { ChoiceCardMark, RadioCard, RadioCards } from "../ui/choice-card";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";

export function EditorField({
  label,
  description,
  error,
  children,
}: {
  readonly label: string;
  readonly description?: string;
  readonly error?: string | null;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col gap-0.5">
        <span className="text-sm font-medium text-foreground">{label}</span>
        {description === undefined ? null : (
          <p className="text-xs leading-4.5 text-pretty text-muted-foreground">{description}</p>
        )}
      </div>
      {children}
      {error ? (
        <p role="alert" className="text-xs text-destructive motion-safe:animate-label-in">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function EditorAdvanced({
  open,
  onOpenChange,
  children,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly children: ReactNode;
}) {
  return (
    <div className="border-t border-border/60 pt-3">
      <Collapsible open={open} onOpenChange={onOpenChange}>
        <CollapsibleTrigger className="group flex w-full items-center gap-1.5 rounded-md py-1 text-left text-xs font-medium text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
          <ChevronRightIcon
            aria-hidden
            className="size-3.5 shrink-0 transition-transform duration-150 group-data-panel-open:rotate-90 motion-reduce:transition-none"
          />
          <T>Advanced settings</T>
        </CollapsibleTrigger>
        <CollapsiblePanel>
          <div className="flex flex-col gap-5 pt-4">{children}</div>
        </CollapsiblePanel>
      </Collapsible>
    </div>
  );
}

/** One of a few. */
export function EditorChoices<Value extends string>({
  value,
  options,
  label,
  onChange,
  className,
}: {
  readonly value: Value;
  readonly options: ReadonlyArray<{ readonly value: Value; readonly content: ReactNode }>;
  readonly label: string;
  readonly onChange: (value: Value) => void;
  /** The columns they sit in. */
  readonly className: string;
}) {
  return (
    <RadioCards
      aria-label={label}
      className={className}
      value={value}
      onValueChange={(next) => onChange(next as Value)}
    >
      {options.map((option) => (
        <RadioCard key={option.value} value={option.value}>
          {option.content}
          <ChoiceCardMark />
        </RadioCard>
      ))}
    </RadioCards>
  );
}

export interface PickItem {
  readonly id: string;
  readonly driver: ProviderDriverKind;
  readonly name: string;
  readonly detail: string;
}

/**
 * Things to pick, picked ones first. With `ranked`, a pick carries its place in line and can move
 * up or down, and the rows glide to where they belong.
 */
export function PickList({
  picked,
  rest,
  ranked,
  onToggle,
  onMove,
}: {
  readonly picked: ReadonlyArray<PickItem>;
  readonly rest: ReadonlyArray<PickItem>;
  readonly ranked: boolean;
  readonly onToggle: (id: string) => void;
  readonly onMove: (id: string, direction: -1 | 1) => void;
}) {
  const items = [...picked, ...rest];
  return (
    <ul
      ref={useListMotion(items.map((item) => item.id).join("\n"))}
      className="relative flex min-w-0 flex-col divide-y divide-border/50 glass-panel rounded-lg"
    >
      {items.map((item, index) => {
        const place = index < picked.length ? index : null;
        return (
          <PickRow
            key={item.id}
            item={item}
            place={place}
            ranked={ranked}
            canMoveUp={place !== null && place > 0}
            canMoveDown={place !== null && place < picked.length - 1}
            onToggle={() => onToggle(item.id)}
            onMove={(direction) => onMove(item.id, direction)}
          />
        );
      })}
    </ul>
  );
}

/** The checkbox of a row, which holds the place in line where the order matters. */
function PickMark({ place, ranked }: { readonly place: number | null; readonly ranked: boolean }) {
  if (place === null || !ranked)
    return <CheckboxMark checked={place !== null} variant="contrast" />;
  return (
    <span
      aria-hidden
      className="flex size-4.5 shrink-0 items-center justify-center rounded-sm bg-message-action text-2xs font-semibold text-message-action-foreground tabular-nums sm:size-4"
    >
      <span key={place} className="motion-safe:animate-label-in">
        {place + 1}
      </span>
    </span>
  );
}

function PickRow({
  item,
  place,
  ranked,
  canMoveUp,
  canMoveDown,
  onToggle,
  onMove,
}: {
  readonly item: PickItem;
  readonly place: number | null;
  readonly ranked: boolean;
  readonly canMoveUp: boolean;
  readonly canMoveDown: boolean;
  readonly onToggle: () => void;
  readonly onMove: (direction: -1 | 1) => void;
}) {
  const gt = useGT();
  const labelId = useId();
  const picked = place !== null;
  return (
    <li className="relative flex h-10 min-w-0 items-center gap-1 pe-1.5 transition-colors duration-150 first:rounded-t-lg last:rounded-b-lg hover:bg-foreground/3 motion-reduce:transition-none">
      <button
        type="button"
        role="checkbox"
        aria-checked={picked}
        aria-label={gt`Toggle ${{ name: item.name }}`}
        aria-describedby={labelId}
        className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-[inherit] ps-3 text-start outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        onClick={onToggle}
      >
        <PickMark place={place} ranked={ranked} />
        <ProviderInstanceIcon
          driverKind={item.driver}
          displayName={item.name}
          className="size-4"
          iconClassName="size-4"
        />
        <span className="flex min-w-0 flex-1 items-baseline gap-2">
          <span className="truncate text-sm text-foreground">{item.name}</span>
          <span id={labelId} className="min-w-0 truncate text-xs text-muted-foreground">
            {item.detail}
          </span>
        </span>
      </button>
      {picked && ranked ? (
        <span className="flex shrink-0 items-center">
          <Button
            size="icon-xs"
            variant="ghost-muted"
            disabled={!canMoveUp}
            aria-label={gt`Move ${{ name: item.name }} up`}
            onClick={() => onMove(-1)}
          >
            <ArrowUpIcon />
          </Button>
          <Button
            size="icon-xs"
            variant="ghost-muted"
            disabled={!canMoveDown}
            aria-label={gt`Move ${{ name: item.name }} down`}
            onClick={() => onMove(1)}
          >
            <ArrowDownIcon />
          </Button>
        </span>
      ) : null}
    </li>
  );
}
