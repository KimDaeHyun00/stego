import { OrchestratorMcpFailure } from "@stego-dev/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as ImageGeneration from "../../../imageGeneration/ImageGeneration.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

// What a prompt holds and what to check afterwards follows Codex's imagegen skill (Apache-2.0), in our words.
// shortcut: one call waits for the picture, so a client that gives up sooner (OpenCode 1.x: 60 s)
// loses it. Hand back an id to ask again with once that happens in practice.
export const ImageGenerateTool = Tool.make("image_generate", {
  description:
    "Draw or edit one picture on the user's ChatGPT or Google (Nano Banana) account: photo, illustration, character, texture, background, cover, mockup. Takes about a minute and uses the account's allowance. More pictures: one call each, up to 4 at once. With an image tool of your own, call this only for a painter the user names. Write icons, diagrams, charts and UI as SVG or HTML instead.",
  parameters: Schema.Struct({
    prompt: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(8_000)).annotate({
      description:
        "The artist sees only this: scene, subject, style or medium, format (wide, tall, square), framing with room for text on top, light, colors that fit the work, exact words in quotes, what must not appear. Say if the background is transparent. No brands, slogans or extra objects nobody asked for. Edit: the one change, and what stays.",
    }),
    referencePaths: Schema.optional(
      Schema.Array(Schema.String).check(Schema.isMaxLength(5)).annotate({
        description: "Absolute paths of pictures to edit, or to match in style or character.",
      }),
    ),
    painter: Schema.optional(
      Schema.Literals(["chatgpt", "nano-banana"]).annotate({
        description:
          "Only when the user names one. Otherwise ChatGPT draws, or Nano Banana (Gemini) while ChatGPT has no room. Nano Banana makes no transparent background.",
      }),
    ),
  }),
  success: Schema.Struct({
    id: Schema.String,
    path: Schema.String,
    message: Schema.String,
    screenshot: Schema.Struct({
      mimeType: Schema.Literals(["image/png", "image/jpeg"]),
      data: Schema.String,
      width: Schema.Int,
      height: Schema.Int,
    }),
  }),
  failure: OrchestratorMcpFailure,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ImageGeneration.ImageGeneration,
  ],
})
  .annotate(Tool.Title, "Draw a picture")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.onlyWithPictures);

export const ImageToolkit = Toolkit.make(ImageGenerateTool);
