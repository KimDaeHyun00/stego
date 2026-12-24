import {
  BotId,
  LiveSwarmId,
  ProjectId,
  type LiveSwarm,
  type LiveSwarmFrame,
  type LiveSwarmPost,
} from "@stego-dev/contracts";
import { expect, it } from "vite-plus/test";

import { applyLiveSwarmFrame } from "./liveSwarms.ts";

const at = "2026-01-01T00:00:00.000Z";

const swarm: LiveSwarm = {
  id: LiveSwarmId.make("swarm-1"),
  botId: BotId.make("bot-1"),
  projectId: ProjectId.make("project-1"),
  goal: "Ship it",
  byBot: false,
  title: "Ship it",
  summary: null,
  status: "running",
  stalled: false,
  report: null,
  outcome: null,
  maxWorking: 6,
  memberCount: 1,
  workingCount: 1,
  needsOwnerCount: 0,
  taskCount: 1,
  doneTaskCount: 0,
  postCount: 5,
  lastPost: null,
  question: null,
  faces: [],
  createdAt: at,
  updatedAt: at,
  endedAt: null,
};

const post = (seq: number): LiveSwarmPost => ({
  seq,
  from: "lead",
  to: ["all"],
  kind: "message",
  body: `Post ${seq}`,
  refs: [],
  taskId: null,
  createdAt: at,
});

const frame = (change: Partial<LiveSwarmFrame>): LiveSwarmFrame => ({
  reset: false,
  swarm,
  groups: [],
  tasks: [],
  members: [],
  gone: [],
  posts: [],
  moments: [],
  ...change,
});

it("puts a long board together whose older posts arrive after the newest", () => {
  const groups = [{ id: "G1", name: "Build", about: "", position: 0 }];
  const newest = applyLiveSwarmFrame(
    null,
    frame({ reset: true, groups, posts: [post(4), post(5)] }),
  );
  const older = applyLiveSwarmFrame(newest, frame({ posts: [post(2), post(3)] }));
  const whole = applyLiveSwarmFrame(older, frame({ posts: [post(1)] }));
  const later = applyLiveSwarmFrame(whole, frame({ posts: [post(6)] }));

  expect(later.posts.map(({ seq }) => seq)).toEqual([1, 2, 3, 4, 5, 6]);
  // What shows the groups does not render for a new post.
  expect(later.groups).toBe(newest.groups);
  // A swarm read anew replaces everything that was there.
  expect(applyLiveSwarmFrame(later, frame({ reset: true, posts: [post(6)] })).posts).toHaveLength(
    1,
  );
});
