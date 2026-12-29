import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ListChecksIcon, SearchIcon } from "lucide-react";
import { useId, useState } from "react";

import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { useDebouncedValue } from "~/state/queries";
import { AppRouteModal, AppRouteModalBack, AppRouteModalClose } from "../AppRouteModal";
import { SegmentedTabs } from "../Segmented";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { ScrollArea } from "../ui/scroll-area";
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
  const { tab, environments, chosen, show } = useWorkRecordAddress();
  const [query, setQuery] = useState("");
  const settledQuery = useDebouncedValue(query.trim(), 200);
  // Clearing the search is not something to wait for.
  const search = query.trim() === "" ? "" : settledQuery;
  const clearSearch = () => setQuery("");
  return (
    <AppRouteModal
      label={gt`Work record`}
      size="medium"
      onEscape={() => {
        if (query === "") return false;
        setQuery("");
        return true;
      }}
    >
      <header className="flex h-12 shrink-0 items-center gap-3 border-b ps-5 pe-2">
        <AppRouteModalBack />
        <WorkspaceBreadcrumb ariaLabel={gt`Work record breadcrumb`}>
          <WorkspaceBreadcrumbItem current>
            <T>Work record</T>
          </WorkspaceBreadcrumbItem>
        </WorkspaceBreadcrumb>
        <div className="ms-auto flex min-w-0 items-center gap-1.5">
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
              render={<Link to="/settings/work-rules" search={{ machine: chosen.environmentId }} />}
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
            <T>Connect a machine that runs a current version of Stego to see what you asked for.</T>
          }
          action={
            <Button size="sm" variant="outline" render={<Link to="/settings/connections" />}>
              <T>Open connections</T>
            </Button>
          }
        />
      ) : (
        <div
          {...workspaceAreaProps("work-record", 1)}
          className="@container flex min-h-0 flex-1 flex-col outline-hidden"
        >
          <div className="flex shrink-0 flex-col gap-3 px-5 pt-4 pb-3 @2xl:flex-row @2xl:items-center @2xl:justify-between">
            <SegmentedTabs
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
            <InputGroup className="min-w-0 @2xl:w-72">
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
          <ScrollArea
            key={`${tab}:${chosen.environmentId}`}
            scrollFade
            observeContent
            className="min-h-0 flex-1"
          >
            <div
              id={`${idPrefix}-${tab}-panel`}
              role="tabpanel"
              aria-labelledby={`${idPrefix}-${tab}-tab`}
              className="flex min-w-0 flex-col px-5 pt-1 pb-10"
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
                />
              )}
            </div>
          </ScrollArea>
        </div>
      )}
    </AppRouteModal>
  );
}
