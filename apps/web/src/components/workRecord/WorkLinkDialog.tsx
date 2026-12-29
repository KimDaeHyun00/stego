import {
  WORK_LINK_ABOUT_MAX_LENGTH,
  WORK_LINK_NAME_MAX_LENGTH,
  WorkLinkKind,
  type WorkLink,
  type WorkLinksUpdateInput,
} from "@stego-dev/contracts";
import { T, useGT, useMessages } from "gt-react";
import { useId, useState } from "react";

import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { shortAddress, WORK_LINK_KIND_LABELS } from "./workRecord.logic";

/** The user's own name, words and kind for a link. They stay when it is shared again. */
export function WorkLinkDialog({
  link,
  onSave,
  onClose,
}: {
  readonly link: WorkLink;
  /** Answers with what went wrong, or null. */
  readonly onSave: (input: WorkLinksUpdateInput) => Promise<string | null>;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();
  const [name, setName] = useState(link.name);
  const [about, setAbout] = useState(link.about ?? "");
  const [kind, setKind] = useState(link.kind);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const save = async () => {
    setSaving(true);
    const failure = await onSave({
      id: link.id,
      ...(name.trim() === link.name ? {} : { name: name.trim() }),
      ...(about.trim() === (link.about ?? "") ? {} : { about: about.trim() }),
      ...(kind === link.kind ? {} : { kind }),
    });
    if (failure === null) {
      onClose();
      return;
    }
    setSaving(false);
    setProblem(failure);
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogPopup className="max-w-md">
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              <T>Edit link</T>
            </DialogTitle>
            <DialogDescription>
              <span className="wrap-anywhere">{shortAddress(link.url)}</span>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-4">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${id}-name`}>
                  <T context="what a link is called">Name</T>
                </Label>
                <Input
                  id={`${id}-name`}
                  value={name}
                  maxLength={WORK_LINK_NAME_MAX_LENGTH}
                  autoComplete="off"
                  onChange={(event) => setName(event.target.value)}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${id}-about`}>
                  <T>What it is for</T>
                </Label>
                <Textarea
                  id={`${id}-about`}
                  value={about}
                  rows={3}
                  maxLength={WORK_LINK_ABOUT_MAX_LENGTH}
                  onChange={(event) => setAbout(event.target.value)}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label id={`${id}-kind`}>
                  <T>Kind of link</T>
                </Label>
                <Select
                  value={kind}
                  onValueChange={(next) => {
                    if (next !== null) setKind(next);
                  }}
                >
                  <SelectTrigger aria-labelledby={`${id}-kind`}>
                    <SelectValue>{m(WORK_LINK_KIND_LABELS[kind])}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup alignItemWithTrigger={false}>
                    {WorkLinkKind.literals.map((value) => (
                      <SelectItem key={value} value={value}>
                        {m(WORK_LINK_KIND_LABELS[value])}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
              {problem === null ? null : (
                <p role="alert" className="text-xs leading-5 text-error-foreground">
                  {problem}
                </p>
              )}
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button variant="outline" disabled={saving} onClick={onClose}>
              <T>Cancel</T>
            </Button>
            <Button
              type="submit"
              disabled={saving || name.trim() === ""}
              aria-label={gt`Save link`}
            >
              {saving ? <Spinner size="sm" /> : null}
              <T>Save</T>
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
