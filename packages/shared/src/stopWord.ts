// A Korean request takes its adverbs on either side and one of many endings; the other languages
// have few enough ways to say it to name them.
const KOREAN_ADVERB =
  "지금|당장|바로|얼른|빨리|일단|이제|잠깐|제발|그냥|좀|다|모두|전부|모든|일|작업|하던 ?거";
const KOREAN_ENDING = "해|하|줘|주|둬|두|봐|라|자|요|세요|시오";
const KOREAN_STOP = new RegExp(
  `^(?:(?:${KOREAN_ADVERB}) ?)*(?:멈[춰추춤]|그만|중지|중단|정지|스톱|스탑)` +
    `(?: ?(?:${KOREAN_ENDING}|${KOREAN_ADVERB}))*$`,
  "u",
);

const STOP_WORDS: ReadonlySet<string> = new Set(
  [
    "/stop|stop|stop it|stop that|stop now|stop please|please stop|stop working|stop everything",
    "stop all|stop all work|halt|abort",
    "停|停止|停下|停下来|停下來|停一下|快停|中止|住手|别做了|別做了|全部停止",
    "止めて|止めてください|止まって|止まれ|やめて|やめてください|ストップ|今すぐ止めて|全部止めて",
    "para|parar|pare|detente|detén|deténte|alto|basta|chega",
    "arrête|arrete|arrêtez|arretez|arrête tout",
    "stopp|anhalten|aufhören|hör auf|sofort stoppen",
    "стоп|остановись|остановитесь|остановить|хватит|прекрати|прекратить",
    "zatrzymaj|zatrzymaj się|przestań|dość|sluta|stanna|avbryt",
  ].flatMap((words) => words.split("|")),
);

const ALL =
  /(?:^|[ 를을])(?:다|모두|전부|모든)(?: |$)|\b(?:all|everything|tout|todo|tudo|alles|wszystko|allt|all work)\b|全部|всё|все\b/u;

/**
 * What a message that says only "stop" means: the work at hand, or all there is. It must not wait
 * behind that work. What belongs to a longer sentence, such as "stop the server", is for the bot to
 * understand, and undefined here.
 */
export function stopWord(text: string): "work" | "all" | undefined {
  const said = text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}/]+/gu, " ")
    .trim();
  if (said.length > 40 || !(STOP_WORDS.has(said) || KOREAN_STOP.test(said))) return undefined;
  return ALL.test(said) ? "all" : "work";
}
