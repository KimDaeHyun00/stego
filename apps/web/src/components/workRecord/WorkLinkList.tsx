import { useAtomValue } from "@effect/atom-react";
import {
  WORK_LINKS_PAGE_SIZE,
  WorkLinkKind,
  type EnvironmentId,
  type WorkLink,
  type WorkLinksListResult,
  type WorkLinksUpdateInput,
  type WorkLinkSource,
} from "@stego-dev/contracts";
import { part, plural, T, useGT, useMessages } from "gt-react";
import {
  BookOpenIcon,
  ChevronDownIcon,
  CopyIcon,
  EllipsisIcon,
  EyeIcon,
  EyeOffIcon,
  FileIcon,
  FolderGit2Icon,
  GlobeIcon,
  LinkIcon,
  PackageIcon,
  PaletteIcon,
  PencilIcon,
  PuzzleIcon,
  SearchIcon,
  SquarePlayIcon,
} from "lucide-react";
import { useEffect, useId, useState, type ComponentType, type SVGProps } from "react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useRowMenu } from "~/hooks/useRowMenu";
import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import {
  formatDayAwareTimestamp,
  formatDayHeading,
  formatShortTimestamp,
} from "../../timestampFormat";
import { IssueGlyph } from "../issue/issuePresentation";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { Button, InlineButton } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { ScrollArea } from "../ui/scroll-area";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { toastManager } from "../ui/toast";
import { useOpenWorkSource } from "./useOpenWorkSource";
import { WorkLinkDialog } from "./WorkLinkDialog";
import {
  FilterChip,
  PlaceFilter,
  ShowOlder,
  SourceName,
  WorkRecordEmpty,
  WorkRecordFailure,
  WorkRecordTidying,
  WorkRecordWaiting,
  type WorkPlace,
} from "./WorkRecordParts";
import { linkDays, linkWordsToFind, shortAddress, WORK_LINK_KIND_LABELS } from "./workRecord.logic";

const LIMIT_MAX = 1_000;
const EVERY_KIND = "every";
/** A message with more links than this shows the rest on request. */
const LINKS_OF_MESSAGE = 4;
const TIDYING_REFRESH_MS = 4_000;
/** What a link is beside why it was given. The last column holds the menu. */
const COLUMNS = "@3xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_1.75rem] @3xl:gap-x-8";

const KIND_ICONS: Record<WorkLinkKind, ComponentType<SVGProps<SVGSVGElement>>> = {
  repository: FolderGit2Icon,
  skill: PuzzleIcon,
  docs: BookOpenIcon,
  pull_request: PullRequestGlyph.pullRequest,
  issue: IssueGlyph.issue,
  package: PackageIcon,
  design: PaletteIcon,
  video: SquarePlayIcon,
  file: FileIcon,
  page: GlobeIcon,
};

/** Why it was given: what the note makes of it, or else the user's own words. */
function Reason({ source }: { readonly source: WorkLinkSource }) {
  const gt = useGT();
  if (source.purpose !== undefined) {
    return (
      <span className="line-clamp-3 text-sm/5 wrap-anywhere text-foreground/90">
        {source.purpose}
      </span>
    );
  }
  if (source.excerpt === "") return null;
  return (
    <span className="line-clamp-3 text-sm/5 wrap-anywhere text-foreground/90">
      {gt`“${{ words: source.excerpt }}”`}
    </span>
  );
}

const sameReason = (left: WorkLinkSource, right: WorkLinkSource) =>
  (left.purpose ?? left.excerpt) === (right.purpose ?? right.excerpt);

/** One page the user handed over, however often. Its name opens it. */
function LinkRow({
  link,
  after,
  hidden,
  canEdit,
  nowMs,
  onOpenSource,
  onEdit,
  onHide,
}: {
  readonly link: WorkLink;
  /** The link above it from the same message, which has said where they came from. */
  readonly after: WorkLink | undefined;
  readonly hidden: boolean;
  readonly canEdit: boolean;
  readonly nowMs: number;
  readonly onOpenSource: (link: WorkLink, source: WorkLinkSource) => void;
  readonly onEdit: (link: WorkLink) => void;
  readonly onHide: (link: WorkLink, hidden: boolean) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const earlierId = useId();
  const rowMenu = useRowMenu();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [expanded, setExpanded] = useState(false);
  const { copyToClipboard } = useCopyToClipboard({
    onCopy: () => {
      toastManager.add({ type: "success", title: gt`Link copied` });
    },
  });
  const [latest, ...earlier] = link.sources;
  const Icon = KIND_ICONS[link.kind];
  if (latest === undefined) return null;
  const said = after?.sources[0];
  return (
    <li
      onContextMenu={rowMenu.onContextMenu}
      className={cn(
        "grid min-w-0 grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1.5 rounded-lg px-2.5 py-2.5 transition-colors duration-150 hover:bg-foreground/3 motion-reduce:transition-none",
        COLUMNS,
      )}
    >
      <div className="flex min-w-0 items-start gap-2.5">
        <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-icon-muted" />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h3 className="flex min-w-0 text-sm/5">
            <a
              href={link.url}
              target="_blank"
              rel="noopener noreferrer"
              className="min-w-0 truncate rounded-sm font-medium text-foreground outline-hidden hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              {link.name}
            </a>
          </h3>
          {link.about === null ? null : (
            <p className="line-clamp-2 text-xs/4.5 wrap-anywhere text-foreground/75">
              {link.about}
            </p>
          )}
          <p className="truncate text-xs/4.5 text-muted-foreground">
            <span className="sr-only">{m(WORK_LINK_KIND_LABELS[link.kind])}: </span>
            {shortAddress(link.url)}
          </p>
        </div>
      </div>
      <div className="col-start-1 flex min-w-0 flex-col items-start gap-0.5 ps-6.5 @3xl:col-start-2 @3xl:row-start-1 @3xl:ps-0">
        {said !== undefined && sameReason(said, latest) ? null : <Reason source={latest} />}
        <div className="flex max-w-full min-w-0 flex-wrap items-center gap-x-3 text-xs/4.5 empty:hidden">
          {said !== undefined ? null : (
            <InlineButton
              tone="muted"
              className="max-w-full min-w-0"
              onClick={() => onOpenSource(link, latest)}
            >
              <SourceName source={latest} />
              <time dateTime={latest.givenAt} className="shrink-0 ps-1 tabular-nums">
                {formatShortTimestamp(latest.givenAt, timestampFormat)}
              </time>
            </InlineButton>
          )}
          {earlier.length === 0 ? null : (
            <InlineButton
              tone="muted"
              aria-expanded={expanded}
              aria-controls={earlierId}
              onClick={() => setExpanded(!expanded)}
            >
              {gt`Shared ${{ count: link.sources.length }} times`}
              <ChevronDownIcon
                aria-hidden
                className={cn(
                  "size-3.5 transition-[rotate] duration-200 motion-reduce:transition-none",
                  expanded && "rotate-180",
                )}
              />
            </InlineButton>
          )}
        </div>
        <ul id={earlierId} className="flex w-full min-w-0 flex-col empty:hidden">
          {expanded
            ? earlier.map((source) => (
                <li
                  key={`${source.messageId ?? source.botTaskId ?? source.swarmId}:${source.givenAt}`}
                  className="min-w-0"
                >
                  <button
                    type="button"
                    onClick={() => onOpenSource(link, source)}
                    className="-mx-2 flex w-[calc(100%+1rem)] min-w-0 cursor-pointer flex-col gap-0.5 rounded-md px-2 py-1.5 text-start outline-hidden transition-colors duration-150 hover:bg-foreground/4 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none"
                  >
                    <Reason source={source} />
                    <span className="flex w-full min-w-0 items-center gap-1.5 text-xs/4.5 text-muted-foreground">
                      <SourceName source={source} />
                      <time dateTime={source.givenAt} className="shrink-0 tabular-nums">
                        {formatDayAwareTimestamp(
                          source.givenAt,
                          timestampFormat,
                          nowMs,
                          undefined,
                          m,
                        )}
                      </time>
                    </span>
                  </button>
                </li>
              ))
            : null}
        </ul>
      </div>
      <div className="col-start-2 row-start-1 @3xl:col-start-3">
        <Menu {...rowMenu.menu}>
          <MenuTrigger
            render={
              <Button
                size="icon-sm"
                variant="ghost-muted"
                aria-label={gt`More actions for ${{ link: link.name }}`}
              />
            }
          >
            <EllipsisIcon aria-hidden />
          </MenuTrigger>
          <MenuPopup {...rowMenu.popup}>
            <MenuItem onClick={() => copyToClipboard(link.url)}>
              <CopyIcon aria-hidden />
              <T>Copy link</T>
            </MenuItem>
            {canEdit ? (
              <>
                <MenuItem onClick={() => onEdit(link)}>
                  <PencilIcon aria-hidden />
                  <T>Edit</T>
                </MenuItem>
                <MenuSeparator />
                <MenuItem onClick={() => onHide(link, !hidden)}>
                  {hidden ? <EyeIcon aria-hidden /> : <EyeOffIcon aria-hidden />}
                  {hidden ? <T>Show in the list again</T> : <T>Hide from the list</T>}
                </MenuItem>
              </>
            ) : null}
          </MenuPopup>
        </Menu>
      </div>
    </li>
  );
}

/** The links of one message stand together, because they were given for one thing. */
function LinksOfMessage({
  links,
  ...row
}: { readonly links: ReadonlyArray<WorkLink> } & Omit<
  Parameters<typeof LinkRow>[0],
  "link" | "after"
>) {
  const gt = useGT();
  const [all, setAll] = useState(false);
  const shown =
    all || links.length <= LINKS_OF_MESSAGE ? links : links.slice(0, LINKS_OF_MESSAGE - 1);
  const rest = links.length - shown.length;
  return (
    <li className="min-w-0 border-t border-border/60 py-1 first:border-t-0">
      <ul className="flex min-w-0 flex-col">
        {shown.map((link, index) => (
          <LinkRow key={link.id} {...row} link={link} after={shown[index - 1]} />
        ))}
      </ul>
      {rest === 0 ? null : (
        <div className="px-2.5 pb-2 ps-9 text-xs">
          <InlineButton tone="muted" onClick={() => setAll(true)}>
            {gt`${plural({ count: rest }, { one: part`${{ count: rest }} more from this message`, other: part`${{ count: rest }} more from this message` })}`}
          </InlineButton>
        </div>
      )}
    </li>
  );
}

/** Pages the user handed to code sessions and bots, to find them again. */
export function WorkLinkList({
  environmentId,
  search,
  onClearSearch,
}: {
  readonly environmentId: EnvironmentId;
  readonly search: string;
  readonly onClearSearch: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  const [kind, setKind] = useState<WorkLinkKind | null>(null);
  const [place, setPlace] = useState<WorkPlace>({});
  const [hidden, setHidden] = useState(false);
  const [limit, setLimit] = useState(WORK_LINKS_PAGE_SIZE);
  const [editing, setEditing] = useState<WorkLink | null>(null);
  const openSource = useOpenWorkSource(environmentId);
  const update = useAtomCommand(serverEnvironment.updateWorkLink, { reportFailure: false });
  const canEdit = useAtomValue(serverEnvironment.updateWorkLink.permissionAtom(environmentId));
  const query = useEnvironmentQuery(
    serverEnvironment.workLinks({
      environmentId,
      input: {
        limit,
        ...(search === "" ? {} : { search }),
        ...(kind === null ? {} : { kind }),
        ...place,
        ...(hidden ? { hidden } : {}),
      },
    }),
    m,
  );
  // A new filter or search leaves the list as it was until its own answer is there.
  const [shown, setShown] = useState<{
    readonly result: WorkLinksListResult;
    readonly hidden: boolean;
  } | null>(null);
  if (query.data !== null && query.data !== shown?.result) {
    setShown({ result: query.data, hidden });
  }
  const { refresh } = query;
  const tidying = shown?.result.tidying === true;
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- asks the server again on a timer while it is still writing names and reasons
  useEffect(() => {
    if (!tidying) return;
    const timer = setInterval(refresh, TIDYING_REFRESH_MS);
    return () => clearInterval(timer);
  }, [tidying, refresh]);

  const save = async (input: WorkLinksUpdateInput): Promise<string | null> => {
    const result = await update({ environmentId, input });
    return result._tag === "Success" ? null : formatEnvironmentQueryError(result.cause, m);
  };
  const hide = async (link: WorkLink, next: boolean) => {
    const problem = await save({ id: link.id, hidden: next });
    if (problem !== null) {
      toastManager.add({
        type: "error",
        title: gt`Couldn't change ${{ link: link.name }}`,
        description: problem,
      });
      return;
    }
    if (!next) return;
    toastManager.add({
      type: "success",
      title: gt`Hidden from the list`,
      description: link.name,
      actionProps: {
        children: gt`Undo`,
        onClick: () => void hide(link, false),
      },
    });
  };

  const hiddenCount = shown?.result.hiddenCount ?? 0;
  const filtered = kind !== null || Object.keys(place).length > 0 || hidden;
  const days =
    shown === null
      ? []
      : linkDays(shown.result.links, (givenAt) => formatDayHeading(givenAt, nowMs, m));
  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center gap-2 px-5 pt-3 pb-2">
        <Select
          value={kind ?? EVERY_KIND}
          onValueChange={(next) =>
            setKind(WorkLinkKind.literals.find((candidate) => candidate === next) ?? null)
          }
        >
          <SelectTrigger
            size="compact"
            variant="ghost"
            aria-label={gt`Kind of link`}
            className="-ms-2 max-w-44 min-w-0"
          >
            <SelectValue>
              {kind === null ? gt`Every kind` : m(WORK_LINK_KIND_LABELS[kind])}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup alignItemWithTrigger={false} matchTriggerWidth={false}>
            <SelectItem value={EVERY_KIND}>
              <T>Every kind</T>
            </SelectItem>
            {WorkLinkKind.literals.map((value) => (
              <SelectItem key={value} value={value}>
                {m(WORK_LINK_KIND_LABELS[value])}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        <PlaceFilter environmentId={environmentId} value={place} onChange={setPlace} />
        {hiddenCount === 0 && !hidden ? null : (
          <FilterChip picked={hidden} onPick={() => setHidden(!hidden)}>
            <EyeOffIcon aria-hidden />
            <T context="links the user took out of the list">Hidden</T>
            <span className="text-muted-foreground tabular-nums">{hiddenCount}</span>
          </FilterChip>
        )}
      </div>
      {days.length === 0 ? null : (
        <div
          aria-hidden
          className={cn(
            "hidden shrink-0 border-b px-5 pb-1.5 text-xs text-muted-foreground @3xl:grid",
            COLUMNS,
          )}
        >
          <span className="ps-6.5">{gt({ context: "column: what a shared link is" })`Link`}</span>
          <span>{gt`Why you shared it`}</span>
        </div>
      )}
      <ScrollArea scrollFade observeContent className="min-h-0 flex-1">
        <div className="flex min-w-0 flex-col gap-4 px-2.5 pt-3 pb-8">
          {query.error === null ? null : (
            <WorkRecordFailure message={query.error} onRetry={query.refresh} />
          )}
          {shown === null ? (
            query.error === null ? (
              <WorkRecordWaiting>
                <T>Looking through your conversations…</T>
              </WorkRecordWaiting>
            ) : null
          ) : shown.result.links.length === 0 ? (
            search !== "" ? (
              <WorkRecordEmpty
                icon={<SearchIcon aria-hidden />}
                title={gt`No results for "${{ query: search }}"`}
                action={
                  <Button size="sm" variant="outline" onClick={onClearSearch}>
                    <T>Clear search</T>
                  </Button>
                }
              />
            ) : filtered ? (
              <WorkRecordEmpty icon={<LinkIcon aria-hidden />} title={<T>Nothing matches</T>} />
            ) : (
              <WorkRecordEmpty
                icon={<LinkIcon aria-hidden />}
                title={<T>No links yet</T>}
                description={
                  <T>
                    Links you give to a code session or a bot are kept here, so you can find them
                    again.
                  </T>
                }
              />
            )
          ) : (
            days.map(({ heading, messages }) => (
              <section key={heading} aria-label={heading} className="min-w-0">
                <h2 className="px-2.5 pb-1 text-xs font-medium text-foreground">{heading}</h2>
                <ul className="flex min-w-0 flex-col">
                  {messages.map((links) => (
                    <LinksOfMessage
                      key={links[0]!.id}
                      links={links}
                      hidden={shown.hidden}
                      canEdit={canEdit}
                      nowMs={nowMs}
                      onOpenSource={(link, source) =>
                        void openSource(source, linkWordsToFind(link, source))
                      }
                      onEdit={setEditing}
                      onHide={(target, next) => void hide(target, next)}
                    />
                  ))}
                </ul>
              </section>
            ))
          )}
          {shown !== null &&
          shown.result.total > shown.result.links.length &&
          shown.result.links.length > 0 &&
          limit < LIMIT_MAX ? (
            <ShowOlder
              loading={query.data === null}
              onClick={() => setLimit(Math.min(LIMIT_MAX, limit * 2))}
            />
          ) : null}
        </div>
      </ScrollArea>
      {tidying ? (
        <WorkRecordTidying>
          <T>Writing what each link is and why you shared it…</T>
        </WorkRecordTidying>
      ) : null}
      {editing === null ? null : (
        <WorkLinkDialog
          key={editing.id}
          link={editing}
          onSave={save}
          onClose={() => setEditing(null)}
        />
      )}
    </>
  );
}
