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
    exitCode: 0,
    stderrTail: "",
    resumes: 0,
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
    expect(out).toContain("resumed it 1 time so Antigravity could carry on");
    expect(out).toContain("the plugin's `permissions` option):\n- command(npm install)");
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

  test("adds warnings", () => {
    expect(formatResult(result(), 10_000, ["rules not applied"])).toContain(
      "Warning: rules not applied",
    );
  });

  test("omits the review note when no tool ran", () => {
    expect(formatResult(result({ toolCalls: 0 }), 10_000)).not.toContain("review the working tree");
  });
});
