import type {
  EnvironmentId,
  ProviderInstanceConfig,
  ProviderInstanceId,
} from "@stego-dev/contracts";
import { T, useGT, useMessages } from "gt-react";

import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { MarketplaceStatus, MarketplaceTile } from "../marketplace/MarketplacePrimitives";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { CodexSetupSection } from "./CodexSetupSection";
import { readCodexSetupMode } from "./CodexSetupSection.logic";
import { useAccountName, useAccountWords } from "./ProviderAccountRow";
import {
  accountStanding,
  ANTIGRAVITY_DRIVER_KIND,
  CODEX_DRIVER_KIND,
  type ProviderAccountCardModel,
} from "./ProviderAccountsPanel.logic";
import { ProviderAuthenticationSection } from "./ProviderAuthenticationSection";
import { ProviderSetupSection, readAntigravityAuthMethod } from "./ProviderSetupSection";
import { SettingsGroup } from "./SettingsGroup";
import { SettingsRow } from "./settingsLayout";

function configuredBinaryPath(config: unknown): string {
  if (config === null || typeof config !== "object" || !("binaryPath" in config)) return "";
  return typeof config.binaryPath === "string" ? config.binaryPath.trim() : "";
}

const signsInWithChatGpt = (account: ProviderAccountCardModel) =>
  account.driver === CODEX_DRIVER_KIND &&
  readCodexSetupMode(account.explicitInstance?.config) === "managed";

const installsFirst = (account: ProviderAccountCardModel) =>
  account.driver === ANTIGRAVITY_DRIVER_KIND &&
  (!account.enabled || !account.liveProvider?.installed);

interface SignInProps {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly account: ProviderAccountCardModel;
  readonly readOnly: boolean;
  readonly onEnableInstance: (
    instanceId: ProviderInstanceId,
    instance: ProviderInstanceConfig,
  ) => Promise<boolean>;
}

/** The provider's own way in: ChatGPT sign-in, an install step first, or a plain login. */
function SignInSteps({
  environmentId,
  environmentLabel,
  account,
  readOnly,
  onEnableInstance,
}: SignInProps) {
  const gt = useGT();
  const instance = account.explicitInstance ?? { driver: account.driver };

  if (signsInWithChatGpt(account)) {
    return (
      <CodexSetupSection
        environmentId={environmentId}
        instanceId={account.instanceId}
        provider={account.liveProvider}
        mode="managed"
        enabled={account.enabled}
        readOnly={readOnly}
        onModeChange={(setupMode) => {
          void onEnableInstance(account.instanceId, {
            ...instance,
            enabled: true,
            config: {
              ...(instance.config !== null && typeof instance.config === "object"
                ? instance.config
                : {}),
              enabled: true,
              setupMode,
            },
          });
        }}
      />
    );
  }

  if (installsFirst(account)) {
    return (
      <ProviderSetupSection
        environmentId={environmentId}
        environmentLabel={environmentLabel}
        instanceId={account.instanceId}
        provider={account.liveProvider}
        binaryPath={configuredBinaryPath(instance.config)}
        authMethod={readAntigravityAuthMethod(instance.config)}
        enabled={account.enabled}
        readOnly={readOnly}
        onEnable={() => void onEnableInstance(account.instanceId, { ...instance, enabled: true })}
        displayName={account.displayName ?? "Antigravity"}
        managedRuntime
      />
    );
  }

  if (!account.liveProvider) {
    return (
      <SettingsRow
        title={gt`Account`}
        description={gt`Preparing sign-in for this account on ${{ environment: environmentLabel }}…`}
      />
    );
  }

  return (
    <ProviderAuthenticationSection
      key={`${environmentId}:${account.instanceId}`}
      environmentId={environmentId}
      environmentLabel={environmentLabel}
      instanceId={account.instanceId}
      provider={account.liveProvider}
      readOnly={readOnly}
    />
  );
}

/** How far a sign-in for this account has come, and whether closing the window would cut it short. */
function useSignInProgress(environmentId: EnvironmentId, account: ProviderAccountCardModel) {
  const target = { environmentId, input: { instanceId: account.instanceId } };
  const auth = useEnvironmentQuery(serverEnvironment.providerAuthState(target), useMessages()).data
    ?.phase;
  const install = useEnvironmentQuery(
    signsInWithChatGpt(account) || installsFirst(account)
      ? serverEnvironment.providerInstallState(target)
      : null,
  ).data?.phase;
  const installing =
    install === "downloading" || install === "extracting" || install === "verifying";
  const asking = auth === "starting" || auth === "waiting" || auth === "verifying";
  return { asking, checking: auth === "verifying", busy: asking || installing };
}

function SignInDetails({
  driverName,
  asking,
  checking,
  onUse,
  ...props
}: SignInProps & {
  readonly driverName: string;
  readonly asking: boolean;
  readonly checking: boolean;
  /** Missing when this session may not change which account new chats use. */
  readonly onUse: (() => void) | undefined;
}) {
  const gt = useGT();
  const accountName = useAccountName();
  const { account, environmentLabel } = props;
  const standing = accountStanding(account);
  const { label } = useAccountWords()(account);
  const signedIn = !asking && standing === "ready";
  const name = accountName(account);

  return (
    <>
      <DialogPanel>
        <div className="flex flex-col items-start gap-3">
          <MarketplaceTile size="lg">
            <ProviderInstanceIcon
              driverKind={account.driver}
              displayName={name}
              iconClassName="size-6"
            />
          </MarketplaceTile>
          <div className="flex min-w-0 flex-col gap-1">
            <DialogTitle>{account.isDefault ? driverName : name}</DialogTitle>
            {checking ? (
              <MarketplaceStatus tone="neutral" mark="connecting">
                {gt`Checking your account`}
              </MarketplaceStatus>
            ) : asking ? (
              <MarketplaceStatus tone="warning" mark="approve">
                {gt`Waiting for you to sign in`}
              </MarketplaceStatus>
            ) : signedIn ? (
              <MarketplaceStatus tone="success" mark="done">{gt`Signed in`}</MarketplaceStatus>
            ) : (
              <MarketplaceStatus tone="neutral">{label}</MarketplaceStatus>
            )}
            <DialogDescription>
              {account.profileKind === "system"
                ? gt`The login ${{ provider: driverName }} already uses on ${{ environment: environmentLabel }}.`
                : account.profileKind === "custom"
                  ? gt`Signs in the way its own provider settings say.`
                  : gt`Kept apart from your usual ${{ provider: driverName }} login, so both stay signed in.`}
            </DialogDescription>
          </div>
        </div>
        <SettingsGroup>
          <SignInSteps {...props} />
        </SettingsGroup>
      </DialogPanel>
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>
          <T>Close</T>
        </DialogClose>
        {signedIn && !account.isActive && onUse !== undefined ? (
          <Button onClick={onUse}>
            <T>Use this account</T>
          </Button>
        ) : null}
      </DialogFooter>
    </>
  );
}

/** Signing in to one account. */
export function ProviderAccountSignInDialog({
  open,
  onClose,
  onUse,
  ...details
}: SignInProps & {
  readonly driverName: string;
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onUse: (() => void) | undefined;
}) {
  const { asking, checking, busy } = useSignInProgress(details.environmentId, details.account);
  return (
    <Dialog
      open={open}
      onOpenChange={(next, event) => {
        if (next) return;
        // A sign-in finishes in the browser. Coming back with a click beside this window must not
        // end it, so only its own buttons do.
        if (busy && (event.reason === "outside-press" || event.reason === "escape-key")) {
          event.cancel();
          return;
        }
        onClose();
      }}
    >
      <DialogPopup className="max-w-lg">
        <SignInDetails
          key={details.account.instanceId}
          {...details}
          asking={asking}
          checking={checking}
          onUse={onUse}
        />
      </DialogPopup>
    </Dialog>
  );
}
