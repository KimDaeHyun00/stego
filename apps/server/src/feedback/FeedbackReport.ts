import { AgentFeedbackKind, AgentFeedbackTrace } from "@stego-dev/contracts";
import { resolveT3McpToolId } from "@stego-dev/shared/stegoMcpToolPresentation";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";

// Code points, as the scrubber caps them, so a valid input stays a valid report after redaction.
const FeedbackText = Schema.String.check(Schema.isMaxCodePoints(300));

/** Turns the outline of a requested report covers at least. */
export const FEEDBACK_TRACE_TURNS = 5;

const reportFields = {
  kind: AgentFeedbackKind,
  subject: Schema.String.annotate({
    description: "Stego tool name, `stego` command, or `general`.",
  }),
  expected: FeedbackText,
  actual: FeedbackText,
  workaround: FeedbackText.annotate({ description: "What you did instead, or empty." }),
  // Annotate before the default: an annotation after it never reaches the JSON schema.
  userRequested: Schema.Boolean.annotate({ description: "The user asked for this report." }).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(false)),
  ),
};

export const FeedbackInput = Schema.Struct({
  ...reportFields,
  turns: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))
    .annotate({
      description: "How many recent turns, counting this one, the problem spans.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(1))),
});

export const FeedbackTrace = AgentFeedbackTrace;
export type FeedbackTrace = AgentFeedbackTrace;

const storedFields = {
  id: Schema.String,
  threadId: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  source: Schema.Literals(["mcp", "cli"]),
  sent: Schema.Boolean,
};

export const FeedbackReport = Schema.Struct({
  ...reportFields,
  ...storedFields,
  trace: Schema.NullOr(FeedbackTrace),
});

/** What `stego_feedback` answers: the report, with only the size of what its trace attached. */
export const FeedbackSubmitResult = Schema.Struct({
  ...reportFields,
  ...storedFields,
  trace: Schema.NullOr(FeedbackTrace.mapFields(Struct.omit(["entries"]))),
});

export const FEEDBACK_AWAITING_APPROVAL_NOTE =
  "The user sees this report in a card and chooses there whether to send it and whether to include the conversation. Nothing is sent until they do, and you will not learn their choice. Do not wait for it or send it another way. Call again only if the user asks to change it; that shows a new card.";

/** What `stego_feedback` answers for a requested report: shown to the user, not yet sent. */
export const FeedbackAwaitingApproval = Schema.Struct({
  status: Schema.Literal("awaiting_approval"),
  note: Schema.String,
});
export type FeedbackAwaitingApproval = typeof FeedbackAwaitingApproval.Type;

export const FEEDBACK_OFF_MESSAGE =
  "Agent feedback is off. Turn it on in Stego under Settings > Labs, then try again.";

export class FeedbackOffError extends Schema.TaggedError<FeedbackOffError>()(
  "FeedbackOffError",
  {},
) {
  override get message() {
    return FEEDBACK_OFF_MESSAGE;
  }
}

export type FeedbackSource = "mcp" | "cli";

// Requested reports count when their card is shown, unprompted ones when stored.
export const MAX_REPORTS_PER_TURN = 3;
// Reports from no turn, such as `t3 feedback`, have no turn to count in.
export const MAX_REPORTS_OUTSIDE_TURNS_PER_HOUR = 10;

// One machine sends a problem (a subject and the failed call it follows) once in this long, so a
// day's reports of a problem count machines. Repeats are kept here and not sent.
export const REPEAT_REPORT_WINDOW_HOURS = 24;

export class FeedbackLimitError extends Schema.TaggedError<FeedbackLimitError>()(
  "FeedbackLimitError",
  { scope: Schema.Literals(["turn", "hour", "cards"]) },
) {
  override get message() {
    switch (this.scope) {
      case "turn":
        return `This turn already sent ${MAX_REPORTS_PER_TURN} agent feedback reports; nothing was sent.`;
      case "cards":
        return `This turn already showed the user ${MAX_REPORTS_PER_TURN} agent feedback reports to approve; nothing was shown.`;
      case "hour":
        return `This machine already sent ${MAX_REPORTS_OUTSIDE_TURNS_PER_HOUR} agent feedback reports outside a turn in the last hour; nothing was sent.`;
    }
  }
}

export class FeedbackNotRequestedError extends Schema.TaggedError<FeedbackNotRequestedError>()(
  "FeedbackNotRequestedError",
  { source: Schema.Literals(["mcp", "cli"]) },
) {
  override get message() {
    return this.source === "cli"
      ? "Agent feedback is set to When I ask: ask your agent in a thread to send it, so you can approve what is sent."
      : "Agent feedback is set to When I ask: send a report only when the user asks for one.";
  }
}

export class FeedbackStorageError extends Schema.TaggedError<FeedbackStorageError>()(
  "FeedbackStorageError",
  { cause: Schema.Defect() },
) {
  override get message() {
    return "Could not save agent feedback.";
  }
}

/** The MCP client label `stego feedback` signs in with, so its reports count as `cli`. */
export const FEEDBACK_CLI_CLIENT_LABEL = "stego feedback cli";

/** Listed `stego` command paths a report may name. */
const T3_CLI_COMMANDS: ReadonlyArray<string> = [
  "stego",
  "stego help",
  "stego serve",
  "stego app",
  "stego pair",
  "stego auth",
  "stego auth connect-device",
  "stego auth connect-device approve",
  "stego auth connect-device list",
  "stego auth connect-device revoke",
  "stego auth pairing",
  "stego auth pairing create",
  "stego auth pairing list",
  "stego auth pairing revoke",
  "stego auth session",
  "stego auth session issue",
  "stego auth session list",
  "stego auth session revoke",
  "stego environment",
  "stego environment name",
  "stego environment link",
  "stego environment list",
  "stego environment unlink",
  "stego browser",
  "stego browser setup",
  "stego project",
  "stego project add",
  "stego project remove",
  "stego project rename",
  "stego thread",
  "stego thread list",
  "stego thread start",
  "stego thread send",
  "stego thread show",
  "stego feedback",
  "stego feedback list",
  "stego workflow",
  "stego workflow start",
  "stego workflow list",
  "stego workflow show",
  "stego workflow resume",
  "stego workflow cancel",
  "stego workflow signal",
  "stego workflow withdraw",
  "stego workflow questions",
  "stego workflow hooks",
  "stego workflow store",
  "stego workflow store list",
  "stego workflow store set",
  "stego workflow store delete",
  "stego up",
  "stego status",
  "stego service",
  "stego service install",
  "stego service restart",
  "stego service uninstall",
  "stego service status",
  "stego service protect",
  "stego update",
  "stego install",
  "stego uninstall",
  "stego theme",
  "stego theme set",
  "stego theme clear",
  "stego theme show",
  "stego trace",
  "stego trace summary",
  "stego doctor",
  "stego policy",
  "stego policy show",
  "stego policy check",
  "stego policy templates",
  "stego policy settings",
  "stego triage",
  "stego connect",
  "stego connect link",
  "stego connect login",
  "stego connect logout",
  "stego connect publish",
  "stego connect request",
  "stego connect request status",
  "stego connect request cancel",
  "stego connect status",
  "stego connect unlink",
];

export type FeedbackInput = typeof FeedbackInput.Type;
export type FeedbackReport = typeof FeedbackReport.Type;

// The shared resolver knows the presented tools; the prefix covers the rest, such as these.
// Codex also registers `stego-direct` for T3 tools it keeps out of Code Mode. Bare tool names
// keep their `stego_` word: only a wrapped (`mcp__stego__`) or namespaced (`stego.`) form strips.
const T3_PREFIX =
  /^(?:mcp__(?:stego|t3[-_]?code)(?:[-_]direct)?__|(?:stego|t3[-_]?code)(?:[-_]direct)?[.:/])/iu;

/** The bare name of a registered T3 tool however a provider prefixed it, else undefined. */
export const resolveT3ToolName = (name: string, toolNames: ReadonlyArray<string>) => {
  const tool = resolveT3McpToolId(name) ?? name.replace(T3_PREFIX, "");
  if (toolNames.includes(tool)) return tool;
  // OpenCode 2 prefixes tools with `stego-<thread>_`, underscores and all: the longest name wins.
  if (!/^stego-/iu.test(name)) return undefined;
  return toolNames
    .filter((candidate) => name.endsWith(`_${candidate}`))
    .toSorted((a, b) => b.length - a.length)[0];
};

/**
 * The stored subject: a T3 tool, a `stego` command, or `general` for anything else. An agent names
 * what it had trouble with, such as a bundled CLI; refusing that loses the report, and storing it
 * would send its free text.
 */
export const resolveFeedbackSubject = (value: string, toolNames: ReadonlyArray<string>) => {
  const subject = value.trim();
  if (T3_CLI_COMMANDS.includes(subject)) return subject;
  return resolveT3ToolName(subject, toolNames) ?? "general";
};
