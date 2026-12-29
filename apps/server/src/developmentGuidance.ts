import { codingPlugins } from "./codingPlugins.ts";

export const CODING_RULES = `## Writing code
Write the least new code that fully works. Take the first option that holds:
1. The repo already has it: a helper, component, service, or pattern. Use it the way the surrounding code does.
2. The standard library or the platform does it.
3. An installed dependency solves it. Never add a dependency for a few lines.
4. It is one line a reader gets at a glance.
5. Only then: the minimum new code that works.

- Read the code your change touches before writing any of it; you cannot reuse what you have not looked for.
- Small means necessary, not golfed: validation, error handling, security, and accessibility are never skipped to keep the diff small.`;

// Off by default: people complained about browsers opening after a plain edit, and the evals guard it.
const VISUAL_UNSEEN =
  "Use the existing design system. Handle narrow and wide layouts, keyboard control, and loading, empty and error states. Run the project's own UI tests. Do not open a browser unasked. Say what you did not see rendered.";
const VISUAL_CHECKED =
  "For this turn only, visual checks are enabled and count as requested browser work unless the user opts out. Use the existing design system and run relevant UI tests. After a web UI edit, use preview_status then preview_open (open=false) in a new background tab on the project's running local dev server only. Use preview_resize and preview_snapshot (includeImage=true) at narrow and wide widths. Check clipping, spacing, focus and contrast. Use preview_act with fresh refs and sample data to exercise the changed flow. Compare pre/post-interaction screenshots, consoleEntries and networkEntries for new exceptions, failed requests and HTTP errors. Fix regressions in scope and repeat the failed step. Never submit, send, buy or delete. Close only your own tab. Report widths, actions, results and remaining errors. If tools or server are missing or checks incomplete, say what you could not verify.";

const CLOSING =
  "Keep to the requested scope and your tool permissions. For multi-step work, use the native task list if available. Name the goal and concise steps in the user’s language, update them as you work, and check off only finished steps. Revise the plan for follow-ups. Before you finish, check the diff against the request, run the relevant checks you are allowed to run, fix what fails, and report what you verified and what you did not.";

interface Specialty {
  readonly match: RegExp;
  readonly skills: readonly string[];
  readonly advice: string;
  readonly checkedAdvice?: string;
}

const specialties: readonly Specialty[] = [
  {
    match:
      /\b(?:bug|error handling|regression|crash|exception|broken|debug|fails?|failing)\b|버그|오류|에러|깨지|깨져|고장|작동하지|안\s*되/u,
    skills: ["systematic-debugging", "tdd"],
    advice:
      "Reproduce the failure, isolate its cause and verify the fix against the original failure and a nearby working case.",
  },
  {
    match: /\b(?:performance|slow|optimi[sz]e|latency|profiling)\b|성능|최적화|느려|느린|병목/u,
    skills: ["benchmark-checklist", "performance"],
    advice:
      "Measure the same workload before and after. Separate local work from network waits and compare outputs and resource use.",
  },
  {
    match:
      /\b(?:android|ios|react native|mobile app)\b|모바일 앱|리액트 네이티브|안드로이드|아이폰/u,
    skills: ["react-native-design", "ios-hig-design", "mobile-android-design"],
    advice:
      "Follow native navigation and safe areas. Test keyboard and touch behavior on the target platform.",
  },
  {
    match:
      /\b(?:ui|ux|frontend|front-end|css|layout|dashboard|website|web page|dark mode|landing page|sidebar|activity list|component|button|modal|responsive)\b|화면|디자인|대시보드|다크\s*모드|웹사이트|웹\s*페이지|홈페이지|사이드바|버튼|레이아웃|반응형|컴포넌트/u,
    skills: ["frontend-design", "ui-ux-pro-max", "responsive-design"],
    advice: VISUAL_UNSEEN,
    checkedAdvice: VISUAL_CHECKED,
  },
  {
    match: /\b(?:api|backend|endpoint|sql|postgres|database)\b|백엔드|데이터베이스|쿼리/u,
    skills: ["backend", "api-design"],
    advice:
      "Trace the caller and contract. Check invalid inputs, error propagation and compatibility with existing clients.",
  },
  {
    match: /\b(?:refactor|restructure|deduplicate)\b|리팩터링|리팩토링|중복 제거/u,
    skills: ["blast-radius", "deslop"],
    advice:
      "Identify consumers and characterize current behavior first. Check compatibility and remove obsolete paths only within scope.",
  },
];

export interface GuidanceOptions {
  /** The skills this agent can really load. None are named without it. */
  readonly skills?: readonly { readonly name: string }[] | undefined;
  readonly ponytail?: boolean | undefined;
  readonly visualChecks?: boolean | undefined;
}

// Plugins list a skill as "plugin:skill".
const baseName = (name: string) => name.slice(name.lastIndexOf(":") + 1);

const PLATFORM_SKILLS: Readonly<Record<string, RegExp>> = {
  "ios-hig-design": /ios|아이폰/u,
  "mobile-android-design": /android|안드로이드/u,
  "react-native-design": /react native|리액트 네이티브/u,
};

/** The guidance for one task, in parts, so a caller can leave out what an agent already has. */
function codingGuidanceParts(task: string, options: GuidanceOptions = {}): string[] {
  const text = task.toLowerCase();
  const matches = specialties.filter((entry) => entry.match.test(text)).slice(0, 2);
  const checkWeb =
    options.visualChecks &&
    !/\b(?:android|ios|react native|mobile app)\b|모바일 앱|리액트 네이티브|안드로이드|아이폰/u.test(
      text,
    ) &&
    !/\b(?:no browser|without (?:a |the )?browser|(?:don't|do not) (?:open|use|launch) (?:a |the )?browser)\b|브라우저[^\n.]{0,20}(?:없이|지\s*마|지\s*말|금지)/u.test(
      text,
    );
  const names = new Set<string>();
  for (const entry of matches) {
    for (const wanted of entry.skills) {
      if (PLATFORM_SKILLS[wanted]?.test(text) === false) continue;
      const found = options.skills?.find((skill) => baseName(skill.name) === wanted);
      if (found === undefined) continue;
      names.add(found.name);
      break;
    }
  }
  return [
    options.ponytail === false ? CODING_RULES : codingPlugins.ponytail,
    CLOSING,
    ...matches.map((entry) => (checkWeb ? (entry.checkedAdvice ?? entry.advice) : entry.advice)),
    ...(names.size === 0
      ? []
      : [
          `Unless the user chose other skills, read these before you start if they fit: ${[...names].join(", ")}.`,
        ]),
  ];
}

export const codingGuidance = (task: string, options?: GuidanceOptions): string =>
  codingGuidanceParts(task, options).join("\n");

const QUESTION =
  /^(?:what|why|explain|describe|compare|how (?:does|do i)|(?:show|tell) me)\b|설명만|분석만|방법만|설명해|알려\s*[줘주]|비교해/u;
const NO_EDITS =
  /수정하지\s*(?:마|말)|(?:고치|바꾸)지\s*(?:마|말)|코드 변경 없이|\b(?:do not|don't) (?:edit|change)\b|\bread[ -]only\b|\bno changes\b/u;
// An order, unlike the noun in "수정 방법". It outranks a question in the same message.
const KOREAN_ORDER =
  /(?:개발|구현|변경|수정|추가|개선|최적화|적용|제거|리팩[터토]링)\s*(?:해|하고|부탁)|진행해|만들|고쳐|고치고|바꿔|바꾸고|넣어|없애/u;
const ACTION =
  /\b(?:fix|show|make|build|implement|create|add|update|improve|change|redesign|debug|optimi[sz]e|refactor|write|repair|develop|remove)\b|코딩|코드\s*작성|개발|구현|변경|수정|추가|개선|최적화|리팩[터토]링/u;
// Requests for prose; one that also names something technical still counts as development.
const PROSE =
  /\b(?:poem|story|essay|email|letter|speech|tweet|summary|translation|recipe|sandwich)\b|문구|이메일|메일|편지|번역|요약|회의록|보고서|에세이|대본/u;
const SOFTWARE =
  /\b(?:code|app|function|script|tests?|typescript|javascript|python|rust|react|server)\b|코드|함수|테스트|서버|스크립트|앱|웹페이지|\.(?:tsx?|jsx?|py|rs)\b/u;

/** Guidance for a chat message that asks for development work; nothing for anything else. */
export function developmentContextParts(prompt: string, options?: GuidanceOptions): string[] {
  const text = prompt.trim().toLowerCase();
  if (text === "" || text.startsWith("/") || NO_EDITS.test(text)) return [];
  const ordered = KOREAN_ORDER.test(text);
  if (!ordered && (QUESTION.test(text) || !ACTION.test(text))) return [];
  const technical = SOFTWARE.test(text) || specialties.some((entry) => entry.match.test(text));
  return technical || !PROSE.test(text) ? codingGuidanceParts(text, options) : [];
}

interface GuidanceSession {
  readonly threadId: string;
  readonly nativeId: string | undefined;
}

const RESEND_AFTER_RUNS = 10;
const MAX_TRACKED_THREADS = 500;

/** Remembers which guidance each native session already has, so a thread does not pay for it on every message. */
export function makeGuidanceLedger() {
  const threads = new Map<
    string,
    { readonly nativeId: string | undefined; readonly parts: Map<string, number> }
  >();
  // A first turn starts before its native id is known; only a different id means a new session.
  const current = ({ threadId, nativeId }: GuidanceSession) => {
    const entry = threads.get(threadId);
    return entry?.nativeId !== undefined && nativeId !== undefined && entry.nativeId !== nativeId
      ? undefined
      : entry;
  };
  return {
    /** The parts to send now. A later resend covers a session that compacted them away. */
    unsent: (session: GuidanceSession, runOrdinal: number, parts: readonly string[]): string[] => {
      const sent = current(session)?.parts;
      return parts.filter((part) => {
        // Permission to check a page belongs to the current edit, even in a reused session.
        if (part === VISUAL_CHECKED) return true;
        const at = sent?.get(part);
        return at === undefined || runOrdinal < at || runOrdinal - at >= RESEND_AFTER_RUNS;
      });
    },
    sent: (session: GuidanceSession, runOrdinal: number, parts: readonly string[]): void => {
      const known = current(session);
      const sent = known?.parts ?? new Map<string, number>();
      if (parts.includes(CODING_RULES)) sent.delete(codingPlugins.ponytail);
      if (parts.includes(codingPlugins.ponytail)) sent.delete(CODING_RULES);
      if (parts.includes(VISUAL_CHECKED)) sent.delete(VISUAL_UNSEEN);
      for (const part of parts) sent.set(part, runOrdinal);
      threads.delete(session.threadId);
      threads.set(session.threadId, {
        nativeId: session.nativeId ?? known?.nativeId,
        parts: sent,
      });
      if (threads.size > MAX_TRACKED_THREADS) threads.delete(threads.keys().next().value!);
    },
  };
}
