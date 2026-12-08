import type { APIRoute } from "astro";

import { buildStegoProjectFileJsonSchema } from "@stego-dev/shared/stegoProjectFile";

export const GET: APIRoute = () =>
  new Response(`${JSON.stringify(buildStegoProjectFileJsonSchema(), null, 2)}\n`, {
    headers: { "Content-Type": "application/json" },
  });
