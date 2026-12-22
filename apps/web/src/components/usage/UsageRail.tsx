import { useAtomValue } from "@effect/atom-react";
import {
  isProviderAvailable,
  type EnvironmentId,
  type ServerProvider,
  type ServerProviderUsageLimits,
  type ServerProviderUsageWindow,
  type UsageLimitSourceAccount,
} from "@stego-dev/contracts";
import {
  collectLimitAccounts,
  remainingPercent,
  sortUsageWindows,
  unshownFailedHubAccounts,
  type LimitAccount,
  type LimitPresentations,
} from "@stego-dev/shared/usageLimits";
import { limitsNotice } from "@stego-dev/shared/usageLimitsCopy";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useLocale, useMessages } from "gt-react";
import { ArrowRightIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { environmentPresentations } from "../../state/presentation";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { providerClients } from "../settings/providerDriverMeta";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Popover, PopoverClose, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { LimitWindows } from "./UsageLimits";

const STALE_THRESHOLD_MS = 15 * 60_000;

type UnavailableReason = "probeFailed" | "unsupported" | "needsUsageAccess" | "unchecked";

type RailAccountState =
  | { readonly kind: "ready"; readonly exhausted: boolean }
  | { readonly kind: "stale"; readonly exhausted: boolean; readonly checkedAt: string }
  | { readonly kind: "unauthenticated"; readonly detail: string | null }
  | {
      readonly kind: "unavailable";
      readonly reason: UnavailableReason;
      readonly detail: string | null;
      readonly checkedAt: string | null;
    };

interface RailEnvironmentRef {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}

interface RailAccount {
  readonly key: string;
  readonly driver: ServerProvider["driver"];
  readonly displayName: string | null;
  readonly email: string | undefined;
  readonly plan: string | undefined;
  readonly accentColor: string | undefined;
  readonly environments: readonly RailEnvironmentRef[];
  readonly sourceLabel: string | null;
  readonly windows: readonly ServerProviderUsageWindow[];
  readonly limits: ServerProviderUsageLimits | null;
  readonly state: RailAccountState;
}

const clampPercent = (value: number) => Math.min(100, Math.max(0, value));

const ringToneClass = (percent: number) => {
  if (percent <= 15) {
    return "text-destructive";
  }
  if (percent <= 40) {
    return "text-warning";
  }
  return "text-success";
};

function isLimitsStale(checkedAt: string | undefined, now: number): boolean {
  if (!checkedAt) return false;
  const parsed = Date.parse(checkedAt);
  return Number.isFinite(parsed) && now - parsed > STALE_THRESHOLD_MS;
}

function accountIdentityKey(input: {
  readonly driver: ServerProvider["driver"];
  readonly email: string | undefined;
  readonly workspaceId: string | undefined;
  readonly credentialFingerprint: string | undefined;
}): string | null {
  const normalizedEmail = input.email?.trim().toLowerCase();
  const base = normalizedEmail
    ? `${input.driver}:${normalizedEmail}`
    : input.credentialFingerprint
      ? `${input.driver}:credential:${input.credentialFingerprint}`
      : null;
  if (!base) return null;
  return input.workspaceId ? `${base}:${input.workspaceId}` : base;
}

function providerIdentityKey(provider: ServerProvider): string | null {
  return accountIdentityKey({
    driver: provider.driver,
    email: provider.auth.email,
    workspaceId: provider.auth.workspaceId,
    credentialFingerprint: provider.usageLimits?.credentialFingerprint,
  });
}

function hubAccountIdentityKey(account: UsageLimitSourceAccount): string | null {
  return accountIdentityKey({
    driver: account.driver,
    email: account.email,
    workspaceId: account.workspaceId,
    credentialFingerprint: account.usageLimits.credentialFingerprint,
  });
}

function resolveUnavailableReason(limits: ServerProviderUsageLimits): UnavailableReason {
  if (limits.needsUsageAccess) return "needsUsageAccess";
  if (limits.unavailable?.reason === "probeFailed") return "probeFailed";
  if (limits.unavailable?.reason === "unsupported") return "unsupported";
  return "unchecked";
}

function hasExhaustedWindow(windows: readonly ServerProviderUsageWindow[]): boolean {
  return windows.some(
    (window) => Number.isFinite(window.usedPercent) && clampPercent(remainingPercent(window)) === 0,
  );
}

function collectRailAccounts(
  presentations: LimitPresentations,
  now: number,
): readonly RailAccount[] {
  const nativeProvidersByKey = new Map<
    string,
    {
      readonly environmentId: EnvironmentId;
      readonly environmentLabel: string;
      readonly provider: ServerProvider;
    }
  >();
  const nativeProvidersByIdentity = new Map<string, ServerProvider[]>();

  for (const [environmentId, presentation] of presentations) {
    const environmentLabel = presentation.entry.target.label;
    for (const provider of presentation.serverConfig?.providers ?? []) {
      if (!provider.enabled || !provider.installed || !isProviderAvailable(provider)) continue;
      nativeProvidersByKey.set(`${environmentId}:${provider.instanceId}`, {
        environmentId,
        environmentLabel,
        provider,
      });
      const identity = providerIdentityKey(provider);
      if (identity) {
        const list = nativeProvidersByIdentity.get(identity);
        if (list) list.push(provider);
        else nativeProvidersByIdentity.set(identity, [provider]);
      }
    }
  }

  const accounts: RailAccount[] = [];
  const seenKeys = new Set<string>();
  const seenIdentities = new Set<string>();
  const extraIndexByIdentity = new Map<string, number>();

  const matchingNativeProviders = (account: LimitAccount): readonly ServerProvider[] => {
    const direct = nativeProvidersByKey.get(account.key)?.provider;
    if (direct) {
      const identity = providerIdentityKey(direct);
      if (identity) {
        const group = nativeProvidersByIdentity.get(identity);
        if (group && group.length > 0) return group;
      }
      return [direct];
    }
    const fallbackIdentity = accountIdentityKey({
      driver: account.driver,
      email: account.email,
      workspaceId: undefined,
      credentialFingerprint: account.limits.credentialFingerprint,
    });
    return fallbackIdentity ? (nativeProvidersByIdentity.get(fallbackIdentity) ?? []) : [];
  };

  for (const account of collectLimitAccounts(presentations)) {
    seenKeys.add(account.key);
    const matchedProviders = matchingNativeProviders(account);
    for (const matched of matchedProviders) {
      const identity = providerIdentityKey(matched);
      if (identity) seenIdentities.add(identity);
    }
    const fallbackIdentity = accountIdentityKey({
      driver: account.driver,
      email: account.email,
      workspaceId: undefined,
      credentialFingerprint: account.limits.credentialFingerprint,
    });
    if (fallbackIdentity && matchedProviders.length === 0) {
      seenIdentities.add(fallbackIdentity);
    }

    const unauthenticatedProvider =
      matchedProviders.length > 0 &&
      matchedProviders.every((candidate) => candidate.auth.status === "unauthenticated")
        ? matchedProviders[0]
        : undefined;

    if (unauthenticatedProvider) {
      accounts.push({
        key: account.key,
        driver: account.driver,
        displayName: account.displayName,
        email: account.email,
        plan: account.plan,
        accentColor: account.accentColor,
        environments: account.environments,
        sourceLabel: account.sourceLabel,
        windows: [],
        limits: account.limits,
        state: {
          kind: "unauthenticated",
          detail: unauthenticatedProvider.message ?? account.limits.unavailable?.message ?? null,
        },
      });
      continue;
    }

    if (account.limits.needsUsageAccess || limitsNotice(account.limits) !== null) {
      accounts.push({
        key: account.key,
        driver: account.driver,
        displayName: account.displayName,
        email: account.email,
        plan: account.plan,
        accentColor: account.accentColor,
        environments: account.environments,
        sourceLabel: account.sourceLabel,
        windows: [],
        limits: account.limits,
        state: {
          kind: "unavailable",
          reason: resolveUnavailableReason(account.limits),
          detail: account.limits.unavailable?.message ?? null,
          checkedAt: account.limits.checkedAt,
        },
      });
      continue;
    }

    const windows = sortUsageWindows(account.driver, account.limits.windows);
    const exhausted = hasExhaustedWindow(windows);
    const state: RailAccountState = isLimitsStale(account.limits.checkedAt, now)
      ? { kind: "stale", exhausted, checkedAt: account.limits.checkedAt }
      : { kind: "ready", exhausted };

    accounts.push({
      key: account.key,
      driver: account.driver,
      displayName: account.displayName,
      email: account.email,
      plan: account.plan,
      accentColor: account.accentColor,
      environments: account.environments,
      sourceLabel: account.sourceLabel,
      windows,
      limits: account.limits,
      state,
    });
  }

  for (const [nativeKey, { environmentId, environmentLabel, provider }] of nativeProvidersByKey) {
    const isUnauthenticated = provider.auth.status === "unauthenticated";
    const limits = provider.usageLimits ?? null;
    const hasNoticeableLimits =
      limits !== null &&
      (limitsNotice(limits) !== null ||
        limits.unavailable !== undefined ||
        limits.windows.length === 0);

    if (!isUnauthenticated && !hasNoticeableLimits) continue;
    if (seenKeys.has(nativeKey)) continue;

    const identity = providerIdentityKey(provider);
    if (identity && seenIdentities.has(identity)) {
      const existingIndex = extraIndexByIdentity.get(identity);
      if (existingIndex !== undefined) {
        const existing = accounts[existingIndex]!;
        if (!existing.environments.some((env) => env.environmentId === environmentId)) {
          accounts[existingIndex] = {
            ...existing,
            environments: [...existing.environments, { environmentId, label: environmentLabel }],
          };
        }
      }
      continue;
    }

    const state: RailAccountState = isUnauthenticated
      ? {
          kind: "unauthenticated",
          detail: provider.message ?? limits?.unavailable?.message ?? null,
        }
      : {
          kind: "unavailable",
          reason: limits ? resolveUnavailableReason(limits) : "unchecked",
          detail: limits?.unavailable?.message ?? null,
          checkedAt: limits?.checkedAt ?? null,
        };

    const nextIndex = accounts.length;
    accounts.push({
      key: nativeKey,
      driver: provider.driver,
      displayName: provider.displayName?.trim() || null,
      email: provider.auth.email,
      plan: provider.auth.label,
      accentColor: provider.accentColor,
      environments: [{ environmentId, label: environmentLabel }],
      sourceLabel: null,
      windows: [],
      limits,
      state,
    });
    seenKeys.add(nativeKey);
    if (identity) {
      seenIdentities.add(identity);
      extraIndexByIdentity.set(identity, nextIndex);
    }
  }

  const failedHubAccounts = unshownFailedHubAccounts(presentations);
  if (failedHubAccounts.size > 0) {
    const labelEnvironment = presentations.size > 1;
    for (const [environmentId, presentation] of presentations) {
      for (const source of presentation.serverConfig?.usageLimitSources ?? []) {
        const sourceLabel = labelEnvironment
          ? `${presentation.entry.target.label} · ${source.label}`
          : source.label;
        for (const account of source.accounts) {
          const fallbackName = failedHubAccounts.get(account);
          if (fallbackName === undefined) continue;
          const identity = hubAccountIdentityKey(account);
          if (identity && seenIdentities.has(identity)) continue;
          const key = `${environmentId}:${source.id}:${account.id}${account.workspaceId ? `:${account.workspaceId}` : ""}`;
          if (seenKeys.has(key)) continue;
          seenKeys.add(key);
          if (identity) seenIdentities.add(identity);
          accounts.push({
            key,
            driver: account.driver,
            displayName: account.email ? null : fallbackName,
            email: account.email,
            plan: account.plan,
            accentColor: undefined,
            environments: [],
            sourceLabel,
            windows: [],
            limits: account.usageLimits,
            state: {
              kind: "unavailable",
              reason: resolveUnavailableReason(account.usageLimits),
              detail: account.usageLimits.unavailable?.message ?? null,
              checkedAt: account.usageLimits.checkedAt,
            },
          });
        }
      }
    }
  }

  return accounts;
}

function UsageRing({
  percent,
  radius,
  dashedToneClass,
}: {
  readonly percent: number | null;
  readonly radius: number;
  readonly dashedToneClass?: string;
}) {
  const circumference = 2 * Math.PI * radius;
  const unknown = percent === null;
  const exhausted = percent === 0;
  const ringState = unknown ? "unknown" : exhausted ? "exhausted" : "active";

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
        data-ring-track=""
        data-ring-state={ringState}
        className={
          unknown
            ? (dashedToneClass ?? "text-muted-foreground/60")
            : exhausted
              ? "text-destructive"
              : "text-border"
        }
      />
      {percent === null || exhausted ? null : (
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
          data-ring-progress=""
          className={ringToneClass(percent)}
        />
      )}
    </>
  );
}

function AccountStatusBadge({ state }: { readonly state: RailAccountState }) {
  switch (state.kind) {
    case "ready":
      return state.exhausted ? (
        <Badge variant="error" size="sm">
          <T>Limit reached</T>
        </Badge>
      ) : null;
    case "stale":
      return (
        <Badge variant="warning" size="sm">
          <T>Stale</T>
        </Badge>
      );
    case "unauthenticated":
      return (
        <Badge variant="error" size="sm">
          <T>Auth expired</T>
        </Badge>
      );
    case "unavailable":
      return (
        <Badge variant="secondary" size="sm">
          {state.reason === "unchecked" ? <T>Unchecked</T> : <T>Unavailable</T>}
        </Badge>
      );
  }
}

export function UsageRail() {
  const gt = useGT();
  const locale = useLocale();
  const m = useMessages();
  const navigate = useNavigate();
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const [now, setNow] = useState(() => Date.now());
  const accounts = collectRailAccounts(presentations, now);

  if (accounts.length === 0) {
    return null;
  }

  const listFormat = new Intl.ListFormat(locale, { type: "unit" });
  const showEnvironmentLabels = presentations.size > 1;

  return (
    <div
      role="group"
      aria-label={gt`Usage limits`}
      className="flex max-h-[min(16rem,40dvh)] flex-col items-center gap-1 overflow-y-auto overscroll-contain p-1 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      {accounts.map((account) => {
        const providerLabel = providerClients.get(account.driver)?.label ?? String(account.driver);
        const displayName = account.displayName?.trim() || providerLabel;
        const showProviderSubtitle = displayName.toLowerCase() !== providerLabel.toLowerCase();
        const email = account.email?.trim() || undefined;
        const plan = account.plan?.trim() || undefined;
        const environmentSummary =
          showEnvironmentLabels && account.environments.length > 0
            ? account.environments.map((environment) => environment.label).join(", ")
            : account.sourceLabel;
        const accountLabel = email ? gt`${{ name: displayName }} (${{ email }})` : displayName;

        const hasMeasuredWindows = account.state.kind === "ready" || account.state.kind === "stale";
        const ringWindows = hasMeasuredWindows
          ? account.windows.slice(0, 2).map((window) => ({
              window,
              remaining: Number.isFinite(window.usedPercent)
                ? clampPercent(remainingPercent(window))
                : null,
            }))
          : [];

        const usageSummary = listFormat.format(
          ringWindows.map(({ window, remaining }) =>
            remaining === null
              ? gt`${{ label: window.label }}: unknown remaining`
              : gt`${{ label: window.label }}: ${{ percent: Math.round(remaining) }}% remaining`,
          ),
        );

        let triggerAriaLabel: string;
        switch (account.state.kind) {
          case "ready":
            triggerAriaLabel = usageSummary
              ? gt`${{ account: accountLabel }} usage limits: ${{ summary: usageSummary }}`
              : gt`${{ account: accountLabel }} usage limits`;
            break;
          case "stale":
            triggerAriaLabel = usageSummary
              ? gt`${{ account: accountLabel }} usage limits (stale): ${{ summary: usageSummary }}`
              : gt`${{ account: accountLabel }} usage limits (stale)`;
            break;
          case "unauthenticated":
            triggerAriaLabel = gt`${{ account: accountLabel }} usage limits: Authentication expired`;
            break;
          case "unavailable":
            triggerAriaLabel =
              account.state.reason === "unchecked"
                ? gt`${{ account: accountLabel }} usage limits: Usage not checked yet`
                : gt`${{ account: accountLabel }} usage limits: Usage unavailable`;
            break;
        }

        const dashedToneClass =
          account.state.kind === "unauthenticated"
            ? "text-destructive/75"
            : account.state.kind === "unavailable" &&
                (account.state.reason === "probeFailed" ||
                  account.state.reason === "needsUsageAccess")
              ? "text-warning/75"
              : "text-muted-foreground/60";

        const staleUpdatedAgo =
          account.state.kind === "stale"
            ? formatRelativeTimeLabel(account.state.checkedAt, now, m)
            : "";

        const unavailableDescription =
          account.state.kind === "unavailable"
            ? (account.state.detail ??
              (account.limits ? limitsNotice(account.limits, m) : null) ??
              gt`Could not read usage limits.`)
            : null;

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
                  aria-label={triggerAriaLabel}
                  data-usage-account-key={account.key}
                  data-usage-status={account.state.kind}
                  className="relative flex size-8 shrink-0 touch-manipulation items-center justify-center rounded-full text-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-hidden active:bg-accent/80"
                />
              }
            >
              <span aria-hidden className="relative flex size-8 items-center justify-center">
                <svg
                  viewBox="0 0 32 32"
                  className={cn(
                    "absolute inset-0 size-8",
                    account.state.kind === "stale" && "opacity-65",
                  )}
                  focusable="false"
                >
                  {ringWindows.length > 0 ? (
                    ringWindows.map(({ window, remaining }, index) => (
                      <UsageRing
                        key={window.id}
                        percent={remaining}
                        radius={index === 0 ? 14 : 10}
                      />
                    ))
                  ) : (
                    <UsageRing percent={null} radius={14} dashedToneClass={dashedToneClass} />
                  )}
                </svg>
                <ProviderInstanceIcon
                  driverKind={account.driver}
                  displayName={displayName}
                  accentColor={account.accentColor}
                  className="size-4"
                  iconClassName="size-4 text-foreground/85"
                />
                {account.state.kind === "stale" ? (
                  <span
                    data-stale-indicator=""
                    className="pointer-events-none absolute right-0.5 bottom-0.5 size-1.5 rounded-full bg-warning ring-1 ring-sidebar"
                  />
                ) : null}
              </span>
            </PopoverTrigger>
            <PopoverPopup side="right" touchBackdrop>
              <div className="min-w-60 max-w-72 space-y-2.5">
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <ProviderInstanceIcon
                        driverKind={account.driver}
                        displayName={displayName}
                        accentColor={account.accentColor}
                        className="size-4"
                        iconClassName="size-4 text-foreground/85"
                      />
                      <span className="truncate text-sm font-medium leading-none">
                        {displayName}
                      </span>
                    </div>
                    <AccountStatusBadge state={account.state} />
                  </div>
                  {showProviderSubtitle ? (
                    <div className="text-xs text-muted-foreground">{providerLabel}</div>
                  ) : null}
                  {email ? (
                    <div className="text-xs break-all text-muted-foreground">{email}</div>
                  ) : null}
                  {plan || environmentSummary ? (
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-2xs text-muted-foreground">
                      {plan ? <span>{plan}</span> : null}
                      {plan && environmentSummary ? <span aria-hidden>·</span> : null}
                      {environmentSummary ? <span>{environmentSummary}</span> : null}
                    </div>
                  ) : null}
                </div>

                {account.state.kind === "ready" || account.state.kind === "stale" ? (
                  <div className="space-y-2">
                    <LimitWindows
                      driver={account.driver}
                      accentColor={account.accentColor}
                      windows={account.windows}
                      now={now}
                      compact
                    />
                    {account.state.exhausted ? (
                      <p className="text-xs font-medium text-destructive">
                        <T>Usage limit reached. Waiting for reset.</T>
                      </p>
                    ) : null}
                    {account.state.kind === "stale" ? (
                      <p className="text-xs text-warning-foreground">
                        {staleUpdatedAgo
                          ? gt`Updated ${{ ago: staleUpdatedAgo }}. Usage data may be outdated.`
                          : gt`Usage data may be outdated.`}
                      </p>
                    ) : null}
                  </div>
                ) : account.state.kind === "unauthenticated" ? (
                  <div className="space-y-1 text-xs">
                    <p className="font-medium text-destructive">
                      <T>Authentication expired</T>
                    </p>
                    <p className="text-muted-foreground">
                      {account.state.detail ?? gt`Sign in again to check usage limits.`}
                    </p>
                  </div>
                ) : (
                  <div className="space-y-1 text-xs">
                    <p className="font-medium text-foreground">
                      {account.state.reason === "unchecked" ? (
                        <T>Usage not checked yet</T>
                      ) : (
                        <T>Usage unavailable</T>
                      )}
                    </p>
                    <p className="text-muted-foreground">
                      {account.state.reason === "unchecked" ? (
                        <T>No usage limits have been reported for this account yet.</T>
                      ) : (
                        unavailableDescription
                      )}
                    </p>
                  </div>
                )}

                <div className="border-t border-border/60 pt-2">
                  <PopoverClose
                    onClick={() => void navigate({ to: "/usage" })}
                    render={<Button variant="ghost" size="xs" className="w-full justify-between" />}
                  >
                    <span>
                      <T>View usage details</T>
                    </span>
                    <ArrowRightIcon aria-hidden className="size-3.5" />
                  </PopoverClose>
                </div>
              </div>
            </PopoverPopup>
          </Popover>
        );
      })}
    </div>
  );
}
