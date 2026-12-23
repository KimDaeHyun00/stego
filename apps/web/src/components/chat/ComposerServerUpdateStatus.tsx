import type { ServerUpdateState } from "@stego-dev/client-runtime/state/server";
import { CircleAlertIcon, DownloadIcon } from "lucide-react";

import { DotMatrix } from "../DotMatrix";

export function ComposerServerUpdateIcon({
  status,
}: {
  readonly status: ServerUpdateState["status"];
}) {
  if (status === "failed") {
    return <CircleAlertIcon aria-hidden className="text-error" />;
  }
  return status === "running" ? <DotMatrix mark="connecting" /> : <DownloadIcon aria-hidden />;
}
