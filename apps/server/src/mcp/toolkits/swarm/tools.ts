import {
  LIVE_SWARM_MAX_WORKING_LIMIT,
  LIVE_SWARM_POST_MAX_LENGTH,
  LIVE_SWARM_REPORT_MAX_LENGTH,
  LiveSwarmActivity,
  LiveSwarmMemberState,
  LiveSwarmPostKind,
  LiveSwarmStatus,
  LiveSwarmTaskState,
  NonNegativeInt,
  OrchestratorMcpFailure,
  OrchestratorMcpTarget,
  TrimmedNonEmptyString,
} from "@stego-dev/contracts";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import { DocumentText } from "../../../provider/DocumentText.ts";
import * as LiveSwarmService from "../../../swarm/LiveSwarmService.ts";
import * as LiveSwarmStore from "../../../swarm/LiveSwarmStore.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as OrchestratorMcpService from "../../OrchestratorMcpService.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  OrchestratorMcpService.OrchestratorMcpService,
  LiveSwarmService.LiveSwarmService,
  LiveSwarmStore.LiveSwarmStore,
  SecureRandom.SecureRandom,
];

/** Claude Code hides MCP tools behind a search; a swarm's agents need theirs from the first word. */
const FROM_THE_START = { "anthropic/alwaysLoad": true };

const MAX_BRIEF_LENGTH = 20_000;
const MAX_SAME_BRIEF = 8;

const SwarmId = Schema.optional(
  TrimmedNonEmptyString.annotate({
    description: "Only in your chat with the owner: which swarm. Default: your newest.",
  }),
);

// Everyone in a swarm works in its folder, so no other project or computer can be named.
const MemberTarget = OrchestratorMcpTarget.mapFields(Struct.omit(["environmentId", "projectId"]));
/** The model of a member: a `target` as in `delegate_task`, or one of the owner's list. */
const memberModel = {
  // Some providers send the whole target object as JSON text.
  target: Schema.optional(
    Schema.Union([MemberTarget, Schema.fromJsonString(MemberTarget)]).annotate({
      description:
        "Any provider and model, as in `delegate_task`. Default: yours. `model` is only for one your instructions list by name.",
    }),
  ),
  model: Schema.optional(TrimmedNonEmptyString),
};

const PlannedTask = Schema.Struct({
  id: Schema.optional(
    TrimmedNonEmptyString.annotate({ description: "An existing id changes that task." }),
  ),
  title: Schema.optional(TrimmedNonEmptyString),
  group: Schema.optional(Schema.String),
  owner: Schema.optional(
    Schema.String.annotate({ description: "A member's name. Empty: nobody's." }),
  ),
  state: Schema.optional(LiveSwarmTaskState),
  note: Schema.optional(Schema.String),
  waitingOn: Schema.optional(
    Schema.Array(TrimmedNonEmptyString).annotate({
      description:
        "Task ids or names it cannot go on without. When a task is done, it leaves here.",
    }),
  ),
});

const TaskLine = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  state: LiveSwarmTaskState,
  group: Schema.optional(Schema.String),
  owner: Schema.optional(Schema.String),
  waitingOn: Schema.optional(Schema.Array(Schema.String)),
  note: Schema.optional(Schema.String),
});

const SwarmStartTool = Tool.make("swarm_start", {
  description:
    "Start a swarm: a team of agents that you lead from a conversation of its own, so you stay free here. It reports to the owner by itself: end your turn instead of waiting.",
  parameters: Schema.Struct({
    goal: TrimmedNonEmptyString.check(Schema.isMaxLength(MAX_BRIEF_LENGTH)).annotate({
      description:
        "Everything the swarm has to know, in the owner's language: it sees nothing of this conversation.",
    }),
    atOnce: Schema.optional(
      Schema.Int.check(
        Schema.isBetween({ minimum: 1, maximum: LIVE_SWARM_MAX_WORKING_LIMIT }),
      ).annotate({ description: "How many members may work at the same time." }),
    ),
    approvePlan: Schema.optional(
      Schema.Boolean.annotate({
        description: "Hold the team until the owner approved it. Default: the owner's setting.",
      }),
    ),
  }),
  success: Schema.Struct({ swarm: Schema.String, status: LiveSwarmStatus, next: Schema.String }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [...dependencies, DocumentText],
})
  .annotate(Tool.Title, "Start a swarm")
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.onlySwarmMasters);

const SwarmPostTool = Tool.make("swarm_post", {
  description:
    "Write to the swarm's board. It reaches the people named in `to` by itself, also while they work, and wakes those who wait.",
  parameters: Schema.Struct({
    to: Schema.Array(TrimmedNonEmptyString).annotate({
      description:
        "Members or work groups by name, `lead`, `owner` for the person you work for, or `all` when everyone has to act on it: each one it wakes costs a turn.",
    }),
    body: TrimmedNonEmptyString.check(Schema.isMaxLength(LIVE_SWARM_POST_MAX_LENGTH)).annotate({
      description: "Short Markdown. `#12` points at post 12.",
    }),
    kind: Schema.optional(
      Schema.Literals(["message", "question"]).annotate({
        description: "`question` when you need an answer.",
      }),
    ),
    task: Schema.optional(TrimmedNonEmptyString.annotate({ description: "The task's id." })),
    swarm: SwarmId,
  }),
  success: Schema.Struct({ post: NonNegativeInt, to: Schema.Array(Schema.String) }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Post on the swarm's board")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(Tool.Meta, FROM_THE_START)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.onlySwarmVoices);

const SwarmReadTool = Tool.make("swarm_read", {
  description:
    "Read earlier posts, newest last. Long ones are cut: ask for them by number in `posts`. New posts to you arrive by themselves, so never poll.",
  parameters: Schema.Struct({
    posts: Schema.optional(
      Schema.Array(NonNegativeInt).annotate({ description: "These posts, in full." }),
    ),
    with: Schema.optional(
      TrimmedNonEmptyString.annotate({ description: "Only posts from or to this name." }),
    ),
    search: Schema.optional(TrimmedNonEmptyString),
    before: Schema.optional(
      NonNegativeInt.annotate({ description: "Only posts before this one." }),
    ),
    swarm: SwarmId,
  }),
  success: Schema.Struct({
    posts: Schema.Array(
      Schema.Struct({
        post: NonNegativeInt,
        from: Schema.String,
        to: Schema.Array(Schema.String),
        kind: LiveSwarmPostKind,
        at: Schema.String,
        task: Schema.optional(Schema.String),
        body: Schema.String,
        cut: Schema.optional(Schema.Boolean),
      }),
    ),
    older: Schema.Boolean,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Read the swarm's board")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(Tool.Meta, FROM_THE_START)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.onlySwarmVoices);

const SwarmStatusTool = Tool.make("swarm_status", {
  description: "See the swarm as it is now: its tasks, who is in it, and what each is doing.",
  parameters: Schema.Struct({ swarm: SwarmId }),
  success: Schema.Struct({
    swarm: Schema.String,
    title: Schema.String,
    status: LiveSwarmStatus,
    summary: Schema.optional(Schema.String),
    report: Schema.optional(Schema.String),
    openQuestion: Schema.optional(NonNegativeInt),
    tasks: Schema.Array(TaskLine),
    members: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        role: Schema.String,
        model: Schema.String,
        state: LiveSwarmMemberState,
        owns: Schema.optional(Schema.Array(Schema.String)),
        doing: Schema.optional(LiveSwarmActivity),
        failure: Schema.optional(Schema.String),
        lastWords: Schema.optional(Schema.String),
      }),
    ),
    posts: NonNegativeInt,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "See the swarm's state")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.onlySwarmVoices);

const SwarmTaskTool = Tool.make("swarm_task", {
  description:
    "Change one task of the swarm, or add one with a `title` and no `id`. Finishing a task tells whoever waited for it.",
  parameters: PlannedTask,
  success: TaskLine,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Change a task")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(Tool.Meta, FROM_THE_START)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.onlySwarmMembers);

const SwarmPlanTool = Tool.make("swarm_plan", {
  description:
    "Name the swarm and lay out its work. Call it again to add to the plan or to change tasks by id; what you leave out stays.",
  parameters: Schema.Struct({
    title: Schema.optional(
      TrimmedNonEmptyString.annotate({ description: "What the swarm is about, in 2 to 6 words." }),
    ),
    summary: Schema.optional(
      TrimmedNonEmptyString.annotate({ description: "What will be done, in a sentence or two." }),
    ),
    groups: Schema.optional(
      Schema.Array(
        Schema.Struct({ name: TrimmedNonEmptyString, about: Schema.optional(Schema.String) }),
      ).annotate({ description: "The parts of the work, for several members or tasks each." }),
    ),
    tasks: Schema.optional(Schema.Array(PlannedTask)),
  }),
  success: Schema.Struct({ tasks: Schema.Array(TaskLine) }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Plan the swarm")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(Tool.Meta, FROM_THE_START)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.onlySwarmLeads);

const SwarmAddTool = Tool.make("swarm_add", {
  description:
    "Bring members into the swarm, all you need now in one call. Each starts at once in a conversation of its own and reports to you by itself. A name that left comes back with what it knew.",
  parameters: Schema.Struct({
    members: Schema.Array(
      Schema.Struct({
        name: TrimmedNonEmptyString.annotate({
          description: "Short, one word, for what it does. Others write to it by this name.",
        }),
        count: Schema.optional(
          Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: MAX_SAME_BRIEF })).annotate({
            description: "Several with this same brief, named name-1, name-2 and so on.",
          }),
        ),
        role: TrimmedNonEmptyString.annotate({ description: "Its part, in a few words." }),
        brief: TrimmedNonEmptyString.check(Schema.isMaxLength(MAX_BRIEF_LENGTH)).annotate({
          description: "All it needs to know to begin: it knows nothing else.",
        }),
        group: Schema.optional(Schema.String),
        paths: Schema.optional(
          Schema.Array(TrimmedNonEmptyString).annotate({
            description:
              "Files and folders only it changes, from the workspace's root. None: it only reads.",
          }),
        ),
        ...memberModel,
        bot: Schema.optional(
          TrimmedNonEmptyString.annotate({ description: "A teammate bot to bring in, by name." }),
        ),
        tasks: Schema.optional(
          Schema.Array(TrimmedNonEmptyString).annotate({ description: "Task ids it takes on." }),
        ),
      }),
    ).check(Schema.isMinLength(1)),
  }),
  success: Schema.Struct({
    added: Schema.Array(Schema.String),
    warnings: Schema.optional(Schema.Array(Schema.String)),
    next: Schema.String,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Bring members into the swarm")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(Tool.Meta, FROM_THE_START)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.onlySwarmLeads);

const SwarmMemberTool = Tool.make("swarm_member", {
  description:
    "Act on members. `stop`: it leaves the swarm, and its open tasks have no owner. `interrupt`: ends its current turn; it waits for a post. `model`: gives it another model, also to get past a usage limit.",
  parameters: Schema.Struct({
    names: Schema.Array(TrimmedNonEmptyString).annotate({
      description: "Members or work groups, or `all`.",
    }),
    action: Schema.Literals(["stop", "interrupt", "model"]),
    ...memberModel,
  }),
  success: Schema.Struct({ done: Schema.Array(Schema.String) }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Act on swarm members")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(Tool.Meta, FROM_THE_START)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.onlySwarmLeads);

const SwarmFinishTool = Tool.make("swarm_finish", {
  description:
    "End the swarm once its goal is reached and checked, or cannot be. Everyone leaves, and the owner gets your report.",
  parameters: Schema.Struct({
    outcome: Schema.Literals(["achieved", "partial", "blocked"]),
    report: TrimmedNonEmptyString.check(Schema.isMaxLength(LIVE_SWARM_REPORT_MAX_LENGTH)).annotate({
      description:
        "Markdown for the owner, in their language: the result first, then what changed, how it was checked, and what is left.",
    }),
  }),
  success: Schema.Struct({ next: Schema.String }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Finish the swarm")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(Tool.Meta, FROM_THE_START)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.onlySwarmLeads);

export const SwarmToolkit = Toolkit.make(
  SwarmStartTool,
  SwarmPostTool,
  SwarmReadTool,
  SwarmStatusTool,
  SwarmTaskTool,
  SwarmPlanTool,
  SwarmAddTool,
  SwarmMemberTool,
  SwarmFinishTool,
);
