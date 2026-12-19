import { describe, expect, test } from "bun:test";
import {
  type AgyStep,
  PROGRESS_SOURCE,
  PROGRESS_STEPS,
  parseProgress,
  progressMetadata,
  RESULT_STEPS,
  resultMetadata,
} from "../src/progress.js";
import {
  type AgyRun,
  belongsTo,
  describeRun,
  QUIET_AFTER_MS,
  type RunEvents,
  type SessionTree,
  watchAgyRuns,
} from "../src/runs.js";

type Handler = (event: { readonly data: Record<string, unknown> }) => void;

function events() {
  const handlers = new Map<string, Handler[]>();
  const source = {
    on: (type: string, handler: Handler) => {
      handlers.set(type, [...(handlers.get(type) ?? []), handler]);
      return () => {
        handlers.set(
          type,
          (handlers.get(type) ?? []).filter((current) => current !== handler),
        );
      };
    },
  };
  return {
    source: source as unknown as RunEvents,
    count: (type: string) => handlers.get(type)?.length ?? 0,
    emit: (type: string, data: Record<string, unknown>) => {
      for (const handler of handlers.get(type) ?? []) handler({ data });
    },
  };
}

function tracker(start = 1_000) {
  const bus = events();
  let now = start;
  const updates: Array<readonly AgyRun[]> = [];
  const stop = watchAgyRuns(
    bus.source,
    (runs) => updates.push(runs),
    () => now,
  );
  return {
    bus,
    stop,
    updates,
    latest: () => updates.at(-1) ?? [],
    advance: (ms: number) => {
      now += ms;
    },
    progress: (sessionID: string, id: string, metadata: unknown) =>
      bus.emit("session.tool.progress", { sessionID, id, metadata }),
  };
}

describe("progress metadata", () => {
  test("builds metadata with the source marker and reads only this plugin's", () => {
    expect(progressMetadata("Antigravity started", 42)).toEqual({
      title: "Antigravity started",
      source: PROGRESS_SOURCE,
      startedAt: 42,
    });
    expect(parseProgress(progressMetadata("  Antigravity: Edit  ", 7))).toEqual({
      title: "Antigravity: Edit",
      startedAt: 7,
    });
    expect(parseProgress({ title: "t", source: PROGRESS_SOURCE })).toEqual({ title: "t" });
    expect(parseProgress({ title: "t", source: PROGRESS_SOURCE, startedAt: "x" })).toEqual({
      title: "t",
    });
    expect(parseProgress({ title: "foreign tool" })).toBeUndefined();
    expect(parseProgress({ title: "   ", source: PROGRESS_SOURCE })).toBeUndefined();
    expect(parseProgress({ title: 42, source: PROGRESS_SOURCE })).toBeUndefined();
    expect(parseProgress(null)).toBeUndefined();
    expect(parseProgress([])).toBeUndefined();
  });

  test("carries the latest steps and their count, and reads back only well-formed steps", () => {
    const steps: AgyStep[] = Array.from({ length: PROGRESS_STEPS + 5 }, (_, index) => ({
      n: index + 1,
      tool: "read_file",
      target: `/repo/f${index + 1}`,
      state: "done",
    }));
    const metadata = progressMetadata("Antigravity: read_file", 1, steps);
    expect(metadata.steps).toHaveLength(PROGRESS_STEPS);
    expect(metadata.steps?.[0]?.n).toBe(6);
    expect(metadata.stepCount).toBe(PROGRESS_STEPS + 5);
    expect(
      parseProgress({
        ...metadata,
        steps: [
          { n: 1, tool: "run_command", target: "ls", state: "failed" },
          { n: 2, tool: "write_file", state: "done" },
          { n: "3", tool: "x", state: "done" },
          { n: 4, tool: "x", state: "exploded" },
          "junk",
        ],
      })?.steps,
    ).toEqual([
      { n: 1, tool: "run_command", target: "ls", state: "failed" },
      { n: 2, tool: "write_file", state: "done" },
    ]);
  });

  test("keeps the latest steps of a finished call in its result metadata", () => {
    const steps: AgyStep[] = Array.from({ length: RESULT_STEPS + 1 }, (_, index) => ({
      n: index + 1,
      tool: "grep_search",
      state: "done",
    }));
    const metadata = resultMetadata({ status: "SUCCESS", toolCalls: 301, steps });
    expect(metadata).toMatchObject({ source: PROGRESS_SOURCE, status: "SUCCESS", toolCalls: 301 });
    expect(metadata.steps).toHaveLength(RESULT_STEPS);
    expect(metadata.stepCount).toBe(RESULT_STEPS + 1);
    expect("conversationID" in metadata).toBe(false);
  });
});

describe("watchAgyRuns", () => {
  test("tracks a call from its progress, keeping the server's start time", () => {
    const t = tracker(10_000);
    t.progress("ses_1", "call_1", progressMetadata("Antigravity started", 4_000));
    t.advance(5_000);
    const step: AgyStep = { n: 1, tool: "Edit", target: "/repo/a.ts", state: "done" };
    t.progress(
      "ses_1",
      "call_1",
      progressMetadata("Antigravity: Edit (1 tool call)", 4_000, [step]),
    );
    // An update without steps keeps the ones already known.
    t.progress("ses_1", "call_1", progressMetadata("Antigravity: running subagents", 4_000));

    expect(t.latest()).toEqual([
      {
        sessionID: "ses_1",
        callID: "call_1",
        title: "Antigravity: running subagents",
        startedAt: 4_000,
        updatedAt: 15_000,
        steps: [step],
        stepCount: 1,
      },
    ]);
  });

  test("counts from the first update when the start is missing or in the future", () => {
    const t = tracker(10_000);
    t.progress("ses_1", "call_1", { title: "a", source: PROGRESS_SOURCE });
    t.advance(1_000);
    t.progress("ses_1", "call_1", { title: "b", source: PROGRESS_SOURCE });
    t.progress("ses_1", "call_2", progressMetadata("c", 99_999));

    expect(t.latest().map((run) => [run.callID, run.startedAt])).toEqual([
      ["call_1", 10_000],
      ["call_2", 11_000],
    ]);
  });

  test("ignores progress from other tools", () => {
    const t = tracker();
    t.progress("ses_1", "call_1", { title: "Other tool" });
    expect(t.updates).toHaveLength(0);
  });

  test("drops a call when its tool succeeds or fails", () => {
    const t = tracker();
    t.progress("ses_1", "call_1", progressMetadata("a", 1));
    t.progress("ses_1", "call_2", progressMetadata("b", 1));
    t.bus.emit("session.tool.success", { sessionID: "ses_1", id: "call_1" });
    expect(t.latest().map((run) => run.callID)).toEqual(["call_2"]);
    t.bus.emit("session.tool.failed", { sessionID: "ses_1", id: "call_2" });
    expect(t.latest()).toEqual([]);

    const before = t.updates.length;
    t.bus.emit("session.tool.success", { sessionID: "ses_1", id: "unknown" });
    expect(t.updates).toHaveLength(before);
  });

  test("drops every call of a session whose execution ended, in case a tool event was missed", () => {
    for (const type of [
      "session.execution.succeeded",
      "session.execution.failed",
      "session.execution.interrupted",
    ]) {
      const t = tracker();
      t.progress("ses_1", "call_1", progressMetadata("a", 1));
      t.progress("ses_2", "call_2", progressMetadata("b", 1));
      t.bus.emit(type, { sessionID: "ses_1" });
      expect(t.latest().map((run) => run.sessionID)).toEqual(["ses_2"]);
    }
  });

  test("unsubscribes from every event when stopped", () => {
    const t = tracker();
    const types = [
      "session.tool.progress",
      "session.tool.success",
      "session.tool.failed",
      "session.execution.succeeded",
      "session.execution.failed",
      "session.execution.interrupted",
    ];
    for (const type of types) expect(t.bus.count(type)).toBe(1);
    t.stop();
    for (const type of types) expect(t.bus.count(type)).toBe(0);
  });
});

describe("belongsTo", () => {
  const tree: SessionTree = {
    get: (id) =>
      ({ child: { parentID: "root" }, grandchild: { parentID: "child" } })[id] as
        | { parentID?: string }
        | undefined,
    root: (id) => (id === "orphan" ? "root" : id),
  };

  test("shows a run in its own session and in the sessions above it", () => {
    expect(belongsTo(tree, "root", "root")).toBe(true);
    expect(belongsTo(tree, "grandchild", "root")).toBe(true);
    expect(belongsTo(tree, "grandchild", "child")).toBe(true);
    expect(belongsTo(tree, "orphan", "root")).toBe(true);
  });

  test("does not show a run in unrelated or child sessions", () => {
    expect(belongsTo(tree, "root", "child")).toBe(false);
    expect(belongsTo(tree, "child", "other")).toBe(false);
  });

  test("stops on a parent cycle", () => {
    const cyclic: SessionTree = {
      get: (id) => ({ parentID: id === "a" ? "b" : "a" }),
      root: (id) => id,
    };
    expect(belongsTo(cyclic, "a", "c")).toBe(false);
  });
});

describe("describeRun", () => {
  const run: AgyRun = {
    sessionID: "ses_1",
    callID: "call_1",
    title: "Antigravity: run_command (3 tool calls)",
    startedAt: 0,
    updatedAt: 60_000,
    steps: [],
    stepCount: 0,
  };

  test("shows the latest progress and the elapsed time", () => {
    expect(describeRun(run, 72_000)).toBe(
      "agy_task · Antigravity: run_command (3 tool calls) · 1m 12s",
    );
  });

  test("says how long a run has been quiet once it passes the threshold", () => {
    expect(describeRun(run, 60_000 + QUIET_AFTER_MS)).toBe(
      "agy_task · Antigravity: run_command (3 tool calls) · 1m 15s · no update for 15s",
    );
  });
});
