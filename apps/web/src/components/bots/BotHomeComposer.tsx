import {
  AuthOrchestrationOperateScope,
  type Bot,
  type EnvironmentId,
  type LiveSwarm,
} from "@stego-dev/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T } from "gt-react";
import { useEffect } from "react";

import { useProjects } from "~/state/entities";
import { useCanLeadLiveSwarms } from "~/state/liveSwarms";
import { useEnvironmentScopeDenied } from "~/state/session";
import { useSwarmFromChat } from "../swarm/useStartLiveSwarm";
import { InlineButton } from "../ui/button";
import { BotComposer } from "./BotComposer";
import { botHomeEditorRef } from "./botHomeEditor";
import { useBotDelivery } from "./useBotDelivery";
import { useBotProviders } from "./useBotProviders";

/** One composer for the whole team: the words stay while the recipient changes. */
export function BotHomeComposer({
  bot,
  environmentId,
  latestOrdinal,
  onSent,
  onSwarmStarted,
}: {
  readonly bot: Bot;
  readonly environmentId: EnvironmentId;
  readonly latestOrdinal: number;
  readonly onSent: () => void;
  readonly onSwarmStarted: (swarm: LiveSwarm) => void;
}) {
  const navigate = useNavigate();
  const delivery = useBotDelivery({ environmentId, botId: bot.id, latestOrdinal });
  const canLeadSwarms = useCanLeadLiveSwarms(environmentId);
  const startSwarm = useSwarmFromChat({ bot, environmentId, onStarted: onSwarmStarted });
  const readOnly = useEnvironmentScopeDenied(environmentId, AuthOrchestrationOperateScope);
  const providers = useBotProviders(environmentId, bot.projectId);
  const project = useProjects().find(
    (candidate) => candidate.environmentId === environmentId && candidate.id === bot.projectId,
  );
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- puts the caret where the owner came to type, which only the mounted editor can do
  useEffect(() => {
    if (!window.matchMedia("(pointer: fine)").matches) return;
    const frame = requestAnimationFrame(() => {
      if (document.activeElement === document.body) botHomeEditorRef.current?.focusAtEnd();
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  return (
    <div className="flex flex-col gap-2">
      <BotComposer
        bot={bot}
        draftOwner="home"
        defaultKind="task"
        environmentId={environmentId}
        cwd={project === undefined || project.isScratch === true ? null : project.workspaceRoot}
        disabled={readOnly || !providers.loaded || providers.noneConnected}
        canSetModel={false}
        onSetModel={() => Promise.resolve()}
        onSend={(message) => {
          delivery.send(message);
          onSent();
        }}
        onStartSwarm={canLeadSwarms && bot.role === "master" ? startSwarm : undefined}
        runningTask={null}
        onStop={() => {}}
        editorRef={botHomeEditorRef}
      />
      {readOnly ? (
        <p className="px-3 text-center text-xs leading-5 text-muted-foreground">
          <T>You do not have permission to run bots on this environment.</T>
        </p>
      ) : providers.noneConnected ? (
        <p className="px-3 text-center text-xs leading-5 text-muted-foreground">
          <T>No models are connected, so bots cannot run yet.</T>{" "}
          <InlineButton
            onClick={() => void navigate({ to: "/settings/providers", search: { environmentId } })}
          >
            <T>Open provider settings</T>
          </InlineButton>
        </p>
      ) : null}
    </div>
  );
}
