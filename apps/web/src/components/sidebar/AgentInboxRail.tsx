import { AgentInboxButton } from "./AgentInbox";
import { useAgentInboxGroups } from "./AgentInboxData";

export function AgentInboxRail() {
  const groups = useAgentInboxGroups();
  return <AgentInboxButton groups={groups} />;
}
