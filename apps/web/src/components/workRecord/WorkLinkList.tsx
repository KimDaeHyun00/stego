import { useAtomValue } from "@effect/atom-react";
import {
  WORK_LINKS_PAGE_SIZE,
  WorkLinkKind,
  type EnvironmentId,
  type WorkLink,
  type WorkLinksListResult,
  type WorkLinksUpdateInput,
  type WorkLinkSource,
  type WorkSurface,
} from "@stego-dev/contracts";
import { T, useGT, useMessages } from "gt-react";
import {
  BookOpenIcon,
  BotIcon,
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
  SquareTerminalIcon,
} from "lucide-react";
import { useId, useState, type ComponentType, type SVGProps } from "react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useRowMenu } from "~/hooks/useRowMenu";
import { cn } from "~/lib/utils";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatDayHeading } from "../../timestampFormat";
import { IssueGlyph } from "../issue/issuePresentation";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { Button, InlineButton } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { toastManager } from "../ui/toast";
import { useOpenWorkSource } from "./useOpenWorkSource";
import { WorkLinkDialog } from "./WorkLinkDialog";
import {
  FilterChip,
  ShowOlder,
  SurfaceFilter,
  WorkRecordEmpty,
  WorkRecordFailure,
  WorkRecordWaiting,
} from "./WorkRecordParts";
import { linkWordsToFind, shortAddress, WORK_LINK_KIND_LABELS } from "./workRecord.logic";

const LIMIT_MAX = 1_000;
const EVERY_KIND = "every";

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

/** Every time a link was handed over: when, where, and the words that came with it. */
function LinkSources({
  sources,
  dayOf,
  onOpen,
}: {
  readonly sources: ReadonlyArray<WorkLinkSource>;
  readonly dayOf: (iso: string) => string;
  readonly onOpen: (source: WorkLinkSource) => void;
}) {
  return (
    <ul className="mt-1 flex min-w-0 flex-col border-s border-border/60 ps-1.5">
      {sources.map((source) => {
        const Icon = source.surface === "bot" ? BotIcon : SquareTerminalIcon;
        return (
          <li
            key={`${source.messageId ?? source.botTaskId ?? source.swarmId}:${source.givenAt}`}
            className="min-w-0"
          >
            <button
              type="button"
              onClick={() => onOpen(source)}
              className="flex w-full min-w-0 cursor-pointer flex-col rounded-md px-1.5 py-1 text-start text-xs leading-4.5 text-muted-foreground outline-hidden transition-colors duration-150 hover:bg-foreground/4 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring pointer-coarse:py-2 motion-reduce:transition-none"
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <Icon aria-hidden className="size-3.5 shrink-0" />
                <span className="min-w-0 flex-1 truncate text-foreground">{source.title}</span>
                <time dateTime={source.givenAt} className="shrink-0 tabular-nums">
                  {dayOf(source.givenAt)}
                </time>
              </span>
              {source.excerpt === "" ? null : (
                <span className="line-clamp-2 ps-5 wrap-anywhere">{source.excerpt}</span>
              )}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** One page the user handed over, however often. Its name opens it. */
function LinkRow({
  link,
  hidden,
  canEdit,
  dayOf,
  onOpenSource,
  onEdit,
  onHide,
}: {
  readonly link: WorkLink;
  readonly hidden: boolean;
  readonly canEdit: boolean;
  readonly dayOf: (iso: string) => string;
  readonly onOpenSource: (source: WorkLinkSource) => void;
  readonly onEdit: (link: WorkLink) => void;
  readonly onHide: (link: WorkLink, hidden: boolean) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const sourcesId = useId();
  const rowMenu = useRowMenu();
  const [expanded, setExpanded] = useState(false);
  const { copyToClipboard } = useCopyToClipboard({
    onCopy: () => {
      toastManager.add({ type: "success", title: gt`Link copied` });
    },
  });
  const [latest, ...earlier] = link.sources;
  const Icon = KIND_ICONS[link.kind];
  if (latest === undefined) return null;
  return (
    <li
      onContextMenu={rowMenu.onContextMenu}
      className="flex min-w-0 items-start gap-2.5 rounded-lg px-2.5 py-2 transition-colors duration-150 hover:bg-foreground/3 motion-reduce:transition-none"
    >
      <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-icon-muted" />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex min-w-0 items-baseline gap-3">
          <h3 className="flex min-w-0 flex-1 text-sm leading-5">
            <a
              href={link.url}
              target="_blank"
              rel="noopener noreferrer"
              className="min-w-0 truncate rounded-sm font-medium text-foreground outline-hidden hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              {link.name}
            </a>
          </h3>
          <time
            dateTime={latest.givenAt}
            className="shrink-0 text-xs text-muted-foreground tabular-nums"
          >
            {dayOf(latest.givenAt)}
          </time>
        </div>
        {link.about !== null || latest.excerpt !== "" ? (
          <p className="line-clamp-2 text-xs leading-4.5 wrap-anywhere text-muted-foreground">
            {link.about ?? gt`You wrote: ${{ words: latest.excerpt }}`}
          </p>
        ) : null}
        <p className="flex min-w-0 items-center gap-1.5 text-xs leading-4.5 text-muted-foreground">
          <span className="shrink-0">{m(WORK_LINK_KIND_LABELS[link.kind])}</span>
          <span aria-hidden>·</span>
          <span className="min-w-0 truncate">{shortAddress(link.url)}</span>
        </p>
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 text-xs leading-4.5">
          <InlineButton
            tone="muted"
            className="max-w-full min-w-0"
            onClick={() => onOpenSource(latest)}
          >
            {latest.surface === "bot" ? (
              <BotIcon aria-hidden className="size-3.5 shrink-0" />
            ) : (
              <SquareTerminalIcon aria-hidden className="size-3.5 shrink-0" />
            )}
            <span className="min-w-0 truncate">{latest.title}</span>
          </InlineButton>
          {earlier.length === 0 ? null : (
            <InlineButton
              tone="muted"
              aria-expanded={expanded}
              aria-controls={sourcesId}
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
        <div id={sourcesId}>
          {expanded ? (
            <LinkSources sources={link.sources} dayOf={dayOf} onOpen={onOpenSource} />
          ) : null}
        </div>
      </div>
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
  const [surface, setSurface] = useState<WorkSurface | null>(null);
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
        ...(surface === null ? {} : { surface }),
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
  const filtered = kind !== null || surface !== null || hidden;
  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 pb-3">
        <div className="w-44">
          <Select
            value={kind ?? EVERY_KIND}
            onValueChange={(next) =>
              setKind(WorkLinkKind.literals.find((candidate) => candidate === next) ?? null)
            }
          >
            <SelectTrigger size="compact" aria-label={gt`Kind of link`}>
              <SelectValue>
                {kind === null ? gt`Every kind` : m(WORK_LINK_KIND_LABELS[kind])}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup alignItemWithTrigger={false}>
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
        </div>
        <SurfaceFilter value={surface} onChange={setSurface} />
        {hiddenCount === 0 && !hidden ? null : (
          <FilterChip picked={hidden} onPick={() => setHidden(!hidden)}>
            <EyeOffIcon aria-hidden />
            <T context="links the user took out of the list">Hidden</T>
            <span className="text-muted-foreground tabular-nums">{hiddenCount}</span>
          </FilterChip>
        )}
      </div>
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
                Links you give to a code session or a bot are kept here, so you can find them again.
              </T>
            }
          />
        )
      ) : (
        <ul className="flex min-w-0 flex-col gap-0.5">
          {shown.result.links.map((link) => (
            <LinkRow
              key={link.id}
              link={link}
              hidden={shown.hidden}
              canEdit={canEdit}
              dayOf={(iso) => formatDayHeading(iso, nowMs, m)}
              onOpenSource={(source) => void openSource(source, linkWordsToFind(link, source))}
              onEdit={setEditing}
              onHide={(target, next) => void hide(target, next)}
            />
          ))}
        </ul>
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
