import type { IntentCheckMode } from "@stego-dev/contracts";
import { T, useGT, useMessages } from "gt-react";
import { MessageCircleQuestionIcon } from "lucide-react";
import { use } from "react";

import { HiddenThreadContext } from "../chat/backgroundThread";
import { ComposerControl, ComposerControlIcon } from "../chat/ComposerControl";
import { composerFloatingLayerProps, useComposerMenuProps } from "../chat/composerEventScope";
import { useComposerMenuState } from "../chat/useComposerMenuState";
import {
  Menu,
  MenuItemDetail,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { INTENT_CHECK_MODES, intentCheckMode } from "./intentCheckModes";
import type { ConversationIntentCheck } from "./useIntentCheck";

function IntentCheckChoices({ mode, setMode }: ConversationIntentCheck) {
  const gt = useGT();
  const messages = useMessages();
  return (
    <MenuRadioGroup
      aria-label={gt`Questions before work`}
      value={mode}
      onValueChange={(next: IntentCheckMode) => {
        if (next !== mode) setMode(next);
      }}
    >
      {INTENT_CHECK_MODES.map((option) => (
        <MenuRadioItem key={option.mode} value={option.mode} closeOnClick>
          <span className="flex items-start gap-3 py-0.5">
            <span className="grid min-w-0 flex-1">
              <span className="truncate">{messages(option.label)}</span>
              <span className="text-wrap text-xs leading-4 text-muted-foreground">
                {messages(option.detail)}
              </span>
            </span>
            <MenuRadioItemIndicator className="mt-1" />
          </span>
        </MenuRadioItem>
      ))}
    </MenuRadioGroup>
  );
}

/** The "+" menu's row for how much an agent asks in this conversation before it starts. */
export function IntentCheckSubmenu(check: ConversationIntentCheck) {
  const messages = useMessages();
  return (
    <MenuSub>
      <MenuSubTrigger>
        <MessageCircleQuestionIcon aria-hidden />
        <span className="flex-1">
          <T>Questions before work</T>
        </span>
        <MenuItemDetail>{messages(intentCheckMode(check.mode).label)}</MenuItemDetail>
      </MenuSubTrigger>
      <MenuSubPopup className="w-72" {...composerFloatingLayerProps}>
        <IntentCheckChoices {...check} />
      </MenuSubPopup>
    </MenuSub>
  );
}

/** Stands in the composer while its conversation asks more or less than the machine's setting. */
export function IntentCheckChip({
  check,
  disabled = false,
  focusEditor,
}: {
  readonly check: ConversationIntentCheck;
  readonly disabled?: boolean;
  readonly focusEditor?: (() => void) | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const menuProps = useComposerMenuProps(focusEditor);
  const [open, setOpen] = useComposerMenuState(use(HiddenThreadContext) || disabled);
  const { label, detail } = intentCheckMode(check.mode);
  return (
    <Menu open={open} onOpenChange={setOpen}>
      <SharedTooltipTrigger
        render={
          <MenuTrigger
            render={
              <ComposerControl
                data-intent-check=""
                className="ps-1.5"
                disabled={disabled}
                aria-label={gt`Questions before work: ${{ mode: messages(label) }}`}
              />
            }
          />
        }
        label={messages(detail)}
      >
        <ComposerControlIcon icon={MessageCircleQuestionIcon} className="text-current" />
        {/* The trigger's own name says it where only the icon fits. */}
        <span data-composer-control-label className="@max-[26rem]/composer-surface:hidden">
          {messages(label)}
        </span>
      </SharedTooltipTrigger>
      <MenuPopup side="top" align="start" className="w-72" {...menuProps}>
        <IntentCheckChoices {...check} />
      </MenuPopup>
    </Menu>
  );
}
