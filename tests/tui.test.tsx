import { afterEach, describe, expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { createSignal } from "solid-js";
import type { AgyCall } from "../src/activity.js";
import type { AgyStep } from "../src/progress.js";
import type { AgyRun, SessionTree } from "../src/runs.js";
import {
  ACTIVITY_COMMAND,
  ACTIVITY_PANEL,
  ACTIVITY_SLASH,
  AgyActivity,
  AgyStatus,
  createAgyProgressPlugin,
  TUI_PLUGIN_ID,
} from "../src/tui.js";

const sessions: SessionTree = {
  get: (id) => (id === "child" ? { parentID: "root" } : undefined),
  root: (id) => (id === "child" ? "root" : id),
};

function steps(count: number): AgyStep[] {
  return Array.from({ length: count }, (_, index) => ({
    n: index + 1,
    tool: "read_file",
    target: `/repo/file${index + 1}.ts`,
    state: "done",
  }));
}

function run(overrides: Partial<AgyRun> = {}): AgyRun {
  return {
    sessionID: "child",
    callID: "call_1",
    title: "Antigravity: run_command (4 tool calls)",
    startedAt: 0,
    updatedAt: 0,
    steps: [],
    stepCount: 0,
    ...overrides,
  };
}

let destroy: (() => void) | undefined;

afterEach(() => {
  destroy?.();
  destroy = undefined;
});

describe("AgyStatus", () => {
  test("renders a line per run of the viewed session tree and follows the clock", async () => {
    const [runs, setRuns] = createSignal<readonly AgyRun[]>([
      run(),
      run({ sessionID: "other", callID: "call_2", title: "elsewhere" }),
    ]);
    const [now, setNow] = createSignal(65_000);
    const setup = await testRender(
      () => <AgyStatus runs={runs} now={now} sessions={sessions} sessionID="root" />,
      { width: 100, height: 6 },
    );
    destroy = () => setup.renderer.destroy();

    await setup.renderOnce();
    let frame = setup.captureCharFrame();
    expect(frame).toContain(
      "agy_task · Antigravity: run_command (4 tool calls) · 1m 5s · no update for 1m 5s",
    );
    expect(frame).not.toContain("elsewhere");

    setNow(66_000);
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("· 1m 6s ·");

    setRuns([]);
    await setup.renderOnce();
    frame = setup.captureCharFrame();
    expect(frame).not.toContain("agy_task");
  });

  test("keeps the latest steps of a run under its line, and points to the panel for the rest", async () => {
    const [runs] = createSignal<readonly AgyRun[]>([run({ steps: steps(5), stepCount: 5 })]);
    const [now] = createSignal(1_000);
    const setup = await testRender(
      () => <AgyStatus runs={runs} now={now} sessions={sessions} sessionID="root" />,
      { width: 100, height: 8 },
    );
    destroy = () => setup.renderer.destroy();

    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).not.toContain("2 read_file");
    expect(frame).toContain("✓ 3 read_file /repo/file3.ts");
    expect(frame).toContain("✓ 5 read_file /repo/file5.ts");
    expect(frame).toContain(`… 2 earlier · /${ACTIVITY_SLASH} shows them all`);
  });
});

describe("AgyActivity", () => {
  test("lists every call with its heading, brief and all its steps", async () => {
    const calls: AgyCall[] = [
      {
        sessionID: "root",
        callID: "call_1",
        state: "completed",
        status: "SUCCESS",
        task: "Fix the failing test",
        conversationID: "conv-1",
        steps: [
          { n: 1, tool: "read_file", target: "/repo/a.ts", state: "done" },
          { n: 2, tool: "run_command", target: "bun test", state: "failed" },
          { n: 3, tool: "run_command", target: "npm publish", state: "denied" },
        ],
        stepCount: 3,
        startedAt: 0,
        endedAt: 34_000,
      },
      {
        sessionID: "child",
        callID: "call_2",
        state: "running",
        task: "Update the docs",
        steps: [{ n: 9, tool: "write_file", target: "/repo/README.md", state: "running" }],
        stepCount: 9,
        startedAt: 40_000,
      },
    ];
    const [list] = createSignal<readonly AgyCall[]>(calls);
    const [now] = createSignal(100_000);
    const setup = await testRender(() => <AgyActivity calls={list} now={now} />, {
      width: 100,
      height: 20,
    });
    destroy = () => setup.renderer.destroy();

    await setup.renderOnce();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("Antigravity activity · 2 agy_task calls");
    expect(frame).toContain("agy_task · SUCCESS · 34s · 3 steps · conversation conv-1");
    expect(frame).toContain("Fix the failing test");
    expect(frame).toContain("✓ 1 read_file /repo/a.ts");
    expect(frame).toContain("✗ 2 run_command bun test");
    expect(frame).toContain("⊘ 3 run_command npm publish");
    expect(frame).toContain("agy_task · running · 1m 0s · 9 steps");
    expect(frame).toContain("… 8 earlier steps");
    expect(frame).toContain("▸ 9 write_file /repo/README.md");
  });

  test("says so when the session has no calls", async () => {
    const [list] = createSignal<readonly AgyCall[]>([]);
    const [now] = createSignal(0);
    const setup = await testRender(() => <AgyActivity calls={list} now={now} />, {
      width: 80,
      height: 5,
    });
    destroy = () => setup.renderer.destroy();
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("No agy_task calls in this session yet.");
  });
});

describe("TUI plugin", () => {
  test("claims its slots, registers /agy-activity and releases everything on cleanup", async () => {
    const claims: Array<{ append?: string; render: unknown }> = [];
    const layers: Array<() => { commands?: Array<Record<string, unknown>> }> = [];
    const opened: string[] = [];
    let removed = 0;
    let subscriptions = 0;
    const context = {
      data: {
        on: () => {
          subscriptions++;
          return () => {
            subscriptions--;
          };
        },
        session: sessions,
      },
      theme: { text: { muted: "#888888", base: "#ffffff" } },
      keymap: { layer: (factory: (typeof layers)[number]) => layers.push(factory) },
      ui: {
        slot: (claim: { append?: string; render: unknown }) => {
          claims.push(claim);
          return () => {
            removed++;
          };
        },
        panel: {
          current: () => undefined,
          open: (name: string) => {
            opened.push(name);
            return true;
          },
          close: () => undefined,
        },
        toast: { show: () => undefined },
      },
    };
    const plugin = createAgyProgressPlugin();
    expect(plugin.id).toBe(TUI_PLUGIN_ID);

    const cleanup = plugin.setup(context as unknown as Parameters<typeof plugin.setup>[0]);
    expect(claims.map((claim) => claim.append)).toEqual(["session.composer.top", "session.panel"]);
    expect(subscriptions).toBe(6);

    const command = layers[0]?.().commands?.[0];
    expect(command).toMatchObject({
      id: ACTIVITY_COMMAND,
      palette: true,
      slash: { name: ACTIVITY_SLASH },
    });
    if (typeof command?.run !== "function") throw new Error("no /agy-activity command");
    command.run();
    expect(opened).toEqual([ACTIVITY_PANEL]);

    cleanup();
    expect(removed).toBe(2);
    expect(subscriptions).toBe(0);
  });
});
