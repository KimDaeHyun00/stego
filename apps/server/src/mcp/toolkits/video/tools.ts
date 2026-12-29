import { OrchestratorMcpFailure } from "@stego-dev/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as HtmlRender from "../../../htmlRender/HtmlRender.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const Side = Schema.Int.check(
  Schema.isBetween({ minimum: 240, maximum: 1_920 }),
  Schema.isMultipleOf(2),
);
const Second = Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 120 }));

export const VideoRenderTool = Tool.make("video_render", {
  description:
    "Make a video: film an HTML page you write as a silent mp4 the reply plays. Launch or product film, reel, explainer, animated numbers or title, never real people or places. Call it with no arguments first: it returns how to write the page and check the film. Then preview: true until sheet and checks are clean, then without preview for the file. Runs on this computer, about 2 seconds per film second.",
  parameters: Schema.Struct({
    path: Schema.optional(Schema.String.annotate({ description: "Absolute .html file path." })),
    html: Schema.optional(
      Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512_000)).annotate({
        description: "Inline HTML instead of path.",
      }),
    ),
    seconds: Schema.optional(
      Schema.Finite.check(Schema.isBetween({ minimum: 1, maximum: 120 })).annotate({
        description: "Length of the film.",
      }),
    ),
    width: Schema.optional(Side.annotate({ description: "Default 1920. 1080 for vertical." })),
    height: Schema.optional(Side.annotate({ description: "Default 1080. 1920 for vertical." })),
    preview: Schema.optional(
      Schema.Boolean.annotate({ description: "Only the sheet and the checks, no file." }),
    ),
    from: Schema.optional(
      Second.annotate({ description: "With preview: the sheet shows only the part from here…" }),
    ),
    to: Schema.optional(Second.annotate({ description: "…to here." })),
  }),
  success: Schema.Struct({
    id: Schema.optional(Schema.String),
    path: Schema.optional(Schema.String),
    message: Schema.String,
    problems: Schema.optional(Schema.Array(Schema.String)),
    consoleMessages: Schema.optional(
      Schema.Array(Schema.Struct({ level: Schema.String, text: Schema.String })),
    ),
    missingImages: Schema.optional(Schema.Array(Schema.String)),
    screenshot: Schema.optional(
      Schema.Struct({
        mimeType: Schema.Literal("image/jpeg"),
        data: Schema.String,
        width: Schema.Int,
        height: Schema.Int,
      }),
    ),
  }),
  failure: OrchestratorMcpFailure,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    HtmlRender.HtmlRender,
  ],
})
  .annotate(Tool.Title, "Make a video")
  // Like html_render it changes only the caller's thread, not its workspace.
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const VideoToolkit = Toolkit.make(VideoRenderTool);
