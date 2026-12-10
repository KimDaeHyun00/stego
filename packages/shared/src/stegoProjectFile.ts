import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import { StegoProjectFile } from "@stego-dev/contracts";

import { fromLenientJson } from "./schemaJson.ts";

export const StegoProjectFileFromJson = fromLenientJson(StegoProjectFile);

const decodeStegoProjectFile = Schema.decodeExit(StegoProjectFileFromJson);

export function parseStegoProjectFile(contents: string): StegoProjectFile | null {
  const decoded = decodeStegoProjectFile(contents);
  return Exit.isSuccess(decoded) ? decoded.value : null;
}
