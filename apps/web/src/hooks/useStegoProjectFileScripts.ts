import {
  T3_PROJECT_FILE_NAME,
  type EnvironmentId,
  type StegoProjectFile,
  type StegoProjectFileScript,
} from "@stego-dev/contracts";
import { parseStegoProjectFile } from "@stego-dev/shared/stegoProjectFile";

import { useProjectFileQuery } from "~/components/files/projectFilesQueryState";

const NO_SCRIPTS: ReadonlyArray<StegoProjectFileScript> = [];

export interface StegoProjectFileState {
  status: "loading" | "missing" | "invalid" | "valid";
  file: StegoProjectFile | null;
  scripts: ReadonlyArray<StegoProjectFileScript>;
  refresh: () => void;
}

export function useStegoProjectFileState(
  environmentId: EnvironmentId,
  cwd: string | null,
): StegoProjectFileState {
  const query = useProjectFileQuery(environmentId, cwd ?? "", T3_PROJECT_FILE_NAME, cwd !== null);
  const contents = query.data && !query.data.truncated ? query.data.contents : null;
  const isPending = query.isPending;
  const refresh = query.refresh;
  if (contents === null) {
    return {
      status: isPending ? "loading" : "missing",
      file: null,
      scripts: NO_SCRIPTS,
      refresh,
    } as const;
  }
  const file = parseStegoProjectFile(contents);
  if (file === null) {
    return { status: "invalid", file: null, scripts: NO_SCRIPTS, refresh } as const;
  }
  return { status: "valid", file, scripts: file.scripts ?? NO_SCRIPTS, refresh } as const;
}
