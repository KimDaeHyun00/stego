import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import { StegoProjectFile, T3_PROJECT_FILE_SCHEMA_URL } from "@stego-dev/contracts";

import { fromLenientJson } from "./schemaJson.ts";

export const StegoProjectFileFromJson = fromLenientJson(StegoProjectFile);

const decodeStegoProjectFile = Schema.decodeExit(StegoProjectFileFromJson);

export function parseStegoProjectFile(contents: string): StegoProjectFile | null {
  const decoded = decodeStegoProjectFile(contents);
  return Exit.isSuccess(decoded) ? decoded.value : null;
}

export function buildStegoProjectFileJsonSchema(): Record<string, unknown> {
  const document = Schema.toJsonSchemaDocument(StegoProjectFile, { onExcessProperty: "error" });
  const jsonSchema: Record<string, unknown> = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: T3_PROJECT_FILE_SCHEMA_URL,
    ...document.schema,
  };
  if (document.definitions && Object.keys(document.definitions).length > 0) {
    jsonSchema.$defs = document.definitions;
  }
  return jsonSchema;
}
