import { parseGoalCommand } from "@stego-dev/contracts";
import { opensWithCommand } from "@stego-dev/shared/stegoCommands";
import { plainWords } from "@stego-dev/shared/workLinks";

const CARRY_ON_LENGTH = 24;
// Said on its own, each of these only moves the work before it along.
const CARRY_ON =
  /^(?:(?:네|넵|넹|예|응|어|ㅇㅇ|ㅇㅋ|ㄱㄱ|그래|좋아|좋아요|좋습니다|알겠어|알겠습니다|오케이|확인|감사|감사합니다|고마워|고마워요|굿|안녕|안녕하세요|하이|계속|이어서|진행|진행해|진행해줘|진행하자|진행시켜|시작|시작해|그대로|그렇게|해줘|해|하자|부탁해|부탁해요|추천대로|추천안으로|승인|동의|아니|아니요|괜찮아|됐어|\d{1,2}번?(?:으로|로)?|[a-d](?:안|로)?|ok|okay|yes|yep|yeah|sure|go|go ahead|go on|continue|proceed|resume|keep going|please|do it|sounds good|lgtm|looks good|good|great|thanks|thank you|thx|hi|hello|hey|no|nope|not now|stop|approved?|as recommended)(?:[\s,.!~ㅋㅎㅠ^]+|$))+$/iu;

/** A reply that only carries the work before it further, such as "네, 진행해" or "go on". */
export function carriesOn(text: string): boolean {
  const words = text.trim();
  // A declined proposal reaches a bot in these words.
  if (words === "Not now. Go on without it." || words === "/goal resume") return true;
  if (words.length > CARRY_ON_LENGTH) return false;
  if (
    /^(?:(?:일단|이쪽은|이건|그건|그럼|지금은)\s*)*그대로\s*두(?:자|세요|고|어|면 돼|죠)[.! ]*$|^이어서\s*진행해\s*줘(?:\s*그\s*전에\s*하던\s*거)?[.! ]*$/u.test(
      words,
    )
  )
    return true;
  return words === "" || CARRY_ON.test(words);
}

const HOUSEKEEPING_COMMANDS = ["clear", "compact", "context", "cost", "logout"];

/** A command that only looks after the conversation, such as `/compact`: it asks for no work. */
export function isHousekeeping(text: string): boolean {
  const goal = parseGoalCommand({ text });
  return goal === null
    ? HOUSEKEEPING_COMMANDS.some((name) => opensWithCommand(text, name))
    : goal.type !== "set" && goal.type !== "resume";
}

const CLOSING_LENGTH = 200;
const TOO_SHORT_ALONE = 40;

/**
 * One or two sentences that say what came of the work: the first an answer opens with, since
 * agents put the result there. Headings, code and tables name parts of it and are passed over.
 */
export function closingWords(answer: string): string | null {
  const prose = answer.replace(/```[\s\S]*?(?:```|$)/g, "\n").replace(/<!--[\s\S]*?-->/g, "");
  const sentences: Array<string> = [];
  let length = 0;
  for (const line of prose.split(/\r?\n/)) {
    if (/^\s*(?:#{1,6}\s|\||[-=*_]{3,}\s*$|!\[)/.test(line)) continue;
    // A line that is only bold is a heading too.
    if (/^\s*\*\*[^*]+\*\*:?\s*$/.test(line)) continue;
    for (const part of line.split(/(?<=[.!?。])\s+/)) {
      const sentence = plainWords(part);
      if (!/\p{L}{2}/u.test(sentence)) continue;
      sentences.push(sentence);
      length += sentence.length + 1;
      if (sentences.length === 2 || length > TOO_SHORT_ALONE) {
        const closing = sentences.join(" ");
        return closing.length <= CLOSING_LENGTH
          ? closing
          : `${closing.slice(0, CLOSING_LENGTH - 1).trimEnd()}…`;
      }
    }
  }
  return sentences.length === 0 ? null : sentences.join(" ");
}
