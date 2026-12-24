import { describe, expect, test } from "bun:test";
import { MAX_TASK_CHARS, parseTaskInput } from "../src/input.js";
import { DEFAULT_SETTINGS, settingsFrom } from "../src/settings.js";

describe("parseTaskInput", () => {
  test("accepts a task with optional model, effort and conversation id", () => {
    expect(
      parseTaskInput({
        task: "  Review src/  ",
        model: "gemini-4-hydrogen-low",
        effort: "low",
        conversation_id: "c1",
      }),
    ).toEqual({
      task: "Review src/",
      model: "gemini-4-hydrogen-low",
      effort: "low",
      conversationID: "c1",
    });
  });

  test("drops empty and null optional fields", () => {
    expect(parseTaskInput({ task: "t", model: " ", effort: null, conversation_id: "" })).toEqual({
      task: "t",
    });
  });

  test("rejects input the model has to fix", () => {
    expect(() => parseTaskInput(null)).toThrow("input must be an object");
    expect(() => parseTaskInput({ task: "   " })).toThrow("`task` must be a non-empty string");
    expect(() => parseTaskInput({ task: "x".repeat(MAX_TASK_CHARS + 1) })).toThrow("keep it under");
    expect(() => parseTaskInput({ task: "t", effort: "extreme" })).toThrow(
      "`effort` must be one of",
    );
    expect(() => parseTaskInput({ task: "t", model: 3 })).toThrow('"model" must be a string');
  });
});

describe("settingsFrom", () => {
  test("uses the defaults without options", () => {
    expect(settingsFrom({})).toEqual(DEFAULT_SETTINGS);
  });

  test("reads valid options", () => {
    expect(
      settingsFrom({
        executable: "/opt/agy",
        model: "gemini-4-hydrogen-high",
        effort: "xhigh",
        timeoutMinutes: 10,
        maxConcurrent: 1,
        maxOutputChars: 1_000,
        permissions: { allow: ["command(bun)"] },
        resumesAfterDenial: 0,
        stallMinutes: 0,
        resumesAfterStall: 3,
        agent: { model: "opencode-go/deepseek-v4.1-flash", mode: "subagent" },
      }),
    ).toEqual({
      stallMinutes: 0,
      resumesAfterStall: 3,
      executable: "/opt/agy",
      model: "gemini-4-hydrogen-high",
      effort: "xhigh",
      timeoutMinutes: 10,
      maxConcurrent: 1,
      maxOutputChars: 1_000,
      permissions: { allow: ["command(bun)"] },
      resumesAfterDenial: 0,
      agent: { mode: "subagent", model: { providerID: "opencode-go", id: "deepseek-v4.1-flash" } },
    });
  });

  test("takes timeoutMinutes: 0 as no time limit", () => {
    expect(settingsFrom({ timeoutMinutes: 0 }).timeoutMinutes).toBe(0);
  });

  test("registers the agent by default and not with agent: false", () => {
    expect(settingsFrom({}).agent).toEqual({ mode: "all" });
    expect(settingsFrom({ agent: true }).agent).toEqual({ mode: "all" });
    expect(settingsFrom({ agent: false }).agent).toBe(false);
  });

  test("rejects an invalid agent option by name", () => {
    expect(() => settingsFrom({ agent: "agy" })).toThrow('option "agent" must be false');
    expect(() => settingsFrom({ agent: { model: "deepseek" } })).toThrow('"model" must look like');
    expect(() => settingsFrom({ agent: { mode: "main" } })).toThrow('"mode" must be one of');
    expect(() => settingsFrom({ agent: { system: "x" } })).toThrow("unknown keys: system");
  });

  test("rejects invalid options by name", () => {
    expect(() => settingsFrom({ executable: "" })).toThrow('option "executable"');
    expect(() => settingsFrom({ effort: "huge" })).toThrow('option "effort"');
    expect(() => settingsFrom({ timeoutMinutes: -1 })).toThrow('option "timeoutMinutes"');
    expect(() => settingsFrom({ maxConcurrent: 1.5 })).toThrow('option "maxConcurrent"');
    expect(() => settingsFrom({ resumesAfterDenial: -1 })).toThrow(
      'option "resumesAfterDenial" must be a non-negative integer',
    );
    expect(() => settingsFrom({ stallMinutes: 2.5 })).toThrow('option "stallMinutes"');
    expect(() => settingsFrom({ resumesAfterStall: -1 })).toThrow('option "resumesAfterStall"');
    expect(() => settingsFrom({ permissions: { allow: "command(git)" } })).toThrow(
      'option "permissions"',
    );
  });
});
