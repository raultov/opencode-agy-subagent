import { afterEach, describe, expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { createSignal } from "solid-js";
import type { AgyRun, SessionTree } from "../src/runs.js";
import { AgyStatus, createAgyProgressPlugin, TUI_PLUGIN_ID } from "../src/tui.js";

const sessions: SessionTree = {
  get: (id) => (id === "child" ? { parentID: "root" } : undefined),
  root: (id) => (id === "child" ? "root" : id),
};

function run(overrides: Partial<AgyRun> = {}): AgyRun {
  return {
    sessionID: "child",
    callID: "call_1",
    title: "Antigravity: run_command (4 tool calls)",
    startedAt: 0,
    updatedAt: 0,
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
});

describe("TUI plugin", () => {
  test("claims the composer slot and releases everything on cleanup", async () => {
    const claims: Array<{ append?: string; render: unknown }> = [];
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
      theme: { text: { muted: "#888888" } },
      ui: {
        slot: (claim: { append?: string; render: unknown }) => {
          claims.push(claim);
          return () => {
            removed++;
          };
        },
      },
    };
    const plugin = createAgyProgressPlugin();
    expect(plugin.id).toBe(TUI_PLUGIN_ID);

    const cleanup = plugin.setup(context as unknown as Parameters<typeof plugin.setup>[0]);
    expect(claims.map((claim) => claim.append)).toEqual(["session.composer.top"]);
    expect(subscriptions).toBe(6);

    cleanup();
    expect(removed).toBe(1);
    expect(subscriptions).toBe(0);
  });
});
