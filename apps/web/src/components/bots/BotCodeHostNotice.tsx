import type { EnvironmentId } from "@stego-dev/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";

import { useEnvironmentQuery } from "~/state/query";
import { sourceControlEnvironment } from "~/state/sourceControl";
import type { Project } from "../../types";
import { InlineButton } from "../ui/button";
import { BotComposerNotice } from "./BotComposerNotice";

/** A bot that reads pull requests or issues is no use until their host is signed in. */
export function BotCodeHostNotice({
  environmentId,
  project,
}: {
  readonly environmentId: EnvironmentId;
  readonly project: Project;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const kind = project.repositoryIdentity?.provider;
  const hosts = useEnvironmentQuery(
    kind === undefined ? null : sourceControlEnvironment.discovery({ environmentId, input: {} }),
  ).data?.sourceControlProviders;
  const host = hosts?.find((candidate) => candidate.kind === kind);
  if (host === undefined) return null;
  if (host.status === "available" && host.auth.status !== "unauthenticated") return null;
  return (
    <BotComposerNotice tone="warning">
      <span className="min-w-0 flex-1 basis-56 text-pretty">
        {gt`${{ host: host.label }} is not signed in, so this bot can't read pull requests or issues yet.`}
      </span>
      <InlineButton onClick={() => void navigate({ to: "/settings/source-control" })}>
        <T>Open settings</T>
      </InlineButton>
    </BotComposerNotice>
  );
}
