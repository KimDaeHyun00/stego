import { OrchestratorMcpFailure } from "@stego-dev/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as ImageGeneration from "../../../imageGeneration/ImageGeneration.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

// Brief and checklist draw on Codex's imagegen skill (Apache-2.0), banana-claude and GPT-Image2-Skill (MIT).
// Blind judges gave its pictures 88 points, the shorter text before it 81: compare real ones before a change.
// shortcut: one call waits for the picture, so a client that gives up sooner (OpenCode 1.x: 60 s)
// loses it. Hand back an id to ask again with once that happens in practice.
export const ImageGenerateTool = Tool.make("image_generate", {
  description:
    "Draw or edit one picture on the user's ChatGPT or Google (Nano Banana) account: photo, illustration, character, texture, background, cover, poster, mockup. Takes about a minute and uses the account's allowance. Pictures that belong together (one character, a series, a product line): draw the first alone, look at it, then the rest with it in referencePaths. Otherwise up to 4 calls at once. With an image tool of your own, call this only for a painter the user names. Write icons, diagrams, charts and UI as SVG or HTML instead.",
  parameters: Schema.Struct({
    prompt: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(8_000)).annotate({
      description:
        "A brief in plain sentences for an artist who sees nothing else. Always: what it is for and who looks at it, the subject and what it is doing, the place, light, materials, colors, mood, and the format (wide, tall, square). Settle what matters and leave the rest to the artist: listing every object, or emptying the scene to be safe, makes a picture stiff. Poster, cover, ad, first picture of a page: one idea that fits only this wish and reads at a glance, not the stock version of its theme. Product or food: the thing itself, large, exact and true, in a setting its buyer knows; nothing clever. Photo: a real photograph with a lens, natural light and honest wear, crumbs or skin, not a glossy render. People: what hands and eyes do, caught in the middle of it, not posing. Words in the picture: each line in quotes, once, with its rank and typeface style; a short line of mood copy is welcome, invented facts (price, date, address, name, award) are not. Behind page text: which part stays calm and even. Character: the fixed traits, repeated every time. Edit: the one change, and what stays. End with what must not appear, such as stray text, logos or a watermark. Say if the background is transparent.",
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
