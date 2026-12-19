import { describe, expect, test } from "bun:test";
import {
  callHeading,
  callsFromMessages,
  earlierStepsNote,
  stepLine,
  withLiveRuns,
} from "../src/activity.js";
import { progressMetadata, resultMetadata } from "../src/progress.js";
import type { AgyRun } from "../src/runs.js";

const finishedSteps = [
  { n: 1, tool: "read_file", target: "/repo/a.ts", state: "done" as const },
  { n: 2, tool: "run_command", target: "bun test", state: "failed" as const },
];

/** Messages as the TUI's data store holds them: tool calls inside assistant messages. */
const messages = [
  { type: "user", id: "m1", text: "Fix it" },
  {
    type: "assistant",
    id: "m2",
    content: [
      { type: "text", text: "Delegating." },
      { type: "tool", id: "other", name: "read", state: { status: "completed", input: {} } },
      {
        type: "tool",
        id: "call_1",
        name: "agy_task",
        state: {
          status: "completed",
          input: { task: "Fix the failing test\nin src/a.ts" },
          content: [{ type: "text", text: "Done." }],
          metadata: resultMetadata({
            status: "SUCCESS",
            toolCalls: 2,
            conversationID: "conv-1",
            steps: finishedSteps,
          }),
        },
        time: { created: 1_000, ran: 1_100, completed: 35_000 },
      },
      {
        type: "tool",
        id: "call_2",
        name: "agy_task",
        state: {
          status: "running",
          input: { task: "Update the docs" },
          metadata: progressMetadata("Antigravity: read_file", 40_000, [
            { n: 1, tool: "read_file", target: "/repo/README.md", state: "running" },
          ]),
        },
        time: { created: 39_000 },
      },
      {
        type: "tool",
        id: "call_3",
        name: "agy_task",
        state: { status: "error", input: { task: "Old call" }, error: { message: "boom" } },
        time: { created: 50_000, completed: 51_000 },
      },
      { type: "tool", id: "call_4", name: "agy_task", state: { status: "streaming", input: "{" } },
    ],
  },
];

describe("callsFromMessages", () => {
  test("reads each agy_task call with its outcome, brief, steps and times", () => {
    expect(callsFromMessages("ses_1", messages)).toEqual([
      {
        sessionID: "ses_1",
        callID: "call_1",
        state: "completed",
        status: "SUCCESS",
        task: "Fix the failing test",
        conversationID: "conv-1",
        steps: finishedSteps,
        stepCount: 2,
        startedAt: 1_000,
        endedAt: 35_000,
      },
      {
        sessionID: "ses_1",
        callID: "call_2",
        state: "running",
        task: "Update the docs",
        steps: [{ n: 1, tool: "read_file", target: "/repo/README.md", state: "running" }],
        stepCount: 1,
        startedAt: 40_000,
      },
      {
        sessionID: "ses_1",
        callID: "call_3",
        state: "error",
        task: "Old call",
        steps: [],
        stepCount: 0,
        startedAt: 50_000,
        endedAt: 51_000,
      },
    ]);
  });

  test("ignores anything that is not a well-formed message", () => {
    expect(callsFromMessages("ses_1", [null, "x", { type: "assistant" }, { content: [] }])).toEqual(
      [],
    );
  });
});

describe("withLiveRuns", () => {
  const live: AgyRun = {
    sessionID: "ses_1",
    callID: "call_2",
    title: "Antigravity: run_command",
    startedAt: 39_500,
    updatedAt: 60_000,
    steps: [{ n: 7, tool: "run_command", target: "bun test", state: "running" }],
    stepCount: 7,
  };

  test("shows a running call's latest live steps over what the messages hold", () => {
    const calls = withLiveRuns(callsFromMessages("ses_1", messages), [live]);
    expect(calls[1]).toMatchObject({ callID: "call_2", steps: live.steps, stepCount: 7 });
    expect(calls[0]?.steps).toEqual(finishedSteps);
  });

  test("adds a running call the messages do not show yet", () => {
    const calls = withLiveRuns([], [live]);
    expect(calls).toEqual([
      {
        sessionID: "ses_1",
        callID: "call_2",
        state: "running",
        task: "",
        steps: live.steps,
        stepCount: 7,
        startedAt: 39_500,
      },
    ]);
  });
});

describe("lines", () => {
  test("marks each step by how it ended", () => {
    expect(stepLine({ n: 1, tool: "read_file", target: "/a", state: "done" })).toBe(
      "✓ 1 read_file /a",
    );
    expect(stepLine({ n: 2, tool: "run_command", target: "x", state: "failed" })).toBe(
      "✗ 2 run_command x",
    );
    expect(stepLine({ n: 3, tool: "run_command", state: "denied" })).toBe("⊘ 3 run_command");
    expect(stepLine({ n: 4, tool: "write_file", state: "running" })).toBe("▸ 4 write_file");
  });

  test("heads a call with its outcome, duration, steps and conversation", () => {
    const [finished, running, failed] = callsFromMessages("ses_1", messages);
    if (!finished || !running || !failed) throw new Error("missing calls");
    expect(callHeading(finished, 99_000)).toBe(
      "agy_task · SUCCESS · 34s · 2 steps · conversation conv-1",
    );
    expect(callHeading(running, 100_000)).toBe("agy_task · running · 1m 0s · 1 step");
    expect(callHeading(failed, 99_000)).toBe("agy_task · ERROR · 1s · 0 steps");
  });

  test("notes the steps a call had beyond those it lists", () => {
    expect(earlierStepsNote({ steps: [], stepCount: 0 })).toBeUndefined();
    expect(earlierStepsNote({ steps: finishedSteps, stepCount: 3 })).toBe("… 1 earlier step");
    expect(earlierStepsNote({ steps: finishedSteps, stepCount: 12 })).toBe("… 10 earlier steps");
  });
});
