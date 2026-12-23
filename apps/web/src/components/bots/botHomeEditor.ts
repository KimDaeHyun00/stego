import type { RefObject } from "react";

import type { ComposerPromptEditorHandle } from "../ComposerPromptEditorTiptap";

/** The home's editor while the home is on screen, so "Assign a task" elsewhere can put the caret in it. */
export const botHomeEditorRef: RefObject<ComposerPromptEditorHandle | null> = { current: null };
