/** What a suggested reply has to be. */
export interface Checks {
  readonly has?: RegExp;
  readonly lacks?: RegExp;
  /** Nothing should be suggested, unless it is something `or` allows. */
  readonly empty?: boolean;
  readonly or?: RegExp;
}

/** What is wrong with a reply, or nothing. Null stands for no suggestion. */
export function problemsOf(
  reply: string | null,
  { empty = false, has, lacks, or }: Checks,
): ReadonlyArray<string> {
  if (empty) return reply === null || or?.test(reply) ? [] : [`should be empty: ${reply}`];
  if (reply === null) return has === undefined ? [] : ["no reply"];
  return [
    ...(has?.test(reply) === false ? [`lacks ${has}: ${reply}`] : []),
    ...(lacks?.test(reply) ? [`has ${lacks}: ${reply}`] : []),
  ];
}
