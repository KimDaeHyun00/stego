import {
  WORK_LINK_ABOUT_MAX_LENGTH,
  WORK_LINK_NAME_MAX_LENGTH,
  type WorkLinkKind,
} from "@stego-dev/contracts";

import { isPrivateNetworkHost } from "./hostClassification.ts";
import { parseUrl } from "./url.ts";

/** A link the user handed over, as read from the message alone. Nothing here fetches a page. */
export interface ExtractedWorkLink {
  /** Equal for every spelling of one page, so a link given twice stays one entry. */
  readonly key: string;
  readonly url: string;
  readonly name: string;
  readonly kind: WorkLinkKind;
  /** The user's words next to the link, without the link itself. */
  readonly excerpt: string;
}

// A message with more links than this is a pasted page or log, not links handed over.
const LINKS_PER_MESSAGE_MAX = 20;
const EXCERPT_MAX_LENGTH = 200;

const URL_PATTERN = /https?:\/\/[^\s<>"'`\\|^{}\u3000-\u303f\uff00-\uff60]+/gi;
// Korean and Japanese particles follow a URL without a space: "https://example.com/a를 봐줘".
const GLUED_SCRIPT = /[A-Za-z0-9_\-=%&/](?=[\u3040-\u30ff\uac00-\ud7a3])/;
const TRACKING_PARAMETER = /^(?:utm_\w+|fbclid|gclid|igshid|mc_[ce]id|si|spm|trk|ref|ref_src)$/i;
const SECRET_PARAMETER =
  /(?:token|secret|password|passwd|signature|credential|session|apikey|api[-_]key|jwt|ticket|assertion)|^(?:key|sig|auth|code|pwd|otp|pin)$/i;
const SECRET_FRAGMENT = /(?:token|secret|password|key|code|credential)=/i;
// The path of an incoming webhook is its password.
const WEBHOOK = /^https?:\/\/(?:hooks\.|[^/]+\/(?:api\/)?webhooks?\/)/i;

const FORGE_HOST = /^(?:github\.com|gitlab\.com|bitbucket\.org|codeberg\.org|gitea\.com)$/;
const SKILL_HOST = /^(?:skills\.sh|clawhub\.ai|agentskills\.io|skillsmp\.com)$/;
const DESIGN_HOST =
  /(?:^|\.)(?:figma\.com|dribbble\.com|mobbin\.com|behance\.net|framer\.com|canva\.com)$/;
const POST_HOST = /^(?:x|twitter)\.com$/;
const VIDEO_HOST = /(?:^|\.)(?:youtube\.com|youtu\.be|vimeo\.com|loom\.com|twitch\.tv)$/;
const DOCS_HOST =
  /^(?:docs?|developers?|learn|help|support|wiki|guides?|reference|handbook)\.|(?:^|\.)(?:readthedocs\.io|gitbook\.io|notion\.site|notion\.so|mintlify\.app|deepwiki\.com)$/;
const DOCS_PATH =
  /\/(?:docs?|documentation|guides?|wiki|reference|manual|handbook|tutorials?)(?:\/|$)/i;
const FILE_PATH =
  /\.(?:pdf|docx?|pptx?|xlsx?|hwpx?|csv|json|zip|tar|gz|dmg|exe|apk|png|jpe?g|gif|webp|svg|mp3|wav|epub)$/i;
// The last ones are when a pasted post was written, which its link is shown as.
const GENERIC_LABEL =
  /^(?:here|link|this|url|page|website|site|여기|링크|주소|사이트|이거|이것|참고|\d+\s*(?:초|분|시간|일|주|개월|년|[smhdwy]|mins?|hours?|days?|weeks?|months?|years?)(?:\s*(?:전|ago))?)$/i;

function decoded(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** The URL as written, without the punctuation and particles that only end the sentence. */
function trimUrlEnd(raw: string): string {
  let url = raw;
  const glued = GLUED_SCRIPT.exec(url.slice("https://".length));
  if (glued) {
    const cut = "https://".length + glued.index + 1;
    // "/wiki/한국" is a path of its own; only words glued to a finished path are particles.
    if (url[cut - 1] !== "/") url = url.slice(0, cut);
  }
  let extraClosing: number | undefined;
  for (;;) {
    const last = url.at(-1) ?? "";
    if (/[.,;:!?*_~\]]/.test(last)) url = url.slice(0, -1);
    else if (last === ")") {
      extraClosing ??= url.split(")").length - url.split("(").length;
      if (extraClosing <= 0) return url;
      extraClosing--;
      url = url.slice(0, -1);
    } else return url;
  }
}

/** Drops sign-in details and tracking, which neither identify the page nor belong in a list. */
function cleanUrl(raw: string): URL | null {
  const url = parseUrl(raw);
  if (url === null || isPrivateNetworkHost(url.hostname)) return null;
  // A pairing link opens this very machine to whoever holds it.
  if (/\/pair\/?$/.test(url.pathname) || WEBHOOK.test(url.href)) return null;
  url.username = "";
  url.password = "";
  for (const name of new Set(url.searchParams.keys())) {
    if (TRACKING_PARAMETER.test(name) || SECRET_PARAMETER.test(name)) url.searchParams.delete(name);
  }
  if (SECRET_FRAGMENT.test(url.hash)) url.hash = "";
  return url;
}

const hostOf = (url: URL) => url.hostname.toLowerCase().replace(/^(?:www|m)\./, "");

function videoId(url: URL, host: string): string | null {
  if (host === "youtu.be") return url.pathname.split("/")[1] || null;
  if (!host.endsWith("youtube.com")) return null;
  return (
    url.searchParams.get("v") ?? /^\/(?:shorts|live|embed)\/([^/]+)/.exec(url.pathname)?.[1] ?? null
  );
}

/** `owner/name` of a forge URL and what follows it, or null outside a repository. */
function forgeRepository(url: URL, host: string) {
  if (!FORGE_HOST.test(host)) return null;
  const [owner, name, ...rest] = url.pathname.split("/").filter(Boolean).map(decoded);
  if (!owner || !name) return null;
  return { owner, name: name.replace(/\.git$/i, ""), rest: rest.filter((part) => part !== "-") };
}

function pageKey(url: URL, host: string): string {
  const video = videoId(url, host);
  if (video !== null) return `youtube.com/watch?v=${video}`;
  const forge = forgeRepository(url, host);
  if (forge !== null) {
    const { owner, name, rest } = forge;
    const base = `${host}/${owner}/${name}`.toLowerCase();
    const [section, reference, ...path] = rest;
    // A branch's front page is the repository itself.
    if (section === undefined || (section === "tree" && path.length === 0)) return base;
    // Tabs of one pull request are one pull request.
    if (/^(?:pull|issues|merge_requests|pull-requests)$/.test(section) && reference !== undefined) {
      return `${base}/${section}/${reference}`;
    }
    return `${base}/${rest.join("/")}`;
  }
  const query = [...url.searchParams].map((pair) => pair.join("=")).sort();
  const route = /^#!?\//.test(url.hash) ? url.hash : "";
  return `${host}${decoded(url.pathname).replace(/\/+$/, "")}${query.length > 0 ? `?${query.join("&")}` : ""}${route}`;
}

function kindOf(url: URL, host: string, words: string): WorkLinkKind {
  const path = url.pathname;
  if (SKILL_HOST.test(host) || /\/SKILL\.md$/i.test(path)) return "skill";
  if (/\/(?:pull|merge_requests|pull-requests)\/\d+/.test(path)) return "pull_request";
  if (/\/issues\/\d+|\/browse\/[A-Z][A-Z0-9]+-\d+/.test(path)) return "issue";
  if (host === "linear.app" && /\/issue\//.test(path)) return "issue";
  const forge = forgeRepository(url, host);
  if (forge !== null) {
    if (/(?:^|\/)\.?(?:[\w-]+\/)?skills?(?:\/|$)/i.test(forge.rest.slice(2).join("/")))
      return "skill";
    if (/\.mdx?$/i.test(path) || forge.rest[0] === "wiki") return "docs";
    if (FILE_PATH.test(path)) return "file";
    return /스킬|\bskills?\b/i.test(words) ? "skill" : "repository";
  }
  if (host === "huggingface.co" && path.split("/").filter(Boolean).length >= 2) return "repository";
  if (host === "figma.com" || DESIGN_HOST.test(host)) return "design";
  if (VIDEO_HOST.test(host)) return "video";
  if (
    (/(?:^|\.)npmjs\.com$/.test(host) && path.startsWith("/package/")) ||
    (host === "pypi.org" && path.startsWith("/project/")) ||
    (host === "crates.io" && path.startsWith("/crates/")) ||
    (host === "pub.dev" && path.startsWith("/packages/")) ||
    (host === "rubygems.org" && path.startsWith("/gems/")) ||
    host === "pkg.go.dev" ||
    host === "hub.docker.com"
  ) {
    return "package";
  }
  if (FILE_PATH.test(path) || (host === "drive.google.com" && path.startsWith("/file/")))
    return "file";
  if (DOCS_HOST.test(host) || DOCS_PATH.test(path) || /\.mdx?$/i.test(path)) return "docs";
  return "page";
}

/** "getting-started" → "Getting started". Ids and hashes say nothing, so they give no name. */
function readableSegment(segment: string): string | null {
  const words = decoded(segment)
    .replace(/\.(?:html?|mdx?|php|aspx?)$/i, "")
    .replace(/[-_+]+/g, " ")
    .trim();
  if (words.length < 2 || !/\p{L}{2}/u.test(words)) return null;
  if (/^[0-9a-f\s]{12,}$/i.test(words) || /\d{5,}/.test(words)) return null;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function nameOf(url: URL, host: string, kind: WorkLinkKind): string {
  const segments = url.pathname.split("/").filter(Boolean);
  const forge = forgeRepository(url, host);
  if (forge !== null) {
    const repository = `${forge.owner}/${forge.name}`;
    const last = forge.rest.at(-1);
    if (kind === "pull_request" || kind === "issue") return `${repository}#${forge.rest[1] ?? ""}`;
    if (forge.rest.length < 3 || last === undefined) return repository;
    // A skill is its folder; `SKILL.md` only marks it.
    const own = /^SKILL\.md$/i.test(last) ? (forge.rest.at(-2) ?? forge.name) : last;
    return kind === "skill" ? own : `${own} · ${repository}`;
  }
  if (kind === "package") {
    const [, ...rest] = segments;
    return decoded((host === "pkg.go.dev" ? segments : rest).slice(0, 2).join("/")) || host;
  }
  if (kind === "issue") return decoded(segments.find((part) => /^[A-Z]+-\d+$/.test(part)) ?? host);
  if (kind === "file") return decoded(segments.at(-1) ?? host);
  const video = videoId(url, host);
  if (video !== null) return `YouTube · ${video}`;
  if (POST_HOST.test(host) && segments[0] !== undefined) return `@${segments[0]} · X`;
  const page = segments.length === 0 ? null : readableSegment(segments.at(-1)!);
  return page === null ? host : `${page} · ${host}`;
}

const cut = (text: string, max: number) =>
  text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;

/** Prose only: list marks, emphasis, link syntax, images and the URLs themselves are gone. */
export function plainWords(line: string): string {
  return line
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(URL_PATTERN, " ")
    .replace(/^(?:[\s>#*•\-–—]+|\d{1,3}[.)]\s+)+/, "")
    .replace(/[*_`]+/g, "")
    .replace(/[<([]\s*[>)\]]/g, "")
    .replace(/\s+/g, " ")
    .replace(/^[\s:,.\-–—|·]+|[\s:,\-–—|·]+$/g, "")
    .trim();
}

/** A title written in front of the link, as in "Grill me: https://…" or "[Grill me](https://…)". */
function labelFor(line: string, at: number): string | null {
  const markdown = /\[([^\]\n]{1,80})\]\($/.exec(line.slice(0, at));
  const before = markdown
    ? markdown[1]
    : /^[\s>*•\-\d.)]*([^:：|\n]{2,60}?)\s*[:：|–—-]\s*$/.exec(line.slice(0, at))?.[1];
  const label = before?.replace(/[*_`]+/g, "").trim();
  if (!label || GENERIC_LABEL.test(label) || /^https?:/i.test(label)) return null;
  return cut(label, WORK_LINK_NAME_MAX_LENGTH);
}

/** The words that go with a link: its own line, else the closest one above or below with some. */
function wordsNear(lines: ReadonlyArray<string>, index: number): string {
  let below = index + 1;
  while (below < lines.length && lines[below]!.trim() === "") below++;
  let above = index - 1;
  while (above >= 0 && lines[above]!.trim() === "") above--;
  const nearest = index - above < below - index ? [above, below] : [below, above];
  const beside = nearest.filter(
    (at) => at >= 0 && at < lines.length && !/https?:\/\//i.test(lines[at]!),
  );
  for (const at of [index, ...beside]) {
    const words = plainWords(lines[at]!);
    if (/\p{L}{2}/u.test(words) && !GENERIC_LABEL.test(words))
      return cut(words, EXCERPT_MAX_LENGTH);
  }
  return "";
}

/**
 * The links in one message the user wrote. Code blocks are left out, since a log or config full
 * of addresses is not a link handed over, and so are addresses only this machine can open.
 */
export function extractWorkLinks(text: string): ReadonlyArray<ExtractedWorkLink> {
  if (!/https?:\/\//i.test(text)) return [];
  const lines = text.replace(/```[\s\S]*?(?:```|$)/g, "\n").split(/\r?\n/);
  const links = new Map<string, ExtractedWorkLink>();
  for (const [index, line] of lines.entries()) {
    for (const match of line.matchAll(URL_PATTERN)) {
      const url = cleanUrl(trimUrlEnd(match[0]));
      if (url === null) continue;
      const host = hostOf(url);
      const key = pageKey(url, host);
      if (links.has(key)) continue;
      const excerpt = wordsNear(lines, index);
      const kind = kindOf(url, host, excerpt);
      links.set(key, {
        key,
        url: url.href,
        name: cut(
          labelFor(line, match.index) ?? nameOf(url, host, kind),
          WORK_LINK_NAME_MAX_LENGTH,
        ),
        kind,
        excerpt,
      });
      if (links.size === LINKS_PER_MESSAGE_MAX) return [...links.values()];
    }
  }
  return [...links.values()];
}

// An agent also names a link when it installs, opens or fixes it; that does not say what it is.
const INTENTION =
  /^(?:i'll|i will|let me|i'm going|first,|now |next,)|(?:하겠습니다|볼게요|할게요|보겠습니다|드릴게요)[.!]?$/i;
const DESCRIPTION =
  /^\s*[:：—–-]|(?:입니다|이에요|예요|이다|도구|라이브러리|프레임워크|플러그인|서비스|모음|스킬|문서|주는|있는)|\b(?:(?:is|are) (?:an?|the)|lets?|provides?|tools?|library|framework|plugin|collection|service|guide|reference|skill)\b/i;

/**
 * What a link is for, in the agent's own words: the first sentence of its answer that names the
 * link and says something about it. Null when the answer never does.
 */
export function describeWorkLink(
  answer: string,
  link: Pick<ExtractedWorkLink, "key" | "name">,
): string | null {
  const names = [link.name, link.name.split(" · ")[0]!, link.name.split("/").at(-1)!, link.key]
    .map((name) => name.toLowerCase())
    .filter((name) => name.length >= 3);
  const prose = answer.replace(/```[\s\S]*?(?:```|$)/g, "\n");
  for (const line of prose.split(/\r?\n/)) {
    if (line.trimStart().startsWith("|")) continue;
    for (const sentence of line.split(/(?<=[.!?。])\s+/)) {
      const named = sentence.toLowerCase();
      if (!names.some((name) => named.includes(name))) continue;
      const words = plainWords(sentence);
      const rest = names.reduce((left, name) => left.replaceAll(name, ""), words.toLowerCase());
      if (INTENTION.test(words) || !DESCRIPTION.test(rest)) continue;
      if ((rest.match(/\p{L}/gu) ?? []).length < 8) continue;
      return cut(words, WORK_LINK_ABOUT_MAX_LENGTH);
    }
  }
  return null;
}
