import { OrchestratorMcpFailure } from "@stego-dev/contracts";
import { imageEmbed } from "@stego-dev/shared/generatedImageMarkdown";
import * as Effect from "effect/Effect";

import * as HtmlRender from "../../../htmlRender/HtmlRender.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { pageSource, toFailure } from "../html/handlers.ts";
import { VIDEO_GUIDE } from "./guide.ts";
import { VideoToolkit } from "./tools.ts";

// The largest picture H.264 level 4.0 allows, in blocks of 16 by 16: 1920x1080 or 1080x1920.
const MAX_BLOCKS = 8_192;

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

export const layer = McpToolAccess.toLayer(VideoToolkit, {
  video_render: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const { thread } = yield* McpInvocationContext.requireThreadScope(scope, "video_render");
      if (input.path === undefined && input.html === undefined) return { message: VIDEO_GUIDE };
      const { seconds, width = 1_920, height = 1_080, preview = false } = input;
      if (seconds === undefined) return yield* invalid("Say how many seconds the film has.");
      if (Math.ceil(width / 16) * Math.ceil(height / 16) > MAX_BLOCKS) {
        return yield* invalid("A film has at most as many pixels as 1920x1080.");
      }
      const shown = { from: input.from ?? 0, to: input.to ?? seconds };
      if ((input.from !== undefined || input.to !== undefined) && !preview) {
        return yield* invalid("from and to only go with preview: true. A film is made whole.");
      }
      if (shown.from >= shown.to || shown.to > seconds) {
        return yield* invalid("from must come before to, and both must lie inside the film.");
      }
      const source = yield* pageSource(input);
      const htmlRender = yield* HtmlRender.HtmlRender;
      const film = yield* htmlRender
        .film({ ...source, threadId: thread.threadId, width, height, seconds, shown, preview })
        .pipe(Effect.mapError(toFailure));
      const next =
        film.file === undefined
          ? "Look at every picture of the sheet as a stranger, fix the page, and preview again until nothing is left to fix. Then call without preview for the film."
          : `The film is ready: a silent mp4, ${width}x${height}, ${seconds} s. It goes into your reply with this line: ${imageEmbed(film.file.path)} For a project, copy the file there under a clear name.`;
      return {
        ...film.file,
        message:
          film.problems.length === 0
            ? next
            : `Fix the listed problems first, or know why one is meant. ${next}`,
        ...(film.problems.length === 0 ? {} : { problems: film.problems }),
        // Few, so that the clients still read the file's path out of a long answer. Errors first.
        ...(film.consoleMessages.length === 0
          ? {}
          : {
              consoleMessages: film.consoleMessages
                .toSorted((one, two) => +(two.level === "error") - +(one.level === "error"))
                .slice(0, 4),
            }),
        ...(film.missingImages.length === 0
          ? {}
          : { missingImages: film.missingImages.slice(0, 8) }),
        screenshot: {
          mimeType: "image/jpeg" as const,
          data: film.sheet.jpeg,
          width: film.sheet.width,
          height: film.sheet.height,
        },
      };
    }),
  ),
});
