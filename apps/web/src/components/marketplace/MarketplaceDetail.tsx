import { T, useGT, useMessages } from "gt-react";
import { ArrowUpRightIcon, CheckIcon, CopyIcon } from "lucide-react";
import type { ReactNode } from "react";

import { namedClipboardTarget, useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { Button } from "~/components/ui/button";
import { toastManager } from "~/components/ui/toast";

/** Everything about one entry, with the button that matters beside its name. */
export function MarketplaceDetail({
  picture,
  title,
  status,
  description,
  actions,
  children,
}: {
  readonly picture?: ReactNode;
  readonly title: string;
  readonly status?: ReactNode;
  readonly description?: string | undefined;
  readonly actions?: ReactNode;
  readonly children?: ReactNode;
}) {
  return (
    <article className="mx-auto flex w-full max-w-2xl flex-col gap-7 px-5 pt-8 pb-12">
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
          {picture}
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <h2 className="text-lg leading-7 font-semibold wrap-anywhere text-foreground">
              {title}
            </h2>
            {status}
          </div>
          {actions === undefined ? null : (
            <div className="flex shrink-0 items-center gap-2">{actions}</div>
          )}
        </div>
        {description === undefined ? null : (
          <p className="text-sm leading-6 text-pretty text-foreground/90 select-text">
            {description}
          </p>
        )}
      </div>
      {children}
    </article>
  );
}

/** A titled part of the details. */
export function MarketplaceDetailSection({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-2.5">
      <h3 className="text-sm leading-5 font-medium text-foreground">{title}</h3>
      {children}
    </section>
  );
}

/** What it may do, one line each. */
export function MarketplacePermissions({ items }: { readonly items: ReadonlyArray<string> }) {
  return (
    <ul className="flex flex-col divide-y divide-border/50 glass-panel rounded-xl">
      {items.map((item) => (
        <li key={item} className="flex gap-2.5 px-3 py-2.5 text-sm leading-5 text-foreground/90">
          <span className="flex h-5 shrink-0 items-center">
            <CheckIcon aria-hidden className="size-3.5 text-icon-muted" />
          </span>
          {item}
        </li>
      ))}
    </ul>
  );
}

/** What to do over there, in order. */
export function MarketplaceSteps({ items }: { readonly items: ReadonlyArray<string> }) {
  return (
    <ol className="flex flex-col divide-y divide-border/50 glass-panel rounded-xl">
      {items.map((item, index) => (
        <li key={item} className="flex gap-2.5 px-3 py-2.5 text-sm leading-5 text-foreground/90">
          <span aria-hidden className="w-3.5 shrink-0 text-muted-foreground tabular-nums">
            {index + 1}
          </span>
          <span className="min-w-0 wrap-anywhere">{item}</span>
        </li>
      ))}
    </ol>
  );
}

/** Text to check before trusting it, or to paste somewhere. */
export function MarketplaceCopyField({ value }: { readonly value: string }) {
  const gt = useGT();
  const m = useMessages();
  const target = namedClipboardTarget(value);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target,
    onError: () => toastManager.add({ type: "error", title: m(target.failureMessage) }),
  });
  return (
    <div className="flex min-w-0 items-center gap-2 glass-panel rounded-xl py-1.5 ps-3 pe-1.5">
      <code className="min-w-0 flex-1 truncate font-mono text-xs text-foreground/90 select-text">
        {value}
      </code>
      <Button
        size="icon-xs"
        variant="ghost-muted"
        aria-label={
          isCopied
            ? gt({ context: "button label after copying" })`Copied`
            : gt({ context: "button, copies the text next to it" })`Copy`
        }
        onClick={() => copyToClipboard(value)}
      >
        {isCopied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
      </Button>
    </div>
  );
}

export function MarketplaceDocumentationButton({ onClick }: { readonly onClick: () => void }) {
  return (
    <Button variant="outline" onClick={onClick}>
      <T>Documentation</T>
      <ArrowUpRightIcon aria-hidden />
    </Button>
  );
}
