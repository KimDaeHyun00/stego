/** What each field of a note has to have, or must not have. */
export interface Checks {
  readonly has?: Readonly<Record<string, RegExp>>;
  readonly lacks?: Readonly<Record<string, RegExp>>;
}

/** A note by field in plain text, where a step reads "[x] Copy the images" or "[ ] …" while open. */
const fieldsOf = (note: object): Readonly<Record<string, string>> =>
  Object.fromEntries(
    Object.entries(note).map(([field, value]) => [
      field,
      Array.isArray(value)
        ? value.map(({ done, text }) => `[${done ? "x" : " "}] ${text}`).join("\n")
        : String(value),
    ]),
  );

/** What is wrong with a note, or nothing. */
export function problemsOf(note: object | null, { has, lacks }: Checks): ReadonlyArray<string> {
  if (note === null) return ["no note"];
  const fields = fieldsOf(note);
  const failing = (checks: Checks["has"], wanted: boolean) =>
    Object.entries(checks ?? {}).filter(
      ([field, pattern]) => pattern.test(fields[field] ?? "") !== wanted,
    );
  return [
    ...failing(has, true).map(([field, pattern]) => `${field} lacks ${pattern}: ${fields[field]}`),
    ...failing(lacks, false).map(([field, pattern]) => `${field} has ${pattern}: ${fields[field]}`),
  ];
}
