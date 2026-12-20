import { useAtomValue } from "@effect/atom-react";
import { collectLimitAccounts, remainingPercent } from "@stego-dev/shared/usageLimits";
import { useGT, useLocale } from "gt-react";
import { useState } from "react";

import { environmentPresentations } from "../../state/presentation";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { providerClients } from "../settings/providerDriverMeta";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { LimitWindows } from "./UsageLimits";

const clampPercent = (value: number) => Math.min(100, Math.max(0, value));

const ringToneClass = (percent: number) => {
  if (percent <= 15) {
    return "text-red-500";
  }
  if (percent <= 40) {
    return "text-amber-500";
  }
  return "text-emerald-500";
};

function UsageRing({ percent, radius }: { percent: number | null; radius: number }) {
  const circumference = 2 * Math.PI * radius;
  const unknown = percent === null;

  return (
    <>
      <circle
        cx={16}
        cy={16}
        r={radius}
        fill="none"
        stroke="currentColor"
        strokeWidth={2.5}
        strokeDasharray={unknown ? "2 3" : undefined}
        className={unknown ? "text-muted-foreground/50" : "text-border"}
      />
      {percent === null ? null : (
        <circle
          cx={16}
          cy={16}
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeWidth={2.5}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - percent / 100)}
          transform="rotate(-90 16 16)"
          className={ringToneClass(percent)}
        />
      )}
    </>
  );
}

export function UsageRail() {
  const gt = useGT();
  const locale = useLocale();
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const accounts = collectLimitAccounts(presentations);
  const [now, setNow] = useState(() => Date.now());

  if (accounts.length === 0) {
    return null;
  }

  const listFormat = new Intl.ListFormat(locale, { type: "unit" });

  return (
    <div
      role="group"
      aria-label={gt`Usage limits`}
      className="flex max-h-[min(16rem,40dvh)] flex-col items-center gap-1 overflow-y-auto overscroll-contain p-1 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      {accounts.map((account) => {
        const providerLabel = providerClients.get(account.driver)?.label ?? String(account.driver);
        const displayName = account.displayName?.trim() || providerLabel;
        const email = account.email?.trim() || undefined;
        const accountLabel = email ? gt`${{ name: displayName }} (${{ email }})` : displayName;
        const ringWindows = account.limits.windows.slice(0, 2).map((window) => ({
          window,
          remaining: Number.isFinite(window.usedPercent)
            ? clampPercent(remainingPercent(window))
            : null,
        }));
        const usageSummary = listFormat.format(
          ringWindows.map(({ window, remaining }) =>
            remaining === null
              ? gt`${{ label: window.label }}: unknown remaining`
              : gt`${{ label: window.label }}: ${{ percent: Math.round(remaining) }}% remaining`,
          ),
        );

        return (
          <Popover
            key={account.key}
            onOpenChange={(open) => {
              if (open) setNow(Date.now());
            }}
          >
            <PopoverTrigger
              openOnHover
              closeDelay={100}
              render={
                <button
                  type="button"
                  aria-label={
                    usageSummary
                      ? gt`${{ account: accountLabel }} usage limits: ${{ summary: usageSummary }}`
                      : gt`${{ account: accountLabel }} usage limits`
                  }
                  className="flex size-8 shrink-0 touch-manipulation items-center justify-center rounded-full text-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-hidden active:bg-accent/80"
                />
              }
            >
              <span aria-hidden className="relative flex size-8 items-center justify-center">
                <svg viewBox="0 0 32 32" className="absolute inset-0 size-8" focusable="false">
                  {ringWindows.map(({ window, remaining }, index) => (
                    <UsageRing key={window.id} percent={remaining} radius={index === 0 ? 14 : 10} />
                  ))}
                </svg>
                <ProviderInstanceIcon
                  driverKind={account.driver}
                  displayName={displayName}
                  accentColor={account.accentColor}
                  className="size-4"
                  iconClassName="size-4 text-foreground/85"
                />
              </span>
            </PopoverTrigger>
            <PopoverPopup side="right">
              <div className="min-w-56 space-y-2">
                <div className="space-y-0.5">
                  <div className="text-sm font-medium leading-none">{displayName}</div>
                  {email ? (
                    <div className="text-xs break-all text-muted-foreground">{email}</div>
                  ) : null}
                </div>
                <LimitWindows
                  driver={account.driver}
                  windows={account.limits.windows}
                  now={now}
                  compact
                />
              </div>
            </PopoverPopup>
          </Popover>
        );
      })}
    </div>
  );
}
