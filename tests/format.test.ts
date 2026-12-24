import { describe, expect, test } from "bun:test";
import { formatDuration, formatResult, truncateMiddle } from "../src/format.js";
import type { TaskResult } from "../src/task.js";

function result(overrides: Partial<TaskResult> = {}): TaskResult {
  return {
    status: "SUCCESS",
    response: "The answer.",
    conversationID: "conv-1",
    model: "gemini-4-hydrogen-high",
    durationSeconds: 125,
    usage: {
      inputTokens: 1,
      outputTokens: 2,
      thinkingTokens: 3,
      cacheReadTokens: 4,
      totalTokens: 10,
    },
    toolCalls: 3,
    toolErrors: [],
    notices: [],
    deniedActions: [],
    steps: [],
    exitCode: 0,
    stderrTail: "",
    resumes: 0,
    stalls: [],
    ...overrides,
  };
}

describe("formatDuration", () => {
  test("uses minutes from one minute up", () => {
    expect(formatDuration(42.4)).toBe("42s");
    expect(formatDuration(125)).toBe("2m 5s");
  });
});

describe("truncateMiddle", () => {
  test("leaves short text alone", () => {
    expect(truncateMiddle("short", 100)).toBe("short");
  });

  test("keeps the start and the end within the limit", () => {
    const text = `START${"x".repeat(5_000)}END`;
    const out = truncateMiddle(text, 300);
    expect(out.length).toBeLessThanOrEqual(300);
    expect(out.startsWith("START")).toBe(true);
    expect(out.endsWith("END")).toBe(true);
    expect(out).toContain("characters omitted");
  });
});

describe("formatResult", () => {
  test("puts the answer first, then the run report and how to follow up", () => {
    const out = formatResult(result(), 10_000);
    expect(out.startsWith("The answer.")).toBe(true);
    expect(out).toContain(
      "Antigravity run: status SUCCESS · 2m 5s · 3 tool calls · model gemini-4-hydrogen-high · 10 tokens",
    );
    expect(out).toContain("conv-1 (pass it as conversation_id");
    expect(out).toContain("review the working tree");
    expect(out).not.toContain("Error:");
  });

  test("labels a partial answer and gives the error", () => {
    const out = formatResult(result({ status: "FAILED", error: "timed out" }), 10_000);
    expect(out.startsWith("Partial answer:\nThe answer.")).toBe(true);
    expect(out).toContain("Error: timed out");
  });

  test("shows the CLI output when a failed run has no answer", () => {
    const out = formatResult(
      result({ status: "FAILED", response: "", error: "boom", stderrTail: "a\nb\nfatal: x" }),
      10_000,
    );
    expect(out).toContain("CLI output (last lines):\na\nb\nfatal: x");
  });

  test("lists permission notices and tool errors", () => {
    const out = formatResult(
      result({ notices: ["command(rm) requires approval"], toolErrors: ["run_command: exit 2"] }),
      10_000,
    );
    expect(out).toContain("Permission notices from the CLI:\n- command(rm) requires approval");
    expect(out).toContain("- run_command: exit 2");
  });

  test("lists denied actions, how to allow them, and the resumes", () => {
    const out = formatResult(
      result({ deniedActions: ["command(npm install)"], resumes: 1 }),
      10_000,
    );
    expect(out).toContain(
      "The plugin resumed the conversation 1 time after a denied action, so Antigravity could carry on",
    );
    expect(out).toContain("the plugin's `permissions` option):\n- command(npm install)");
  });

  test("lists the steps stopped for making no progress, and why the run was resumed", () => {
    const out = formatResult(
      result({ stalls: ["run_command ssh host 'opencode run'"], resumes: 1 }),
      10_000,
    );
    expect(out).toContain(
      "Stopped for making no progress (no output and no activity), together with the commands " +
        "they were running:\n- run_command ssh host 'opencode run'",
    );
    expect(out).toContain("resumed the conversation 1 time after a stalled step");
    const stalled = formatResult(
      result({
        status: "STALLED",
        response: "",
        error: "Antigravity made no progress for 10m 0s",
        stalls: ["run_command x"],
      }),
      10_000,
    );
    expect(stalled).toContain("status STALLED");
    expect(stalled).toContain("Error: Antigravity made no progress for 10m 0s");
  });

  test("says how to go on after a run reached its time limit", () => {
    const timedOut = { status: "TIMEOUT", error: "print timeout after 120m0s" };
    const out = formatResult(result(timedOut), 10_000);
    expect(out).toContain("status TIMEOUT");
    expect(out).toContain("Error: print timeout after 120m0s");
    expect(out).toContain("still working when the plugin's time limit");
    expect(out).toContain("call agy_task again with that conversation_id");
    // Without a conversation there is nothing to go on with.
    const { conversationID: _, ...unstarted } = result(timedOut);
    expect(formatResult(unstarted, 10_000)).not.toContain("call agy_task again");
    expect(formatResult(result(), 10_000)).not.toContain("time limit");
  });

  test("leaves out the CLI's lines about a denial it already lists", () => {
    const out = formatResult(
      result({
        status: "DENIED",
        response: "",
        error: "denied",
        deniedActions: ["command(npm install)"],
        stderrTail: "jetski: no output produced",
      }),
      10_000,
    );
    expect(out).toContain("Error: denied");
    expect(out).not.toContain("CLI output");
  });

  test("lists Antigravity's steps, the latest 40 of a long run", () => {
    const out = formatResult(
      result({
        steps: [
          { n: 1, tool: "read_file", target: "/repo/README.md", state: "done" },
          { n: 2, tool: "run_command", target: "bun test", state: "failed" },
          { n: 3, tool: "run_command", target: "npm publish", state: "denied" },
          { n: 4, tool: "write_file", state: "running" },
        ],
      }),
      10_000,
    );
    expect(out).toContain(
      [
        "Antigravity's steps:",
        "1. read_file /repo/README.md",
        "2. run_command bun test (failed)",
        "3. run_command npm publish (denied)",
        "4. write_file (did not finish)",
      ].join("\n"),
    );
    const long = Array.from({ length: 45 }, (_, index) => ({
      n: index + 1,
      tool: "read_file",
      state: "done" as const,
    }));
    const listed = formatResult(result({ steps: long }), 10_000);
    expect(listed).toContain("Antigravity's steps (the last 40 of 45):\n6. read_file");
    expect(listed).not.toContain("\n5. read_file");
  });

  test("adds warnings", () => {
    expect(formatResult(result(), 10_000, ["rules not applied"])).toContain(
      "Warning: rules not applied",
    );
  });

  test("omits the review note when no tool ran", () => {
    expect(formatResult(result({ toolCalls: 0 }), 10_000)).not.toContain("review the working tree");
  });
});
