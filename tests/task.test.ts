import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgyStep } from "../src/progress.js";
import { resumePrompt, runTask, stallPrompt, type TaskRequest } from "../src/task.js";

const FAKE = join(import.meta.dir, "fixtures", "fake-agy.ts");
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function request(
  mode: string,
  overrides: Partial<TaskRequest> = {},
): TaskRequest & { record: string } {
  const cwd = mkdtempSync(join(tmpdir(), "agy-task-"));
  dirs.push(cwd);
  const record = join(cwd, "record.json");
  return {
    command: [process.execPath, FAKE, `--fake-mode=${mode}`, `--fake-record=${record}`],
    cwd,
    task: "Check the headers of example.com",
    timeoutMinutes: 5,
    resumesAfterDenial: 2,
    signal: new AbortController().signal,
    record,
    ...overrides,
  };
}

function lastArgs(path: string): string[] {
  return (JSON.parse(readFileSync(path, "utf8")) as { args: string[] }).args;
}

describe("resumePrompt", () => {
  test("names the denied actions and asks for a report instead of a retry", () => {
    const prompt = resumePrompt(["command(curl -sSI https://example.com)"]);
    expect(prompt).toContain("- command(curl -sSI https://example.com)");
    expect(prompt).toContain("Do not retry it.");
    expect(prompt).toContain("what is left");
  });
});

describe("stallPrompt", () => {
  test("says what hung and for how long, and asks for a report instead of a retry", () => {
    const prompt = stallPrompt("run_command ssh host 'opencode run'", 600_000);
    expect(prompt).toContain("made no progress for 10m 0s");
    expect(prompt).toContain("The step that was running: run_command ssh host 'opencode run'");
    expect(prompt).toContain("Do not start it again the same way.");
    expect(prompt).toContain("what hung");
    expect(stallPrompt(undefined, 60_000)).not.toContain("The step that was running");
  });
});

describe("runTask", () => {
  test("returns a run without denials as it is", async () => {
    const result = await runTask(request("success"));
    expect(result.status).toBe("SUCCESS");
    expect(result.resumes).toBe(0);
    // The time this run took, not the 75.4 s the CLI reports: it counts a continued conversation whole.
    expect(result.durationSeconds).toBeLessThan(30);
  });

  test("resumes the conversation after a denial and returns the report", async () => {
    const titles: string[] = [];
    const req = request("deny-then-report", { onProgress: (title) => titles.push(title) });
    const result = await runTask(req);

    expect(result.status).toBe("SUCCESS");
    expect(result.response).toBe("Could not fetch the headers; run curl yourself.\n");
    expect(result.resumes).toBe(1);
    expect(result.deniedActions).toEqual(["command(curl -sSI https://example.com)"]);
    expect(result.toolCalls).toBe(2);
    expect(result.conversationID).toBe("conv-123");
    expect(titles).toContain("Antigravity: action denied, resuming (1/2)");

    const args = lastArgs(req.record);
    expect(args.join(" ")).toContain("--conversation conv-123");
    const prompt = args.find((arg) => arg.startsWith("--prompt="));
    expect(prompt).toBe(`--prompt=${resumePrompt(["command(curl -sSI https://example.com)"])}`);
    // The resumed run gets the time left, in seconds.
    expect(args[args.indexOf("--print-timeout") + 1]).toMatch(/^\d+s$/);
  });

  test("stops resuming after resumesAfterDenial runs", async () => {
    const result = await runTask(request("denied-run", { resumesAfterDenial: 2 }));
    expect(result.status).toBe("DENIED");
    expect(result.resumes).toBe(2);
    expect(result.toolCalls).toBe(6);
    expect(result.deniedActions).toEqual(["command(curl -sSI https://example.com)"]);
    expect(result.steps.map((step) => step.n)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  test("numbers the steps of a resumed run after the earlier ones, in progress and result", async () => {
    const updates: Array<readonly AgyStep[]> = [];
    const result = await runTask(
      request("deny-then-work", {
        onProgress: (_title, steps) => {
          if (steps !== undefined) updates.push([...steps]);
        },
      }),
    );
    const history: AgyStep[] = [
      { n: 1, tool: "run_command", target: "ls", state: "done" },
      { n: 2, tool: "run_command", target: "curl -sSI https://example.com", state: "denied" },
      { n: 3, tool: "run_command", target: "ls", state: "done" },
    ];
    expect(result.status).toBe("SUCCESS");
    expect(result.steps).toEqual(history);
    expect(updates.at(-1)).toEqual(history);
  });

  test("resumes a stalled run, telling Antigravity which step hung", async () => {
    const titles: string[] = [];
    const req = request("stall-then-report", {
      stallMs: 300,
      killGraceMs: 200,
      resumesAfterStall: 1,
      onProgress: (title) => titles.push(title),
    });
    const result = await runTask(req);

    expect(result.status).toBe("SUCCESS");
    expect(result.response).toBe("Report: the ssh command hung, so I skipped it.\n");
    expect(result.stalls).toEqual(["run_command ssh host 'opencode run'"]);
    expect(result.resumes).toBe(1);
    expect(titles).toContain(
      "Antigravity: no progress, stopped run_command ssh host 'opencode run'; resuming (1/1)",
    );
    const args = lastArgs(req.record);
    expect(args.join(" ")).toContain("--conversation conv-123");
    expect(args.find((arg) => arg.startsWith("--prompt="))).toBe(
      `--prompt=${stallPrompt("run_command ssh host 'opencode run'", 300)}`,
    );
  });

  test("returns the run as stalled once the stall resumes are used up", async () => {
    const result = await runTask(
      request("stall", { stallMs: 300, killGraceMs: 200, resumesAfterStall: 1 }),
    );
    expect(result.status).toBe("STALLED");
    expect(result.resumes).toBe(1);
    expect(result.stalls).toHaveLength(2);
    const none = await runTask(request("stall", { stallMs: 300, killGraceMs: 200 }));
    expect(none.status).toBe("STALLED");
    expect(none.resumes).toBe(0);
  });

  test("does not resume when resumesAfterDenial is 0", async () => {
    const req = request("deny-then-report", { resumesAfterDenial: 0 });
    const result = await runTask(req);
    expect(result.status).toBe("DENIED");
    expect(result.resumes).toBe(0);
    expect(lastArgs(req.record)).not.toContain("--conversation");
  });

  test("does not resume when too little time is left", async () => {
    const result = await runTask(request("denied-run", { timeoutMinutes: 0.5 }));
    expect(result.status).toBe("DENIED");
    expect(result.resumes).toBe(0);
  });

  test("resumes without a time limit when there is none", async () => {
    const req = request("deny-then-report", { timeoutMinutes: 0 });
    const result = await runTask(req);
    expect(result.status).toBe("SUCCESS");
    expect(result.resumes).toBe(1);
    const args = lastArgs(req.record);
    expect(args[args.indexOf("--print-timeout") + 1]).toBe("0m");
  });

  test("does not resume a run that reached its time limit", async () => {
    const result = await runTask(request("print-timeout", { resumesAfterStall: 1 }));
    expect(result.status).toBe("TIMEOUT");
    expect(result.resumes).toBe(0);
  });

  test("does not resume a call that was stopped", async () => {
    const controller = new AbortController();
    const req = request("deny-then-report", {
      signal: controller.signal,
      onProgress: (title) => {
        if (title.startsWith("Antigravity: run_command")) controller.abort();
      },
    });
    const result = await runTask(req);
    expect(result.resumes).toBe(0);
    expect(lastArgs(req.record)).not.toContain("--conversation");
  });
});
