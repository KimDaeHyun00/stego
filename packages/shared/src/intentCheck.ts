/**
 * What a request leaves open that would be costly to guess wrong: which things go away, where a
 * release goes, which database changes, how much code is rewritten, or what "better" means.
 */
export type IntentGap = "deletion" | "release" | "database" | "rewrite" | "direction";

// A longer request says enough about itself; asking about it would only get in the way.
const SHORT_REQUEST_LENGTH = 240;
const BARE_REQUEST_LENGTH = 30;

// A path, code, quote, link, issue number or chip names what the request is about.
const NAMED_TARGET =
  /`[^`]+`|["“”「『][^"“”」』]{2,}["”」』]|https?:\/\/|\]\(|(?:^|\s)[@#$][\w가-힣]|(?:^|\s)[\w.-]+\/[\w./-]+|\b[\w-]+\.(?:[a-z]{1,4}|json|toml|yaml)\b/i;
const NAMED_PLACE =
  /로컬|개발\s?(?:서버|환경|DB)|테스트\s?(?:서버|환경|DB)|스테이징|미리\s?보기|프리뷰|베타|정식|운영|실서버|프로덕션|\b(?:local|dev|development|test|staging|preview|beta|prod|production|public|everyone|testflight)\b/i;
const LIMITED = /[가-힣\w]만(?:\s|$)|\bonly\b/i;

// "지우고 커밋해줘" is two requests, "로고 지워줘" is one.
const NEXT_REQUEST =
  /[.!?,;]*\n+|[.!?,;]+\s+|(?<=[가-힣]고)(?<![로광창참사재최중경]고)\s+|\s+(?:그리고|and then|and|then)\s+/i;

const LEAD_EN =
  "^(?:(?:please|now|then|also|ok(?:ay)?|just|go ahead and|can you|could you|would you|let's|you can)[,\\s]+)*";
// How a Korean request ends, so that "배포해도 되는지" and "삭제하는 기능" are not taken for one.
const POLITE_KO = "(?:줘요?|주세요|주라|주시\\S*|줄래\\S*|라|요|자|고|봐|버려\\S*|버리\\S*)";
const AFTER_VERB_KO = `(?:\\s?${POLITE_KO})?$`;
const AFTER_NOUN_KO = `(?:까지|도|는|만)?(?:\\s(?:좀|한번|바로|다시|지금))*(?:\\s?[해하](?:\\s?${POLITE_KO})?|\\s?(?:부탁|진행)\\S*)?$`;
const BETWEEN_KO =
  "(?:들)?(?:을|를|은|는|도|까지)?\\s*(?:(?:전부|모두|다|싹|모조리|일괄|좀|한\\s?번에|깨끗\\S*|그냥|바로|다시|지금|이제)\\s+)*";

const BROAD =
  /전부|모두|모든|전체|싹|통째로|모조리|처음부터|(?:^|\s)다(?=\s)|\b(?:all|everything|every|whole|entire|from scratch)\b/i;
// "Remove the shadow from every card" is one change in many places, not many things going away.
const EVERYWHERE =
  /(?:모든|전체)\s?\S*(?:에서|에\s?있는|의)(?=\s)|\b(?:from|in|on|across)\s+(?:all|every|each|the (?:whole|entire))\b.*$/i;
const LEFTOVER =
  /안\s?쓰는|사용\s?(?:안\s?하는|하지\s?않는)|필요\s?없는|불필요한|쓸모\s?없는|오래된|예전|\b(?:unused|old|stale|unneeded|obsolete)\b/i;

const DELETE_KO = `(?:(?:삭제|제거|초기화|정리|청소)${AFTER_NOUN_KO}|(?:지워|지우|날려|날리|없애|비워|비우|치워|치우)${AFTER_VERB_KO})`;
const DELETE_EN = `${LEAD_EN}(?:delete|remove|wipe|purge|erase|clear(?: out)?|clean(?:\\s?up)?|get rid of|trash)\\s+`;
// Things that are gone for good. An import, a border or a comment is one undo away.
const LOSS_KO =
  "(?:파일|폴더|디렉[터토]리|데이터|기록|(?<!콘솔\\s?)로그|브랜치|워크트리|세션|대화|채팅|스레드|프로젝트|저장소|레포|사용자|유저|회원|계정|주문|백업|사진|영상|메일|메시지|문서|노트|기능|이슈|컨테이너|볼륨|것|거|건)";
const LOSS_EN =
  "\\b(?:files?|folders?|director(?:y|ies)|data|records?|(?<!console )logs?|branch(?:es)?|worktrees?|sessions?|conversations?|chats?|threads?|projects?|repos?|repositor(?:y|ies)|users?|accounts?|orders?|backups?|photos?|videos?|e?mails?|messages?|documents?|notes|features?|issues?|containers?|volumes?|stuff|things?)(?=$|\\s+(?:that|which|we|you|i|nobody|older|from|in|on|with|without|except)\\b)";
const DELETION = new RegExp(`${LOSS_KO}${BETWEEN_KO}${DELETE_KO}|${DELETE_EN}.*?${LOSS_EN}`, "i");
const DELETION_OF_ALL = new RegExp(
  `^(?:(?:이제|그냥|일단|그럼|이거|그거|좀)\\s+)*(?:전부|모두|다|싹|모조리|전체)\\s+(?:다\\s+)?${DELETE_KO}|${DELETE_EN}(?:everything|it all|them all|all(?: of (?:it|them|this|that))?(?=$))`,
  "i",
);

const RELEASE = new RegExp(
  [
    `(?:배포|출시|릴리[즈스]|퍼블리시)${AFTER_NOUN_KO}`,
    `^(?:(?:이제|그럼|이거|앱|어플|새\\s?버전|버전|업데이트|빌드|사이트|웹사이트)(?:을|를)?\\s*)*\\S*(?:스토어|마켓|서버)에\\s?(?:올려|올리)${AFTER_VERB_KO}`,
    `${LEAD_EN}(?:deploy|publish|release|ship)(?:\\s+(?:it|this|that|everything|now|again|today|the|a|new|latest|next|our|my|app|site|website|update|version|build|package|changes?|release|feature|project|server))*$`,
  ].join("|"),
  "i",
);

const DATABASE = new RegExp(
  [
    `(?:DB|디비|데이터\\s?베이스|마이그레이션|(?:DB|디비)\\s?(?:스키마|테이블)|[a-z_]+\\s?테이블)${BETWEEN_KO}(?:(?:실행|적용|초기화|변경|수정|삭제)${AFTER_NOUN_KO}|(?:돌려|돌리|밀어|밀|비워|비우|지워|지우|날려|날리|바꿔|바꾸)${AFTER_VERB_KO})`,
    `${LEAD_EN}(?:run|apply|execute)\\s+(?:(?:the|all|pending|latest|new|our|db|database)\\s+)*migrations?$`,
    `${LEAD_EN}(?:reset|wipe|clear|drop|delete|recreate|migrate|change)\\s+(?:(?:the|our|my|whole|entire)\\s+)*(?:database|db)(?:\\s+schema)?$`,
    `${LEAD_EN}(?:drop|truncate)\\s+(?:[a-z_]+\\s+){0,3}tables?$`,
  ].join("|"),
  "i",
);

// Nothing but the whole of the code is named: "README 처음부터 다시 써줘" says what it is about.
const REWRITE = new RegExp(
  [
    `^(?:(?:이제|그냥|일단|좀|이거|전부|모두|다|싹|모든|전체|통째로|처음부터|전반|코드|코드\\s?베이스|앱|어플|프로젝트|구조|로직|컴포넌트|모듈|사이트|웹사이트|시스템|프론트엔드|백엔드|서버|화면|UI)(?:적으로)?(?:을|를|의|도)?\\s*)+(?:(?:리팩[토터]링|재작성|재설계)${AFTER_NOUN_KO}|(?:다시|새로)\\s?(?:작성${AFTER_NOUN_KO}|(?:짜|만들어|만들|써)${AFTER_VERB_KO})|갈아\\s?엎어?${AFTER_VERB_KO})`,
    `${LEAD_EN}(?:refactor|rewrite|redo|rebuild|overhaul|modernize|redesign)(?:\\s+(?:everything|all|of|every|the|whole|entire|it|this|thing|code|code\\s?base|app|project|site|website|ui|frontend|backend|repo|components?|modules?|from scratch))+$`,
  ].join("|"),
  "i",
);

const VAGUE_GOAL =
  /^(?:(?:이거|이것|그거|저거|앱|사이트|웹사이트|페이지|화면|디자인|UI|코드|프로젝트|좀|더|그냥|전반적으로|전체적으로|전체|전부|알아서|한번)(?:을|를|도)?\s*)*(?:(?:더\s?)?(?:좋게|예쁘게|낫게|멋지게)\s?(?:해|만들|바꿔|고쳐)|개선|업그레이드|다듬|손봐|최적화|고쳐|수정|알아서\s?해|잘\s?해)\S{0,6}$|^(?:please\s+)?(?:make (?:it|this|the (?:app|site|ui|code|design)) (?:better|nicer|good|prettier|cleaner)|(?:improve|fix|polish|optimi[sz]e|upgrade|refactor)(?: (?:it|this|everything|the (?:whole |entire )?(?:app|site|ui|code|design|project)))?)$/i;

function gapIn(request: string): IntentGap | null {
  if (DATABASE.test(request)) return "database";
  if (RELEASE.test(request)) return "release";
  if (LIMITED.test(request)) return null;
  const spread = request.replace(EVERYWHERE, " ");
  if (
    DELETION_OF_ALL.test(spread) ||
    (DELETION.test(spread) && (BROAD.test(spread) || LEFTOVER.test(spread)))
  ) {
    return "deletion";
  }
  return BROAD.test(request) && REWRITE.test(request) ? "rewrite" : null;
}

/**
 * Reads only the user's own words, so it is instant and free. It leans towards null: a question
 * about an ordinary request costs more than one that is missed, which the agent can still ask.
 */
export function findIntentGap(request: string): IntentGap | null {
  const text = request.trim();
  if (text.length === 0 || text.length > SHORT_REQUEST_LENGTH || text.startsWith("/")) return null;
  // Asking about a deletion is not asking for one.
  if (
    /[?？]$/.test(text) &&
    !/(?:줄래|주실래요|수 있(?:어|나요))[?？]$|^(?:can|could|would) you\b/i.test(text)
  ) {
    return null;
  }
  if (NAMED_TARGET.test(text)) return null;
  const words = text.replace(/[\s.!?？~ㅋㅎㅠ^]+$/u, "");
  for (const part of words.split(NEXT_REQUEST)) {
    const gap = gapIn(part);
    // A place said anywhere holds for the whole request.
    if (gap !== null) {
      return (gap === "database" || gap === "release") && NAMED_PLACE.test(text) ? null : gap;
    }
  }
  return words.length <= BARE_REQUEST_LENGTH && VAGUE_GOAL.test(words) ? "direction" : null;
}
