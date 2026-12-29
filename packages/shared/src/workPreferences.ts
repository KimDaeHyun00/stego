import {
  WORK_RULE_TEXT_MAX_LENGTH,
  type ModelSelection,
  type ProviderInstanceId,
  type ServerProvider,
  type WorkRuleAsks,
} from "@stego-dev/contracts";

/** What this environment offers, so an instruction is only ever matched with things that exist. */
export interface WorkPreferenceCatalog {
  readonly skills: ReadonlyArray<{
    readonly name: string;
    readonly displayName?: string | undefined;
  }>;
  readonly models: ReadonlyArray<{
    readonly instanceId: ProviderInstanceId;
    readonly slug: string;
    readonly name: string;
    readonly aliases?: ReadonlyArray<string> | undefined;
  }>;
}

export const workPreferenceCatalog = (
  providers: ReadonlyArray<ServerProvider>,
): WorkPreferenceCatalog => {
  const offered = providers.filter((provider) => provider.enabled);
  return {
    skills: offered.flatMap((provider) => [
      ...provider.skills,
      ...(provider.workspaceSnapshots ?? []).flatMap((snapshot) => snapshot.skills),
    ]),
    models: offered.flatMap(({ instanceId, models }) =>
      models.map(({ aliases, name, slug }) => ({ instanceId, slug, name, aliases })),
    ),
  };
};

const INSTRUCTIONS_PER_MESSAGE_MAX = 3;
// Past this a message is mostly pasted text; the user's own words stand before and after it.
const PASTED_LENGTH = 3_000;
const OWN_WORDS_LENGTH = 800;

// "From now on": the user says outright that it holds beyond this message. "앞으로" is also "to the
// front", and "앞으로의 계획" is a plan for later.
const LASTING =
  /(?<!맨\s?)앞으로(?:는|도)?(?!의|\s?(?:가기|가는|가게|넘|할|남|옮|가져|보내|이동|당|밀|나오|뭐|무엇|어떻))|다음\s?(?:번|세션)?부터(?:는|도)?|다음\s?작업부터(?:는|도)|(?:이제|지금)부터(?:는|도)?|(?:모든|매)\s?(?:세션|작업|대화|봇|프로젝트)(?:에서는?|에는|마다|은|는)|\b(?:from (?:now|here) on|going forward|in (?:the )?future|for (?:all|every) future (?:sessions?|tasks?|projects?|bots?|conversations?))\b/i;
const DESIGN_CONDITION =
  /디자인\s*(?:작업을?\s*)?(?:할\s*(?:때|땐)|하는\s*경우|시(?:에는?|는)?(?:\s|$)|할\s*경우)|\b(?:for (?:all |any )?(?:ui |web )?design(?: (?:work|tasks?|requests?))?|when(?:ever)? (?:you )?design(?:ing)?)\b/i;

// "Always": as often said of the product being built as of how to build it.
const HABITUAL =
  /항상|매번|언제나|기본(?:값)?으로|[가-힣]\s?때마다|절대(?:로)?(?!\s?(?:경로|값|좌표|위치|참조|크기))|^by default\b|\b(?:always|never|don't ever|do not ever|for (?:all|every|each) (?:sessions?|tasks?|projects?|bots?|conversations?)|(?:whenever|every time|each time) you)\b/i;
// "스크롤 위치를 기억해줘" asks for a feature, so only a finished thought is something to remember.
const REMEMBER =
  /^(?:이거|이건|꼭|이것도?)?\s?기억해\s?(?:줘|둬|놔|주)(?!야)|(?:[야어아다고해요로거걸것]|게)[,.]?\s+(?:꼭\s)?기억해\s?(?:줘|둬|놔|주)\S*$|\bremember (?:that|this|:)/i;

const WORK =
  /답변|답해|대답|말투|보고(?:서|해|할|는)|설명|요약|질문|물어|확인|승인|허락|계획|플랜|기획|커밋|푸시|머지|병합|브랜치|풀\s?리퀘|\bPR|리뷰|테스트|검증|타입\s?체크|린트|빌드|배포|스크린샷|주석|문서|코드|코딩|한국어|한글|영어|일본어|존댓말|반말|이모지|짧게|간단|간결|자세히|모델|스킬|에이전트|위임|병렬|스웜|작업|세션|설치|릴리즈|클로드|코덱스|오퍼스|오푸스|소네트|소넷|하이쿠|페이블|제미나이|제미니|지피티|그록|\b(?:answers?|repl(?:y|ies)|respon(?:d|ses?)|reports?|summar\w+|expla\w+|ask(?:ing)?|plans?|commit(?:s|ting)?|push(?:es|ing)?|merg(?:e|es|ing)|branch(?:es)?|pull requests?|prs?|reviews?|tests?|verify|lint|typecheck|builds?|deploy(?:s|ing)?|screenshots?|comments?|docs?|code|writ(?:e|ing)|english|korean|japanese|emojis?|short|brief|concise|models?|skills?|agents?|delegat\w+|parallel|swarms?|tasks?|install(?:s|ing)?|release|claude|codex|opus|sonnet|haiku|fable|gemini|gpt|grok)\b/i;
const DIRECTIVE_KO =
  /(?:줘|줘요|주세요|줄래|주라|해|해라|해요|하세요|하자|하기|할\s?것|하도록|써|써라|쓰세요|쓰자|쓰기|쓸\s?것|마|마라|마세요|말아|말\s?것|말고|금지|바래|바람|바랍니다|부탁해|부탁드려요|부탁드립니다|둬|두자|놔|돼|시켜|맡겨|나눠|받아|끝내|알려|남겨|돌려|로)$/;
// Ends like a request but reports what something does: "테스트가 매번 실패해".
const REPORT_KO =
  /(?:실패|필요|이상|불편|복잡|가능|동일|일정|중요|안전|위험|반환|발생|표시|종료|생성|호출|동작|작동)(?:해|돼)요?$|(?<!안\s?)돼$/;
// "저장되게 해줘" is about what the product does; "짧게 해줘" is about how to answer.
const PRODUCT_RESULT_KO =
  /(?:보이|뜨|되|나오|나타나|열리|닫히|켜지|꺼지|남|생기|바뀌|움직이|작동하|동작하|반환하|유지하|있|없|사라지|접히|눌리|들어가)게\s?(?:해|하|만들|고쳐|바꿔|수정)/;
// "코드가 항상 맞는지 확인해줘" is one check, now.
const LOOK_INTO_KO = /지\s?(?:좀\s)?(?:확인|점검|검사|체크|봐|알려)/;
const LEAD_EN =
  /^[\s,:;-]*(?:(?:and|also|but|so|then|please|just|ok(?:ay)?|oh|can you|could you|would you|will you)[,\s]+)*/i;
const DIRECTIVE_EN =
  /^(?:you (?:should|must|can|may|need to) |i(?:'d| would) (?:like|prefer|want) |i (?:want|prefer|need) |make sure |remember |don't |do not |always |never |only |(?:use|ask|run|write|keep|answer|reply|respond|commit|push|test|verify|check|show|tell|give|send|add|avoid|skip|stop|start|begin|work|make|do|explain|summarize|report|plan|review|create|open|put|prefer|delegate|split|include|leave|let|be|speak|format|name|follow|install|build|deploy|update|document|comment|wait|confirm|merge|squash|rebase)\b)/i;
// "The header should always stay visible" describes the product, whatever its verb.
const SUBJECT_EN =
  /^(?:the|this|that|our|your|its?|all|users?|customers?|each|every)\s+((?:[\w-]+\s+)*?)(?:should|must|shall|needs? to|ha(?:s|ve) to)\b/i;
const WORK_SUBJECT_EN =
  /(?:messages?|commits?|answers?|repl(?:y|ies)|responses?|reports?|summar(?:y|ies)|comments?|prs?|pull requests?|branches|reviews?|explanations?|plans?|code)\s*$/i;
const PRODUCT_SUBJECT_KO =
  /([가-힣A-Za-z0-9]+?)(?:은|는|이|가|을|를)\s+(?:항상|매번|언제나|절대로?|기본(?:값)?으로)/;
const OWN_SUBJECT_KO = /^(?:너|넌|네|봇|나|난|내|저|우리)$/;
const WORK_SUBJECT_KO =
  /(?:커밋|브랜치|PR|풀\s?리퀘스트)\s?(?:메시지|이름|제목|설명|본문)[은는이가을를]\s/i;

// "디자인은 opus로": the work a rule is about, named as its topic.
const DESIGN_TOPIC = /디자인\s*(?:작업|업무|일)?(?:은|는|엔|에는|에선|에서는)(?=\s)/;
const EVERY_WORK_TOPIC =
  /^(?:(?:모든|매|전체|새|새로운|내|이|이번|우리)\s?)?(?:작업|세션|대화|봇|프로젝트|일|모델|(?:추론|생각)\s?(?:강도|수준)?|기본|너|넌|나|난|저)(?:에서|에|을|를)?\s?(?:은|는|도|마다|할\s?(?:때|땐)(?:는|마다)?)?\s+/;
const OTHER_CONDITION =
  /(?:때|땐)(?:는|에는|엔|마다)?(?=[\s,])|경우|(?:^|\s)[가-힣A-Za-z]+(?:은|는|엔|에는|에선|에서는)\s|\b(?:when(?:ever)?|every time|each time|if|while|for)\b/i;

/**
 * The work an instruction is about: all of it, design, or something only its words say. A model is
 * chosen before an agent reads those words, so Stego can only follow the first two by itself.
 */
export function workRuleOccasion(text: string): "every" | "design" | "other" {
  if (DESIGN_CONDITION.test(text) || DESIGN_TOPIC.test(text)) return "design";
  if (/[가-힣]\s?때마다/.test(text) && !/(?:^|\s)(?:작업|일)\s?할\s?때마다/.test(text))
    return "other";
  const named = SPOKEN_NAMES.reduce((words, [spoken, name]) => words.replace(spoken, name), text);
  const families = MODEL_FAMILIES.join("|");
  // "이 프로젝트는 opus로 하고, 큰 작업은 나눠서 해줘": only the part with the model counts.
  const parts = named.split(/(?<=[하쓰두]고),?\s+/);
  const rest = (parts.find((part) => new RegExp(families, "i").test(part)) ?? named)
    .replace(LASTING, " ")
    .replace(HABITUAL, " ")
    .trim()
    .replace(EVERY_WORK_TOPIC, "")
    // "opus는 max로" is about the model itself.
    .replace(new RegExp(`(?:${families})[\\d.\\s-]*(?:은|는)\\s`, "gi"), " ")
    .replace(
      /\bfor (?:all|every|each|any) (?:\w+ )?(?:work|tasks?|sessions?|projects?|bots?)\b/gi,
      " ",
    );
  return OTHER_CONDITION.test(rest) ? "other" : "every";
}

const DESIGN_REQUEST =
  /디자인\s*(?:좀|을|를|도|부터)?\s*(?:다시\s*|새로\s*)?(?:해|하|작업|개선|개편|변경|바꿔|수정|고쳐|손봐|시안|만들|잡아|짜|부탁)|(?:화면|UI|UX|페이지|레이아웃)\s*(?:을|를)?\s*(?:개선|꾸며|그려|만들|바꿔)|\b(?:redesign|restyle|design (?:a |an |the |my |our )?(?:new |better )?(?:ui|page|screen|layout|dashboard|website|logo|interface)|(?:improve|polish|refresh) (?:the |my |our )?(?:\w+ )?(?:ui|design|layout))\b/i;
const NO_DESIGN_REQUEST =
  /디자인\s*(?:은|을)?\s*(?:하지\s*마|말고|제외|건드리지)|\b(?:skip|without|don't|do not) (?:the )?(?:re)?design\b/i;

export const isDesignRequest = (text: string) =>
  DESIGN_REQUEST.test(text) && !NO_DESIGN_REQUEST.test(text);

/** Splits where one request ends and the next begins, also when no full stop marks it. */
function sentencesOf(text: string): string[] {
  return text
    .split(/\r?\n|(?<=[.!?。])\s+/)
    .flatMap((line) =>
      line.split(
        /(?<=(?:줘|줘요|세요|해|자|다|요|마|라)[,.]?)\s+(?=(?:그리고|또|참고로|그럼|일단|이번엔|이번에는|지금은|앞으로|이제부터|다음부터)(?:는|도)?[\s,])/,
      ),
    )
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

function ownWords(text: string): string {
  const prose = text
    .replace(/```[\s\S]*?(?:```|$)/g, "\n")
    .replace(/^\s*>.*$/gm, "")
    .replace(/<([a-z][\w-]*)[^>]*>[\s\S]*?<\/\1>/gi, "\n");
  return prose.length <= PASTED_LENGTH
    ? prose
    : `${prose.slice(0, OWN_WORDS_LENGTH)}\n${prose.slice(-OWN_WORDS_LENGTH)}`;
}

function isStandingInstruction(sentence: string): boolean {
  const lasting = LASTING.test(sentence);
  if (REMEMBER.test(sentence)) return true;
  if (!lasting && !HABITUAL.test(sentence) && !DESIGN_CONDITION.test(sentence)) return false;
  if (
    /[?？]$/.test(sentence) &&
    !/(?:줄래|주실래요|줄 수 있어)[?？]$|^(?:can|could|would|will) you\b/i.test(sentence)
  ) {
    return false;
  }
  // What makes it last is no work of its own: "for every task, show a checkbox".
  const asked = sentence
    .replace(/^(?:if|when)\b[^,]*,/i, "")
    .replace(LASTING, " ")
    .replace(HABITUAL, " ");
  if (!WORK.test(asked)) return false;
  if (/[가-힣]/.test(sentence)) {
    const words = sentence.replace(/[\s.!?~ㅋㅎㅠ^)]+$/u, "");
    if (!DIRECTIVE_KO.test(words) || REPORT_KO.test(words)) return false;
    if (PRODUCT_RESULT_KO.test(words) || (!lasting && LOOK_INTO_KO.test(words))) return false;
    const subject = PRODUCT_SUBJECT_KO.exec(sentence)?.[1];
    if (lasting || subject === undefined || WORK_SUBJECT_KO.test(sentence)) return true;
    return OWN_SUBJECT_KO.test(subject) || WORK.test(subject);
  }
  const subject = SUBJECT_EN.exec(sentence.replace(LASTING, " ").replace(LEAD_EN, ""))?.[1];
  if (subject !== undefined) return WORK_SUBJECT_EN.test(subject);
  // The request stands after a "whenever you commit,". Without a comma there is only a report.
  const request = /^(?:whenever|every time|each time)\b/i.test(sentence)
    ? sentence.replace(/^[^,]*(?:,|$)/, "")
    : asked;
  return DIRECTIVE_EN.test(request.replace(LEAD_EN, ""));
}

/**
 * The sentences in a message that tell an agent how to work from now on, in the user's words.
 * It leans towards missing one: a card for an ordinary request is worse than none.
 */
export function findStandingInstructions(text: string): ReadonlyArray<string> {
  if (![LASTING, HABITUAL, REMEMBER, DESIGN_CONDITION].some((marker) => marker.test(text)))
    return [];
  // A command's arguments are for that command, and a harness prompt is not the user's writing.
  if (/^\s*(?:\/|\[Harness Mode)/.test(text)) return [];
  const found: string[] = [];
  for (const sentence of sentencesOf(ownWords(text))) {
    const words = sentence
      .replace(/^(?:[-*•]|\d+[.)])\s+/, "")
      .replace(/^(?:그리고|또|참고로|아|and|also|plus)[,\s]+/i, "")
      .replace(/[\s~ㅋㅎㅠ^]+$/u, "");
    if (words.length > WORK_RULE_TEXT_MAX_LENGTH || !isStandingInstruction(words)) continue;
    if (!found.includes(words)) found.push(words);
    if (found.length === INSTRUCTIONS_PER_MESSAGE_MAX) break;
  }
  return found;
}

const SPOKEN_NAMES: ReadonlyArray<readonly [RegExp, string]> = [
  [/오퍼스|오푸스/g, "opus"],
  [/소네트|소넷/g, "sonnet"],
  [/하이쿠/g, "haiku"],
  [/페이블/g, "fable"],
  [/제미나이|제미니/g, "gemini"],
  [/지피티/g, "gpt"],
  [/그록/g, "grok"],
];
// Names people use for a model without its version.
const MODEL_FAMILIES = [
  "opus",
  "sonnet",
  "haiku",
  "fable",
  "gemini",
  "gpt",
  "grok",
  "deepseek",
  "qwen",
  "kimi",
  "glm",
];
const NEGATED =
  /(?:쓰지|하지|사용하지|맡기지|시키지|띄우지|돌리지|나누지)\s?(?:마|말|않)|말고|없이|금지|안\s?(?:쓰|써|돼|되)|\b(?:don't|do not|never|no|without|avoid|stop)\b/i;
const DELEGATION =
  /(?:서브|하위|보조)\s?에이전트|헬퍼|위임|병렬(?:로|\s?작업|\s?에이전트)|나눠서\s?(?:맡|시키|시켜|진행|작업)|\b(?:sub-?agents?|helpers?|delegat\w*|parallel agents?|in parallel)\b/i;
const SWARM = /스웜|\bswarms?\b/i;

const EFFORT_LEVELS: ReadonlyArray<readonly [string, string]> = [
  ["xhigh", "xhigh|x-high|extra high|엑스하이"],
  ["minimal", "minimal|최소"],
  ["medium", "medium|중간|보통|미디엄"],
  ["high", "high|높[게음은]|하이"],
  ["low", "low|낮[게음은]|로우"],
  ["max", "max(?:imum)?|최대|최고|맥스"],
];
const EFFORT_WORD =
  "effort|이펙트|에포트|추론(?:\\s?강도)?|생각(?:\\s?(?:수준|강도))?|reasoning|thinking";

function effortOf(sentence: string, modelTerm: string | null): string | null {
  for (const [level, words] of EFFORT_LEVELS) {
    const near = new RegExp(
      `(?:${EFFORT_WORD})[^.\\n]{0,10}?(?:${words})(?![a-z])|(?<![a-z])(?:${words})\\s?(?:${EFFORT_WORD})`,
      "i",
    );
    if (near.test(sentence)) return level;
    if (modelTerm === null) continue;
    const after = sentence.slice(sentence.indexOf(modelTerm) + modelTerm.length);
    if (new RegExp(`^[\\s·,/]*(?:모델\\s?)?(?:${words})(?![a-z])`, "i").test(after)) return level;
  }
  return null;
}

const spaced = (name: string) =>
  name
    .toLowerCase()
    .replace(/[-_\s]+/g, " ")
    .trim();

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The name as its own word; a Korean particle may follow it directly. */
const mentions = (sentence: string, name: string) =>
  // Hundreds of skills are looked for, and nearly none of them is named.
  sentence.toLowerCase().includes(name.toLowerCase()) &&
  new RegExp(`(?<![a-z0-9])${escaped(name)}(?![a-z0-9])`, "i").test(sentence);

function modelOf(
  sentence: string,
  models: WorkPreferenceCatalog["models"],
): { model: ModelSelection | null; unknown: string | null; term: string | null } {
  const none = { model: null, unknown: null, term: null };
  const words = spaced(sentence);
  const named = new Map<string, WorkPreferenceCatalog["models"][number]>();
  for (const model of models) {
    for (const name of [model.name, model.slug, ...(model.aliases ?? [])]) {
      const term = spaced(name);
      // "auto" and "default" are models of some providers, and ordinary words everywhere else.
      if (term.length < 4 || /^(?:auto|default)$/.test(term) || !mentions(words, term)) continue;
      if (!named.has(term)) named.set(term, model);
    }
  }
  const longest = [...named].sort(([left], [right]) => right.length - left.length);
  const exact = longest.filter(
    ([term]) => !longest.some(([other]) => other !== term && other.includes(term)),
  );
  const slugs = new Set(exact.map(([, model]) => model.slug));
  if (slugs.size === 1) {
    const [term, model] = exact[0]!;
    return { model: { instanceId: model.instanceId, model: model.slug }, unknown: null, term };
  }
  // Two models in one sentence each have a job; a rule can only carry one of them, so neither.
  if (slugs.size > 1) return none;
  const families = MODEL_FAMILIES.filter((family) => mentions(words, family));
  const family = families.length === 1 ? families[0] : undefined;
  if (family === undefined) return none;
  // "Opus 9" is not the Opus on offer, and must not quietly become it.
  const versioned = new RegExp(`${family}[\\s-]?(\\d+(?:\\.\\d+)*)`, "i").exec(sentence);
  const offered = models.find((model) => spaced(`${model.name} ${model.slug}`).includes(family));
  if (offered === undefined || versioned !== null) {
    return { model: null, unknown: versioned?.[0] ?? family, term: family };
  }
  return {
    model: { instanceId: offered.instanceId, model: offered.slug },
    unknown: null,
    term: family,
  };
}

const NOT_A_SKILL =
  /^(?:the|a|an|this|that|which|new|my|your|any|all|no|use|using|with|of|and|or)$/i;

function skillsOf(sentence: string, skills: WorkPreferenceCatalog["skills"]): string[] {
  const found = new Set<string>();
  const known = (name: string) =>
    skills.find(
      (skill) =>
        spaced(skill.name) === spaced(name) ||
        (skill.displayName !== undefined && spaced(skill.displayName) === spaced(name)),
    )?.name;
  for (const [, name] of sentence.matchAll(/(?<![\w/])[$/]([A-Za-z][\w:-]*)/g)) {
    const skill = known(name!);
    if (skill !== undefined) found.add(skill);
  }
  for (const match of sentence.matchAll(
    /([A-Za-z][\w:-]*(?:\s[A-Za-z][\w:-]*)?)\s?(?:스킬|skills?\b)|\bskill\s([A-Za-z][\w:-]*)/gi,
  )) {
    const phrase = match[1] ?? match[2]!;
    const last = phrase.split(/\s/).at(-1)!;
    const name = known(phrase) ?? known(last) ?? last;
    if (!NOT_A_SKILL.test(name)) found.add(name);
  }
  // A hyphenated name is nobody's ordinary word, so it needs no "skill" beside it.
  for (const { name } of skills) {
    if (/[-:]/.test(name) && mentions(spaced(sentence), spaced(name))) found.add(name);
  }
  return [...found].slice(0, 5);
}

/** What an instruction asks for beyond its words. The user still agrees to each on its own. */
export function readWorkRuleAsks(
  instruction: string,
  catalog: WorkPreferenceCatalog,
): WorkRuleAsks {
  const sentence = SPOKEN_NAMES.reduce(
    (text, [spoken, name]) => text.replace(spoken, name),
    instruction,
  )
    .toLowerCase()
    .replace(/(?:클로드|claude)\s+(\d+(?:\.\d+)*)\s+(opus|sonnet|haiku)\b/g, "claude $2 $1");
  const negated = NEGATED.test(sentence);
  const { model, unknown, term } = negated
    ? { model: null, unknown: null, term: null }
    : modelOf(sentence, catalog.models);
  return {
    skills: negated ? [] : skillsOf(sentence, catalog.skills),
    model,
    unknownModel: unknown,
    effort: negated ? null : effortOf(sentence, term),
    delegation: !negated && DELEGATION.test(sentence),
    swarm: !negated && SWARM.test(sentence),
  };
}

/** Equal for an instruction said again in other spacing, punctuation or politeness. */
export function workRuleTextKey(text: string): string {
  return text
    .toLowerCase()
    .replace(new RegExp(LASTING.source, "gi"), "")
    .replace(new RegExp(HABITUAL.source, "gi"), "")
    .replace(/(?:해\s?주세요|해줘요?|하세요|해라|해요|주세요|줘요?)(?=[\s.!~]*$)/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

/**
 * What `don't ask again` covers: the same skill, model or helpers for the same work, or else the
 * same words.
 */
export function workRuleTopic(text: string, asks: WorkRuleAsks): string {
  const occasion = workRuleOccasion(text);
  if (occasion === "other") return `text:${workRuleTextKey(text)}`;
  const parts = [
    ...asks.skills.map((skill) => `skill:${skill}`),
    ...(asks.model ? [`model:${asks.model.model}`] : []),
    ...(asks.unknownModel ? [`model:${asks.unknownModel}`] : []),
    ...(asks.effort ? [`effort:${asks.effort}`] : []),
    ...(asks.delegation ? ["delegation"] : []),
    ...(asks.swarm ? ["swarm"] : []),
  ].sort();
  if (parts.length > 0 && occasion === "design") parts.unshift("design");
  return parts.length > 0 ? parts.join("|") : `text:${workRuleTextKey(text)}`;
}
