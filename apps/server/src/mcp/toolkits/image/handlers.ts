import { imageEmbed } from "@stego-dev/shared/generatedImageMarkdown";
import * as Effect from "effect/Effect";

import * as ImageGeneration from "../../../imageGeneration/ImageGeneration.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { loadCaller } from "../../threadAccess.ts";
import { ImageToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(ImageToolkit, {
  image_generate: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const { thread } = yield* McpInvocationContext.requireThreadScope(scope, "image_generate");
      const { caller, limits } = yield* loadCaller();
      const images = yield* ImageGeneration.ImageGeneration;
      const picture = yield* images.draw({
        threadId: thread.threadId,
        projectId: caller?.projectId ?? null,
        prompt: input.prompt,
        referencePaths: input.referencePaths ?? [],
        painter: input.painter,
        anyReference: limits.runtimeMode === "full-access",
      });
      return {
        id: picture.id,
        path: picture.path,
        message: `${picture.drawnBy} drew it. Compare it with the wish before you show it: every word spelled right and none too many; numbers, colors, facts; hands, faces, edges, things that float or melt together; the calm area a page needs; and whether it is worth a second look or only correct. Fine: use it. One thing off: call again with this file in referencePaths and change only that. Wrong idea or layout: write a new brief. After two more tries take the best one and say what is still off. For a page or project, copy the file there under a clear name and overwrite nothing. A picture made for the user goes into your reply with this line: ${imageEmbed(picture.path)}`,
        screenshot: {
          mimeType: picture.mimeType,
          data: Buffer.from(picture.bytes).toString("base64"),
          width: picture.width,
          height: picture.height,
        },
      };
    }),
  ),
});
