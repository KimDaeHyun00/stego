import type { Bot, BotSwarmRoute, EnvironmentId, ModelSelection } from "@stego-dev/contracts";
import { T, useGT } from "gt-react";
import { ChevronRightIcon, PlusIcon, Trash2Icon, WaypointsIcon } from "lucide-react";
import { useState } from "react";

import { useListMotion } from "~/hooks/useListMotion";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Input } from "../ui/input";
import { toastManager } from "../ui/toast";
import { BotModelPicker } from "./BotModelPicker";
import { SettingsRowIcon } from "./BotSettingsRows";

const BOT_SWARM_ROUTE_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/;
const BOT_SWARM_ROUTE_ID_MAX_LENGTH = 64;
const BOT_SWARM_ROUTE_LABEL_MAX_LENGTH = 80;
const BOT_SWARM_ROUTE_DESCRIPTION_MAX_LENGTH = 240;
const BOT_SWARM_ROUTES_MAX_COUNT = 16;

function deriveSwarmRouteId(label: string, existingIds?: ReadonlySet<string>): string {
  const trimmed = label.trim();
  if (trimmed.length === 0) return "";
  const slug = trimmed
    .toLowerCase()
    .replace(/[^a-z0-9_.:-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/-+$/, "")
    .slice(0, BOT_SWARM_ROUTE_ID_MAX_LENGTH);
  if (slug.length > 0) {
    if (!existingIds || !existingIds.has(slug)) return slug;
    for (let suffix = 2; suffix <= BOT_SWARM_ROUTES_MAX_COUNT + 16; suffix += 1) {
      const suffixText = `-${suffix}`;
      const candidate = `${slug.slice(0, BOT_SWARM_ROUTE_ID_MAX_LENGTH - suffixText.length)}${suffixText}`;
      if (!existingIds.has(candidate)) return candidate;
    }
    return slug;
  }
  for (let index = 1; index <= BOT_SWARM_ROUTES_MAX_COUNT + 16; index += 1) {
    const candidate = `route-${index}`;
    if (!existingIds || !existingIds.has(candidate)) return candidate;
  }
  return "route-1";
}

/** Where a master may send jobs besides its own model: a name, what it is for, and who runs it. */
export function BotWorkerRoutes({
  environmentId,
  bot,
  editable,
  saving,
  onSaveRoutes,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: Bot;
  readonly editable: boolean;
  readonly saving: boolean;
  readonly onSaveRoutes: (routes: ReadonlyArray<BotSwarmRoute>) => Promise<boolean>;
}) {
  const gt = useGT();
  const routes = bot.swarmRoutes ?? [];
  const existingIds = new Set(routes.map((route) => route.id));
  const atLimit = routes.length >= BOT_SWARM_ROUTES_MAX_COUNT;

  const [adding, setAdding] = useState(false);
  const [labelDraft, setLabelDraft] = useState("");
  const [idDraft, setIdDraft] = useState("");
  const [idEdited, setIdEdited] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [descriptionDraft, setDescriptionDraft] = useState("");
  const [modelDraft, setModelDraft] = useState<ModelSelection | null>(null);
  const [submitAttempted, setSubmitAttempted] = useState(false);

  const attachListMotion = useListMotion(routes.map((route) => route.id).join());

  const resetForm = () => {
    setAdding(false);
    setLabelDraft("");
    setIdDraft("");
    setIdEdited(false);
    setAdvancedOpen(false);
    setDescriptionDraft("");
    setModelDraft(null);
    setSubmitAttempted(false);
  };

  const trimmedLabel = labelDraft.trim();
  const trimmedId = idDraft.trim();
  const trimmedDescription = descriptionDraft.trim();

  const labelError = submitAttempted && trimmedLabel.length === 0 ? gt`Enter a route name.` : null;
  const idError =
    trimmedId.length === 0
      ? submitAttempted
        ? gt`Enter a route ID.`
        : null
      : !BOT_SWARM_ROUTE_ID_PATTERN.test(trimmedId)
        ? gt`Route ID must start with a letter or number and use only letters, numbers, ".", "_", ":", or "-".`
        : existingIds.has(trimmedId)
          ? gt`A route with ID "${{ id: trimmedId }}" already exists.`
          : null;
  const modelError =
    submitAttempted && modelDraft === null
      ? gt`Choose a model, account pool, or fallback chain for this route.`
      : null;

  const submitRoute = async () => {
    if (!editable || saving || atLimit) return;
    const hasIdProblem =
      trimmedId.length === 0 ||
      !BOT_SWARM_ROUTE_ID_PATTERN.test(trimmedId) ||
      existingIds.has(trimmedId);
    if (trimmedLabel.length === 0 || hasIdProblem || modelDraft === null) {
      setSubmitAttempted(true);
      if (hasIdProblem && trimmedLabel.length > 0) setAdvancedOpen(true);
      return;
    }
    const nextRoute: BotSwarmRoute = {
      id: trimmedId,
      label: trimmedLabel,
      ...(trimmedDescription.length > 0 ? { description: trimmedDescription } : {}),
      modelSelection: modelDraft,
    };
    const saved = await onSaveRoutes([...routes, nextRoute]);
    if (saved) resetForm();
  };

  const updateRouteModel = async (routeId: string, selection: ModelSelection | null) => {
    if (!editable || saving) return;
    if (selection === null) {
      toastManager.add({
        type: "warning",
        title: gt`Each worker route needs a model or pool.`,
      });
      return;
    }
    const nextRoutes = routes.map((route) =>
      route.id === routeId ? { ...route, modelSelection: selection } : route,
    );
    await onSaveRoutes(nextRoutes);
  };

  const removeRoute = async (routeId: string) => {
    if (!editable || saving) return;
    const nextRoutes = routes.filter((route) => route.id !== routeId);
    await onSaveRoutes(nextRoutes);
  };

  return (
    <div className="scrollbar-gutter-both flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-4">
      <p className="text-xs leading-5 text-pretty text-muted-foreground">
        <T>
          Lets the master planner assign jobs to different models, account pools, or fallback
          chains. Active teammate bots in the same project with a model selection are also included
          automatically.
        </T>
      </p>
      {routes.length === 0 ? null : (
        <ul ref={attachListMotion} className="relative flex flex-col gap-2">
          {routes.map((route) => (
            <li
              key={route.id}
              data-swarm-route-id={route.id}
              className="flex min-w-0 list-none flex-col gap-2.5 glass-panel rounded-xl px-3 py-3"
            >
              <div className="flex min-w-0 items-start gap-3">
                <SettingsRowIcon>
                  <WaypointsIcon />
                </SettingsRowIcon>
                <div className="flex min-w-0 flex-1 flex-col">
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <span className="min-w-0 text-sm font-medium wrap-anywhere text-foreground">
                      {route.label}
                    </span>
                    <span className="font-mono text-2xs break-all text-muted-foreground">
                      {route.id}
                    </span>
                  </div>
                  {route.description !== undefined ? (
                    <p className="text-xs leading-4.5 wrap-anywhere text-muted-foreground">
                      {route.description}
                    </p>
                  ) : null}
                </div>
                <Button
                  type="button"
                  variant="ghost-destructive"
                  size="icon-xs"
                  aria-label={gt`Remove route ${{ label: route.label }}`}
                  disabled={!editable || saving}
                  onClick={() => void removeRoute(route.id)}
                  className="shrink-0"
                >
                  <Trash2Icon aria-hidden />
                </Button>
              </div>
              <div className="flex min-w-0 items-center ps-11">
                <BotModelPicker
                  framed
                  environmentId={environmentId}
                  projectId={bot.projectId}
                  value={route.modelSelection}
                  disabled={!editable || saving}
                  onChange={(selection) => void updateRouteModel(route.id, selection)}
                />
              </div>
            </li>
          ))}
        </ul>
      )}
      {adding ? (
        <form
          aria-label={gt`Add worker route`}
          className="flex min-w-0 flex-col gap-3 rounded-xl border border-bot/40 bg-card/40 px-3 py-3 transition-[opacity,translate] duration-350 ease-drawer starting:-translate-y-2 starting:opacity-0 motion-reduce:transition-none"
          onSubmit={(event) => {
            event.preventDefault();
            void submitRoute();
          }}
        >
          <div className="min-w-0">
            <label
              htmlFor="bot-swarm-route-label"
              className="mb-1 block text-xs font-medium text-secondary-label"
            >
              <T>Route name</T>
            </label>
            <Input
              id="bot-swarm-route-label"
              size="compact"
              dir="auto"
              maxLength={BOT_SWARM_ROUTE_LABEL_MAX_LENGTH}
              placeholder={gt`Deep architecture`}
              value={labelDraft}
              disabled={!editable || saving}
              aria-invalid={labelError !== null ? true : undefined}
              onChange={(event) => {
                const nextLabel = event.currentTarget.value;
                setLabelDraft(nextLabel);
                if (!idEdited) {
                  setIdDraft(deriveSwarmRouteId(nextLabel, existingIds));
                }
              }}
            />
            {labelError !== null ? (
              <p role="alert" className="mt-1 text-xs break-words text-error-foreground">
                {labelError}
              </p>
            ) : null}
          </div>
          <div className="min-w-0">
            <label
              htmlFor="bot-swarm-route-description"
              className="mb-1 block text-xs font-medium text-secondary-label"
            >
              <T>Description (optional)</T>
            </label>
            <Input
              id="bot-swarm-route-description"
              size="compact"
              dir="auto"
              maxLength={BOT_SWARM_ROUTE_DESCRIPTION_MAX_LENGTH}
              placeholder={gt`Complex refactoring and design`}
              value={descriptionDraft}
              disabled={!editable || saving}
              onChange={(event) => setDescriptionDraft(event.currentTarget.value)}
            />
          </div>
          <div className="min-w-0">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">
                <T>Model or pool</T>
              </span>
              <span className="flex min-w-0 max-w-full items-center">
                <BotModelPicker
                  framed
                  environmentId={environmentId}
                  projectId={bot.projectId}
                  value={modelDraft}
                  disabled={!editable || saving}
                  onChange={(selection) => {
                    setModelDraft(selection);
                    if (selection !== null) setSubmitAttempted(false);
                  }}
                />
              </span>
            </div>
            {modelError !== null ? (
              <p role="alert" className="mt-1 text-xs break-words text-error-foreground">
                {modelError}
              </p>
            ) : modelDraft === null ? (
              <p className="mt-1 text-xs break-words text-muted-foreground">
                <T>Choose a model, account pool, or fallback chain for this route.</T>
              </p>
            ) : null}
          </div>
          <div className="min-w-0 border-t border-border/60 pt-2">
            <Collapsible
              open={advancedOpen || (idError !== null && trimmedLabel.length > 0)}
              onOpenChange={setAdvancedOpen}
            >
              <CollapsibleTrigger className="group flex w-full items-center gap-1.5 rounded-md py-1 text-left text-xs font-medium text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
                <ChevronRightIcon
                  aria-hidden
                  className="size-3.5 shrink-0 transition-transform duration-150 group-data-panel-open:rotate-90 motion-reduce:transition-none"
                />
                <T>Advanced settings</T>
              </CollapsibleTrigger>
              <CollapsiblePanel>
                <div className="pt-2">
                  <label
                    htmlFor="bot-swarm-route-id"
                    className="mb-1 block text-xs font-medium text-secondary-label"
                  >
                    <T>Route ID</T>
                  </label>
                  <Input
                    id="bot-swarm-route-id"
                    size="compact"
                    font="mono"
                    maxLength={BOT_SWARM_ROUTE_ID_MAX_LENGTH}
                    placeholder={gt`deep-architecture`}
                    value={idDraft}
                    disabled={!editable || saving}
                    aria-invalid={idError !== null ? true : undefined}
                    onChange={(event) => {
                      setIdEdited(true);
                      setIdDraft(event.currentTarget.value);
                    }}
                  />
                  <p className="mt-1 text-xs break-words text-muted-foreground">
                    <T>
                      Internal identifier used in settings. Generated automatically from the name.
                    </T>
                  </p>
                  {idError !== null ? (
                    <p role="alert" className="mt-1 text-xs break-words text-error-foreground">
                      {idError}
                    </p>
                  ) : null}
                </div>
              </CollapsiblePanel>
            </Collapsible>
          </div>
          <div className="flex items-center justify-end gap-2 pt-0.5">
            <Button type="button" variant="outline" size="xs" disabled={saving} onClick={resetForm}>
              <T>Cancel</T>
            </Button>
            <Button type="submit" size="xs" disabled={!editable || saving}>
              <T>Save route</T>
            </Button>
          </div>
        </form>
      ) : atLimit ? (
        <p className="text-xs text-muted-foreground">
          <T>Up to 16 routes can be configured.</T>
        </p>
      ) : (
        <Button
          type="button"
          variant="outline"
          disabled={!editable || saving}
          onClick={() => setAdding(true)}
        >
          <PlusIcon aria-hidden />
          <T>Add route</T>
        </Button>
      )}
    </div>
  );
}
