import type { Bot, EnvironmentId } from "@stego-dev/contracts";
import { T, useGT } from "gt-react";
import { useState, type ReactNode } from "react";

import type { BotHireRequest } from "~/state/bots";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { DotMatrix } from "../DotMatrix";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { reportBotActionFailure } from "./BotDetailHeader";
import { arriveClassName } from "./BotMessage";
import { BotModelName } from "./BotModelName";
import { useBotProjectName } from "./useBotProjectName";

function Field({ label, children }: { readonly label: ReactNode; readonly children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="line-clamp-4 min-w-0 wrap-anywhere text-foreground">{children}</dd>
    </>
  );
}

/**
 * A bot asks its owner for one more. Either answer goes back to it in the owner's language, so it
 * goes on with the work. What it lists follows Paperclip's HireAgentPayload (MIT).
 */
export function BotHireCard({
  environmentId,
  request,
  bot,
  canDecide,
}: {
  readonly environmentId: EnvironmentId;
  readonly request: BotHireRequest;
  /** The one that asks. */
  readonly bot: Bot;
  readonly canDecide: boolean;
}) {
  const gt = useGT();
  const projectName = useBotProjectName(environmentId);
  const add = useAtomCommand(serverEnvironment.startBotSuggestion, {
    label: "bot hire approve",
    reportFailure: false,
  });
  const refuse = useAtomCommand(serverEnvironment.dismissBotSuggestion, {
    label: "bot hire refuse",
    reportFailure: false,
  });
  const [deciding, setDeciding] = useState<"add" | "refuse" | null>(null);
  const { hire, id, why } = request;

  // A decision that went through keeps the card busy until the request leaves the list.
  const decide = async (decision: "add" | "refuse") => {
    setDeciding(decision);
    const result =
      decision === "add"
        ? await add({
            environmentId,
            input: {
              id,
              message: gt`Yes, add ${{ bot: hire.name }}. Go on with the work it is for.`,
            },
          })
        : await refuse({
            environmentId,
            input: { id, message: gt`Not now. Go on without ${{ bot: hire.name }}.` },
          });
    if (result._tag === "Success") return;
    setDeciding(null);
    reportBotActionFailure(
      result,
      decision === "add" ? gt`Could not add the bot.` : gt`Could not turn down the bot.`,
    );
  };

  const heading = gt`${{ bot: bot.name }} wants to add ${{ name: hire.name }}`;
  return (
    <section
      aria-label={heading}
      className={`w-full min-w-0 shrink-0 glass-panel rounded-xl px-3.5 py-3 starting:translate-y-2 ${arriveClassName}`}
    >
      <h3 className="flex min-w-0 items-center gap-2 text-xs font-medium text-foreground">
        <DotMatrix mark="approve" />
        <span className="min-w-0 wrap-anywhere">{heading}</span>
      </h3>
      <dl className="mt-2.5 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs leading-5">
        <Field label={<T>Project</T>}>{projectName(hire.projectId)}</Field>
        <Field label={<T context="the model and account a bot runs on">AI</T>}>
          <BotModelName selection={hire.modelSelection} environmentId={environmentId} />
        </Field>
        <Field label={<T context="what a new bot is for">Job</T>}>{hire.purpose}</Field>
        <Field label={<T context="why a bot asks for something">Why</T>}>{why}</Field>
      </dl>
      <div className="mt-2.5 flex items-center justify-end gap-1.5">
        <Button
          size="xs"
          variant="outline"
          disabled={!canDecide || deciding !== null}
          onClick={() => void decide("refuse")}
        >
          {deciding === "refuse" ? <Spinner size="sm" /> : null}
          <T context="refuses a bot that asked for one more bot">Not now</T>
        </Button>
        <Button
          size="xs"
          disabled={!canDecide || deciding !== null}
          onClick={() => void decide("add")}
        >
          {deciding === "add" ? <Spinner size="sm" /> : null}
          <T>Add bot</T>
        </Button>
      </div>
    </section>
  );
}
