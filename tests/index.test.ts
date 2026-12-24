import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentDraft } from "../src/agent.js";
import {
  AGENT_DESCRIPTION,
  AGENT_ID,
  AGENT_SYSTEM,
  createAgySubagent,
  PERMISSION_ACTION,
  settingsFrom,
  TASK_INPUT_SCHEMA,
  TOOL_NAME,
  toolDescription,
} from "../src/index.js";

const FAKE = join(import.meta.dir, "fixtures", "fake-agy.ts");

interface RegisteredTool {
  name: string;
  description: string;
  input: unknown;
  options?: { codemode?: boolean };
  execute: (
    input: unknown,
    context: Record<string, unknown>,
  ) => Promise<{ content: string; metadata: Record<string, unknown> }>;
}

interface Harness {
  tools: RegisteredTool[];
  agents: Record<string, AgentDraft>;
  asserts: Array<Record<string, unknown>>;
  progress: string[];
  progressEvents: Array<Record<string, unknown>>;
  sessionDir: string;
  record: string;
  setup: () => Promise<void>;
  call: (
    input: unknown,
    signal?: AbortSignal,
  ) => Promise<{ content: string; metadata: Record<string, unknown> }>;
}

let dir: string;
const savedEnv = {
  mode: process.env.FAKE_AGY_MODE,
  record: process.env.FAKE_AGY_RECORD,
  home: process.env.HOME,
};

function restore(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "agy-plugin-"));
  chmodSync(FAKE, 0o755);
  // The plugin reads the user's Antigravity settings from the home directory.
  process.env.HOME = dir;
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  restore("FAKE_AGY_MODE", savedEnv.mode);
  restore("FAKE_AGY_RECORD", savedEnv.record);
  restore("HOME", savedEnv.home);
});

function harness(options: Record<string, unknown>, deny = false): Harness {
  const tools: RegisteredTool[] = [];
  const asserts: Array<Record<string, unknown>> = [];
  const progress: string[] = [];
  const progressEvents: Array<Record<string, unknown>> = [];
  const sessionDir = join(dir, "repo");
  const record = join(dir, "record.json");
  const agents: Record<string, AgentDraft> = {};
  const agentEditor = {
    get: (id: string) => agents[id],
    update: (id: string, update: (agent: AgentDraft) => void) => {
      agents[id] ??= { mode: "primary" };
      update(agents[id]);
    },
  };
  const context = {
    options,
    location: { directory: dir },
    agent: {
      transform: async (callback: (editor: typeof agentEditor) => void) => {
        callback(agentEditor);
        return { dispose: async () => undefined };
      },
    },
    tool: {
      transform: async (callback: (editor: { add: (tool: RegisteredTool) => void }) => void) => {
        callback({ add: (tool) => tools.push(tool) });
        return { dispose: async () => undefined };
      },
    },
    session: {
      get: async () => ({ location: { directory: sessionDir } }),
    },
    permission: {
      assert: async (input: Record<string, unknown>) => {
        asserts.push(input);
        if (deny) throw new Error("denied by rule");
      },
    },
  };
  const plugin = createAgySubagent();
  return {
    tools,
    agents,
    asserts,
    progress,
    progressEvents,
    sessionDir,
    record,
    setup: async () => {
      await plugin.setup(context as unknown as Parameters<typeof plugin.setup>[0]);
    },
    call: (input, signal) => {
      const tool = tools[0];
      if (!tool) throw new Error("tool not registered");
      return tool.execute(input, {
        sessionID: "ses_1",
        agent: "build",
        messageID: "msg_1",
        id: "call_1",
        signal: signal ?? new AbortController().signal,
        progress: async (update: { title: string }) => {
          progress.push(update.title);
          progressEvents.push(update as unknown as Record<string, unknown>);
        },
      });
    },
  };
}

describe("toolDescription", () => {
  const describeWith = (options: Record<string, unknown>) => toolDescription(settingsFrom(options));

  test("states the time limits in force, so a brief need not work around a guess", () => {
    const byDefault = describeWith({});
    expect(byDefault).toContain("A run may take up to 120 minutes");
    expect(byDefault).toContain("after 10 minutes without output");
    expect(byDefault).toContain("stopped and resumed (once) to carry on without that step");
    expect(byDefault).toContain("`gh run watch --interval 30`, never looks hung");
    const own = describeWith({ timeoutMinutes: 45, stallMinutes: 5, resumesAfterStall: 3 });
    expect(own).toContain("A run may take up to 45 minutes");
    expect(own).toContain("after 5 minutes without output");
    expect(own).toContain("resumed (up to 3 times)");
    expect(describeWith({ resumesAfterStall: 0 })).not.toContain("resumed");
  });

  test("mentions no limit that is off", () => {
    const unlimited = describeWith({ timeoutMinutes: 0, stallMinutes: 0 });
    expect(unlimited).toContain("A run has no time limit");
    expect(unlimited).not.toContain("up to 0");
    expect(unlimited).not.toContain("hung");
  });

  test("asks for the authorised actions when every command is allowed", () => {
    const open = describeWith({ permissions: { allow: ["command(*)"] } });
    expect(open).toContain("which of these the user authorised");
    expect(open).not.toContain("often commands that need network access");
    const closed = describeWith({ permissions: { allow: ["command(git)"] } });
    expect(closed).toContain("often commands that need network access");
    expect(closed).not.toContain("which of these the user authorised");
  });
});

describe("agy_task plugin", () => {
  test("registers the tool on the native tool list", async () => {
    const h = harness({});
    await h.setup();
    expect(h.tools).toHaveLength(1);
    expect(h.tools[0]?.name).toBe(TOOL_NAME);
    expect(h.tools[0]?.description).toBe(toolDescription(settingsFrom({})));
    expect(h.tools[0]?.input).toBe(TASK_INPUT_SCHEMA);
    expect(h.tools[0]?.options?.codemode).toBe(false);
  });

  test("registers the agy agent, with the configured model", async () => {
    const h = harness({ agent: { model: "opencode-go/deepseek-v4.1-flash" } });
    await h.setup();
    expect(h.agents[AGENT_ID]).toEqual({
      mode: "all",
      description: AGENT_DESCRIPTION,
      system: AGENT_SYSTEM,
      model: { providerID: "opencode-go", id: "deepseek-v4.1-flash" },
    });
  });

  test("registers no agent with agent: false", async () => {
    const h = harness({ agent: false });
    await h.setup();
    expect(h.agents).toEqual({});
    expect(h.tools).toHaveLength(1);
  });

  test("rejects invalid plugin options at setup", async () => {
    await expect(harness({ effort: "huge" }).setup()).rejects.toThrow('option "effort"');
  });

  test("asks permission for the session directory, then runs agy there", async () => {
    const h = harness({ executable: FAKE, model: "gemini-4-hydrogen-low", effort: "low" });
    mkdirSync(h.sessionDir);
    process.env.FAKE_AGY_MODE = "success";
    process.env.FAKE_AGY_RECORD = h.record;
    await h.setup();

    const out = await h.call({ task: "Review src/", effort: "high" });

    expect(h.asserts).toEqual([
      {
        sessionID: "ses_1",
        agent: "build",
        source: { type: "tool", messageID: "msg_1", id: "call_1" },
        action: PERMISSION_ACTION,
        resources: [h.sessionDir],
        save: [h.sessionDir],
        metadata: { task: "Review src/" },
      },
    ]);
    const launch = JSON.parse(readFileSync(h.record, "utf8")) as { args: string[]; cwd: string };
    expect(launch.cwd).toBe(h.sessionDir);
    expect(launch.args).toContain("--prompt=Review src/");
    // The call's effort wins over the configured default; the configured model applies.
    expect(launch.args.join(" ")).toContain("--model gemini-4-hydrogen-low --effort high");
    // Without plugin rules the user's own Antigravity settings apply unchanged.
    expect(launch.args).not.toContain("--settings");
    expect(out.content.startsWith("All done.")).toBe(true);
    // The result keeps the steps, for the TUI's activity panel.
    const steps = [
      { n: 1, tool: "run_command", target: "ls", state: "done" },
      { n: 2, tool: "run_command", target: "ls", state: "done" },
    ];
    expect(out.metadata).toEqual({
      source: "agy_task",
      status: "SUCCESS",
      toolCalls: 2,
      conversationID: "conv-123",
      steps,
      stepCount: 2,
    });
    expect(out.content).toContain("Antigravity's steps:\n1. run_command ls\n2. run_command ls");
    const startTitle = "Antigravity started · conversation conv-123";
    expect(h.progress).toContain(startTitle);
    const started = h.progressEvents.find((event) => event.title === startTitle);
    expect(started).toEqual({
      title: startTitle,
      source: "agy_task",
      startedAt: expect.any(Number),
      steps: [],
      stepCount: 0,
    });
    expect(h.progressEvents.at(-1)).toMatchObject({ steps, stepCount: 2 });
    // Every update of one call carries the same start time.
    expect(new Set(h.progressEvents.map((event) => event.startedAt)).size).toBe(1);
  });

  test("adds the plugin's permission rules to the user's for the run only", async () => {
    const settingsDir = join(dir, ".gemini", "antigravity-cli");
    mkdirSync(settingsDir, { recursive: true });
    const userSettings = JSON.stringify({ permissions: { allow: ["command(ls)"] } });
    writeFileSync(join(settingsDir, "settings.json"), userSettings);
    const h = harness({ executable: FAKE, permissions: { allow: ["command(bun)"] } });
    mkdirSync(h.sessionDir);
    process.env.FAKE_AGY_MODE = "success";
    process.env.FAKE_AGY_RECORD = h.record;
    await h.setup();

    await h.call({ task: "Run the tests" });

    const launch = JSON.parse(readFileSync(h.record, "utf8")) as { args: string[] };
    const value = launch.args[launch.args.indexOf("--settings") + 1] ?? "";
    expect(JSON.parse(value)).toEqual({
      permissions: { allow: ["command(ls)", "command(bun)"] },
    });
    expect(readFileSync(join(settingsDir, "settings.json"), "utf8")).toBe(userSettings);
  });

  test("resumes a run that a denied action stopped and reports the denial", async () => {
    const h = harness({ executable: FAKE });
    mkdirSync(h.sessionDir);
    process.env.FAKE_AGY_MODE = "deny-then-report";
    process.env.FAKE_AGY_RECORD = h.record;
    await h.setup();

    const out = await h.call({ task: "Check the headers of example.com" });

    expect(out.content.startsWith("Could not fetch the headers")).toBe(true);
    expect(out.content).toContain("- command(curl -sSI https://example.com)");
    expect(out.metadata).toMatchObject({
      status: "SUCCESS",
      toolCalls: 2,
      conversationID: "conv-123",
      stepCount: 2,
    });
    expect(h.progress).toContain("Antigravity: action denied, resuming (1/2)");
  });

  test("does not start agy when permission is denied", async () => {
    const h = harness({ executable: FAKE }, true);
    process.env.FAKE_AGY_RECORD = h.record;
    await h.setup();
    await expect(h.call({ task: "t" })).rejects.toThrow("denied by rule");
    expect(() => readFileSync(h.record)).toThrow();
  });

  test("rejects invalid input before asking permission", async () => {
    const h = harness({ executable: FAKE });
    await h.setup();
    await expect(h.call({ task: "" })).rejects.toThrow("`task` must be a non-empty string");
    expect(h.asserts).toHaveLength(0);
  });
});
