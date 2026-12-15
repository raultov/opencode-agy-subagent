import { describe, expect, test } from "bun:test";
import type { RunResult } from "../src/agy.js";
import { formatDuration, formatResult, truncateMiddle } from "../src/format.js";

function result(overrides: Partial<RunResult> = {}): RunResult {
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
    exitCode: 0,
    stderrTail: "",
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

  test("lists skipped actions and tool errors", () => {
    const out = formatResult(
      result({ notices: ["command(rm) requires approval"], toolErrors: ["run_command: exit 2"] }),
      10_000,
    );
    expect(out).toContain("- command(rm) requires approval");
    expect(out).toContain("- run_command: exit 2");
  });

  test("omits the review note when no tool ran", () => {
    expect(formatResult(result({ toolCalls: 0 }), 10_000)).not.toContain("review the working tree");
  });
});
