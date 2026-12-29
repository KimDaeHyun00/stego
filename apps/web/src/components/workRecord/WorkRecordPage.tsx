import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ListChecksIcon, SearchIcon } from "lucide-react";
import { useId, useRef, useState } from "react";

import { cn } from "~/lib/utils";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { useDebouncedValue } from "~/state/queries";
import { AppRouteModal, AppRouteModalBack, AppRouteModalClose } from "../AppRouteModal";
import { SegmentedTabs } from "../Segmented";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { useWorkRecordAddress } from "./useWorkRecordEnvironment";
import { WorkChecklist } from "./WorkChecklist";
import { WorkLinkList } from "./WorkLinkList";
import { WorkRecordEmpty } from "./WorkRecordParts";

const SEARCH_MAX_LENGTH = 200;

/** Everything the user asked for and every link they gave, over the page they came from. */
export function WorkRecordPage() {
  const gt = useGT();
  const idPrefix = useId();
  const backRef = useRef<HTMLButtonElement>(null);
  const { tab, item, environments, chosen, show } = useWorkRecordAddress();
  const [query, setQuery] = useState("");
  const settledQuery = useDebouncedValue(query.trim(), 200);
  // Clearing the search is not something to wait for.
  const search = query.trim() === "" ? "" : settledQuery;
  const clearSearch = () => setQuery("");
  return (
    <AppRouteModal
      label={gt`Work record`}
      onEscape={() => {
        // The way back is on screen only where an open entry covers the list.
        if ((backRef.current?.getClientRects().length ?? 0) > 0) {
          show({});
          return true;
        }
        if (query === "") return false;
        setQuery("");
        return true;
      }}
    >
      <div
        {...(chosen === undefined ? {} : workspaceAreaProps("work-record", 1))}
        className="@container flex min-h-0 flex-1 flex-col outline-hidden"
      >
        <header className="flex min-h-12 shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b py-2 ps-5 pe-2">
          <AppRouteModalBack />
          <WorkspaceBreadcrumb ariaLabel={gt`Work record breadcrumb`}>
            <WorkspaceBreadcrumbItem current>
              <T>Work record</T>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
          {chosen === undefined ? null : (
            <>
              <SegmentedTabs
                size="sm"
                label={gt`Work record sections`}
                idPrefix={idPrefix}
                value={tab}
                onChange={(next) => show({ tab: next })}
                tabs={[
                  { value: "checklist", label: gt`Checklist` },
                  {
                    value: "links",
                    label: gt({ context: "links the user shared with agents" })`Links`,
                  },
                ]}
              />
              <div className="order-last min-w-0 basis-full pe-3 @3xl:order-none @3xl:ms-auto @3xl:basis-72 @3xl:pe-0">
                <InputGroup>
                  <InputGroupAddon>
                    <SearchIcon aria-hidden />
                  </InputGroupAddon>
                  <InputGroupInput
                    type="search"
                    value={query}
                    maxLength={SEARCH_MAX_LENGTH}
                    aria-label={tab === "links" ? gt`Search links` : gt`Search the checklist`}
                    placeholder={tab === "links" ? gt`Search links` : gt`Search what you asked`}
                    onChange={(event) => setQuery(event.target.value)}
                  />
                </InputGroup>
              </div>
            </>
          )}
          <div
            className={cn(
              "ms-auto flex min-w-0 items-center gap-1.5",
              chosen !== undefined && "@3xl:ms-0",
            )}
          >
            {chosen === undefined || environments.length < 2 ? null : (
              <Select
                value={chosen.environmentId}
                onValueChange={(next) => {
                  if (next !== null) show({ environment: next });
                }}
              >
                <SelectTrigger
                  size="compact"
                  variant="ghost"
                  aria-label={gt`Machine`}
                  className="max-w-40 min-w-0"
                >
                  <SelectValue>{chosen.label}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false} matchTriggerWidth={false}>
                  {environments.map(({ environmentId, label }) => (
                    <SelectItem key={environmentId} value={environmentId}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            )}
            {chosen === undefined ? null : (
              <Button
                size="compact"
                variant="outline"
                render={
                  <Link to="/settings/work-rules" search={{ machine: chosen.environmentId }} />
                }
              >
                <T>Work rules</T>
              </Button>
            )}
            <AppRouteModalClose />
          </div>
        </header>
        {chosen === undefined ? (
          <WorkRecordEmpty
            icon={<ListChecksIcon aria-hidden />}
            title={<T>Nothing to show from this machine</T>}
            description={
              <T>
                Connect a machine that runs a current version of Stego to see what you asked for.
              </T>
            }
            action={
              <Button size="sm" variant="outline" render={<Link to="/settings/connections" />}>
                <T>Open connections</T>
              </Button>
            }
          />
        ) : (
          <div
            key={`${tab}:${chosen.environmentId}`}
            id={`${idPrefix}-${tab}-panel`}
            role="tabpanel"
            aria-labelledby={`${idPrefix}-${tab}-tab`}
            className="flex min-h-0 flex-1 flex-col"
          >
            {tab === "links" ? (
              <WorkLinkList
                environmentId={chosen.environmentId}
                search={search}
                onClearSearch={clearSearch}
              />
            ) : (
              <WorkChecklist
                environmentId={chosen.environmentId}
                search={search}
                onClearSearch={clearSearch}
                openId={item}
                backRef={backRef}
                onOpen={(id) => show({ item: id })}
              />
            )}
          </div>
        )}
      </div>
    </AppRouteModal>
  );
}
