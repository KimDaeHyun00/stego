import { useAtomValue } from "@effect/atom-react";
import {
  NO_WORK_RULE_GRANTS,
  WORK_RULE_TEXT_MAX_LENGTH,
  type EnvironmentId,
  type ProjectId,
  type WorkRule,
} from "@stego-dev/contracts";
import { readWorkRuleAsks, workPreferenceCatalog } from "@stego-dev/shared/workPreferences";
import { T, useMessages } from "gt-react";
import { useId, useState } from "react";

import { formatEnvironmentQueryError } from "~/state/query";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Label } from "../ui/label";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { WorkRuleGrantFields, WorkRuleScopeFields } from "./WorkRuleFields";
import { withWords, type WorkRuleDraft } from "./workRules.logic";

/** A rule to write or to change, with everything it may do. */
export function WorkRuleDialog({
  environmentId,
  rule,
  projectId,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  /** Null for a new one. */
  readonly rule: WorkRule | null;
  /** Where a new one holds to start with; null for everywhere. */
  readonly projectId: ProjectId | null;
  readonly onClose: () => void;
}) {
  const m = useMessages();
  const id = useId();
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const create = useAtomCommand(serverEnvironment.createWorkRule, { reportFailure: false });
  const update = useAtomCommand(serverEnvironment.updateWorkRule, { reportFailure: false });
  const [draft, setDraft] = useState<WorkRuleDraft>(
    () =>
      rule ?? {
        text: "",
        scope: { projectId, code: true, bots: true },
        grants: NO_WORK_RULE_GRANTS,
      },
  );
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const catalog = workPreferenceCatalog(providers);
  const asks = readWorkRuleAsks(draft.text, catalog);
  const text = draft.text.trim();

  const save = async () => {
    setSaving(true);
    const { grants, scope } = draft;
    const result =
      rule === null
        ? await create({ environmentId, input: { text, scope, grants } })
        : await update({ environmentId, input: { id: rule.id, text, scope, grants } });
    if (result._tag === "Success") {
      onClose();
      return;
    }
    setSaving(false);
    setProblem(formatEnvironmentQueryError(result.cause, m));
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogPopup className="max-w-lg">
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <DialogHeader>
            <DialogTitle>{rule === null ? <T>New rule</T> : <T>Edit rule</T>}</DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-5">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${id}-text`}>
                  <T>What should hold from now on?</T>
                </Label>
                <Textarea
                  id={`${id}-text`}
                  rows={3}
                  value={draft.text}
                  maxLength={WORK_RULE_TEXT_MAX_LENGTH}
                  aria-describedby={`${id}-hint`}
                  onChange={(event) => setDraft(withWords(draft, event.target.value, catalog))}
                />
                <p id={`${id}-hint`} className="text-xs leading-5 text-muted-foreground">
                  <T>Name a skill in it to allow that skill below.</T>
                </p>
              </div>
              <fieldset className="flex min-w-0 flex-col gap-2">
                <legend className="mb-2 text-sm font-medium text-foreground">
                  <T>Where it holds</T>
                </legend>
                <WorkRuleScopeFields
                  environmentId={environmentId}
                  scope={draft.scope}
                  disabled={saving}
                  onChange={(scope) => setDraft({ ...draft, scope })}
                />
              </fieldset>
              <fieldset className="flex min-w-0 flex-col">
                <legend className="mb-2 text-sm font-medium text-foreground">
                  <T>What it may do</T>
                </legend>
                <WorkRuleGrantFields
                  every
                  environmentId={environmentId}
                  text={draft.text}
                  scope={draft.scope}
                  grants={draft.grants}
                  asks={asks}
                  popupSide="bottom"
                  disabled={saving}
                  onChange={(grants) => setDraft({ ...draft, grants })}
                />
              </fieldset>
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
            <Button type="submit" disabled={saving || text === ""}>
              {saving ? <Spinner size="sm" /> : null}
              {rule === null ? <T>Add rule</T> : <T>Save rule</T>}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
