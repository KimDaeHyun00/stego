import { T, useGT } from "gt-react";
import { useState } from "react";
import type { ProviderAuthMethod } from "@stego-dev/contracts";
import { ChoiceCardMark, ChoiceCardText, RadioCard, RadioCards } from "../ui/choice-card";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  DialogPanel,
} from "../ui/dialog";
import { Button } from "../ui/button";
import { ChatGptConnectionButton } from "./ChatGptConnectionButton";

export function ChatGptAccountPicker({
  open,
  methods,
  onClose,
  onSelect,
  onRemove,
  disabled,
  canRemove,
  error,
}: {
  open: boolean;
  methods: readonly ProviderAuthMethod[];
  onClose: () => void;
  onSelect: (methodId: string) => void;
  onRemove: (methodId: string) => void;
  disabled: boolean;
  canRemove: boolean;
  error: string | null;
}) {
  const gt = useGT();
  const profiles = methods.filter((method) => method.id.startsWith("chatgpt-profile:"));
  const [selection, setSelection] = useState<string | null>(null);
  const selectedMethodId =
    selection === "chatgpt-change-account"
      ? selection
      : (profiles.find((profile) => profile.id === selection)?.id ??
        profiles[0]?.id ??
        "chatgpt-change-account");
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!value) onClose();
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            <T>Reconnect ChatGPT</T>
          </DialogTitle>
          <DialogDescription>
            <T>On OpenAI, sign in with the account you choose here.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <RadioCards
            aria-label={gt`ChatGPT account to connect`}
            disabled={disabled}
            value={selectedMethodId}
            onValueChange={(value) => setSelection(value)}
          >
            {profiles.map((profile) => (
              <RadioCard key={profile.id} value={profile.id}>
                <ChoiceCardText title={profile.name} />
                <ChoiceCardMark />
              </RadioCard>
            ))}
            <RadioCard value="chatgpt-change-account">
              <ChoiceCardText title={<T>Use a different account</T>} />
              <ChoiceCardMark />
            </RadioCard>
          </RadioCards>
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
        </DialogPanel>
        <DialogFooter>
          {profiles.find((profile) => profile.id === selectedMethodId)?.canRemove ? (
            <Button
              variant="ghost"
              disabled={disabled || !canRemove}
              onClick={() => onRemove(selectedMethodId)}
            >
              <T>Remove connection</T>
            </Button>
          ) : null}
          <ChatGptConnectionButton disabled={disabled} onClick={() => onSelect(selectedMethodId)} />
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
