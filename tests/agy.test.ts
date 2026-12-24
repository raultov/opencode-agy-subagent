import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildArgs,
  DENIED_ERROR,
  NOT_SIGNED_IN_ERROR,
  parseLine,
  printTimeout,
  type RunRequest,
  runAgy,
  stepTitle,
} from "../src/agy.js";

const FAKE = join(import.meta.dir, "fixtures", "fake-agy.ts");
const dirs: string[] = [];

function workdir(): string {
  const dir = mkdtempSync(join(tmpdir(), "agy-subagent-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function request(
  mode: string,
  overrides: Partial<RunRequest> = {},
): RunRequest & { record: string } {
  const cwd = workdir();
  const record = join(cwd, "record.json");
  return {
    command: [process.execPath, FAKE, `--fake-mode=${mode}`, `--fake-record=${record}`],
    cwd,
    task: "Summarise the repository",
    timeoutMinutes: 5,
    signal: new AbortController().signal,
    record,
    ...overrides,
  };
}

function recorded(path: string): { args: string[]; cwd: string; pid: number } {
  return JSON.parse(readFileSync(path, "utf8"));
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("buildArgs", () => {
  test("passes the task as one --prompt= argument and asks for stream-json", () => {
    const args = buildArgs({
      command: ["agy"],
      cwd: "/repo",
      task: "--looks-like-a-flag",
      timeoutMinutes: 30,
      signal: new AbortController().signal,
    });
    expect(args).toEqual([
      "--prompt=--looks-like-a-flag",
      "--output-format",
      "stream-json",
      "--print-timeout",
      "30m",
    ]);
  });

  test("adds model, effort and conversation, after any leading command arguments", () => {
    const args = buildArgs({
      command: ["node", "cli.js"],
      cwd: "/repo",
      task: "t",
      model: "gemini-4-hydrogen-high",
      effort: "high",
      conversationID: "abc",
      timeoutMinutes: 10,
      signal: new AbortController().signal,
    });
    expect(args[0]).toBe("cli.js");
    expect(args.slice(-6)).toEqual([
      "--model",
      "gemini-4-hydrogen-high",
      "--effort",
      "high",
      "--conversation",
      "abc",
    ]);
  });

  test("passes per-run settings as one JSON argument", () => {
    const args = buildArgs({
      command: ["agy"],
      cwd: "/repo",
      task: "t",
      settings: { permissions: { allow: ["command(git)"] } },
      timeoutMinutes: 10,
      signal: new AbortController().signal,
    });
    expect(args.slice(-2)).toEqual(["--settings", '{"permissions":{"allow":["command(git)"]}}']);
  });
});

describe("stepTitle", () => {
  const home = process.env.HOME;
  afterEach(() => {
    if (home === undefined) delete process.env.HOME;
    else process.env.HOME = home;
  });

  test("shortens the home directory, clips long targets and counts tool calls", () => {
    process.env.HOME = "/home/someone";
    expect(stepTitle("read_file", "/home/someone/repo/README.md", 1)).toBe(
      "Antigravity: read_file ~/repo/README.md (1 tool call)",
    );
    expect(stepTitle("run_command", `echo ${"x".repeat(100)}`, 3)).toBe(
      `Antigravity: run_command echo ${"x".repeat(75)}… (3 tool calls)`,
    );
    expect(stepTitle("browser_subagent", undefined, 0)).toBe(
      "Antigravity: browser_subagent (0 tool calls)",
    );
  });
});

describe("printTimeout", () => {
  test("keeps whole minutes and turns the rest into whole seconds", () => {
    expect(printTimeout(30)).toBe("30m");
    expect(printTimeout(12.5)).toBe("750s");
    expect(printTimeout(0.001)).toBe("1s");
    // `--print-timeout 0m` waits until the turn completes.
    expect(printTimeout(0)).toBe("0m");
  });
});

describe("parseLine", () => {
  test("returns JSON objects and ignores everything else", () => {
    expect(parseLine('{"event":"init"}')).toEqual({ event: "init" });
    expect(parseLine("")).toBeUndefined();
    expect(parseLine("not json")).toBeUndefined();
    expect(parseLine("[1,2]")).toBeUndefined();
  });
});

describe("runAgy", () => {
  test("collects the result, usage and progress of a successful run", async () => {
    const titles: string[] = [];
    const req = request("success", { onProgress: (title) => titles.push(title) });
    const result = await runAgy(req);

    expect(result.status).toBe("SUCCESS");
    expect(result.response).toBe("All done.\n");
    expect(result.conversationID).toBe("conv-123");
    expect(result.model).toBe("fake-model");
    expect(result.durationSeconds).toBe(75.4);
    expect(result.usage?.totalTokens).toBe(125);
    expect(result.toolCalls).toBe(2);
    expect(result.exitCode).toBe(0);
    expect(titles[0]).toBe("Antigravity started · conversation conv-123");
    expect(titles).toContain("Antigravity: run_command ls (2 tool calls)");

    const launch = recorded(req.record);
    expect(launch.cwd).toBe(req.cwd);
    expect(launch.args).toContain("--prompt=Summarise the repository");
  });

  test("reports the CLI's error status and message", async () => {
    const result = await runAgy(request("error"));
    expect(result.status).toBe("ERROR");
    expect(result.error).toBe("invalid model selection");
    expect(result.exitCode).toBe(1);
  });

  test("keeps permission notices printed on stderr", async () => {
    const result = await runAgy(request("notice"));
    expect(result.status).toBe("SUCCESS");
    expect(result.notices).toEqual([
      "notice: run_command(rm -rf build) requires approval; add command(rm) to permissions.allow",
    ]);
  });

  test("keeps tool errors", async () => {
    const result = await runAgy(request("tool-error"));
    expect(result.toolErrors).toEqual(["run_command: exit status 2"]);
  });

  test("reports a run that a failed PERMISSION step left without an answer as denied", async () => {
    const result = await runAgy(request("denied"));
    expect(result.status).toBe("DENIED");
    expect(result.error).toBe(DENIED_ERROR);
    expect(result.toolCalls).toBe(1);
    expect(result.toolErrors).toEqual([
      'run_command: permission check failed for unsandboxed "for f in *.md": user denied permission to run command:',
    ]);
    expect(result.deniedActions).toEqual(["command(for f in *.md; do head -1 $f; done)"]);
    expect(result.notices).toHaveLength(1);
  });

  test("names the command behind the denied_actions of a run the CLI stopped", async () => {
    const result = await runAgy(request("denied-run"));
    expect(result.status).toBe("DENIED");
    expect(result.error).toBe(DENIED_ERROR);
    expect(result.response).toBe("");
    expect(result.toolCalls).toBe(2);
    expect(result.toolErrors).toEqual([]);
    expect(result.deniedActions).toEqual(["command(curl -sSI https://example.com)"]);
  });

  test("matches a denied command with a command step, not with a later file write", async () => {
    const result = await runAgy(request("denied-after-write"));
    expect(result.status).toBe("DENIED");
    expect(result.deniedActions).toEqual(["command(npm install)"]);
    expect(result.steps).toEqual([
      { n: 1, tool: "run_command", target: "npm install", state: "denied" },
      { n: 2, tool: "write_file", target: "/repo/notes.md", state: "done" },
    ]);
  });

  test("keeps every step in the order it started, with how it ended", async () => {
    const success = await runAgy(request("success"));
    expect(success.steps).toEqual([
      { n: 1, tool: "run_command", target: "ls", state: "done" },
      { n: 2, tool: "run_command", target: "ls", state: "done" },
    ]);
    expect((await runAgy(request("tool-error"))).steps).toEqual([
      { n: 1, tool: "run_command", target: "ls", state: "failed" },
    ]);
    expect((await runAgy(request("denied"))).steps).toEqual([
      {
        n: 1,
        tool: "run_command",
        target: "for f in *.md; do head -1 $f; done",
        state: "denied",
      },
    ]);
  });

  test("passes the steps so far with each progress update", async () => {
    const updates: Array<readonly unknown[] | undefined> = [];
    const result = await runAgy(
      request("denied-run", { onProgress: (_title, steps) => updates.push(steps && [...steps]) }),
    );
    // The denied curl step is reported as running when it starts, then as done when it ends.
    expect(updates).toContainEqual([
      { n: 1, tool: "run_command", target: "ls", state: "done" },
      { n: 2, tool: "run_command", target: "curl -sSI https://example.com", state: "running" },
    ]);
    expect(result.steps).toEqual([
      { n: 1, tool: "run_command", target: "ls", state: "done" },
      { n: 2, tool: "run_command", target: "curl -sSI https://example.com", state: "denied" },
    ]);
  });

  test("names a step and what it acts on as soon as it starts", async () => {
    const titles: string[] = [];
    await runAgy(request("denied-run", { onProgress: (title) => titles.push(title) }));
    // The denied curl step starts after one finished tool call and never reports output.
    expect(titles).toContain(
      "Antigravity: run_command curl -sSI https://example.com (1 tool call)",
    );
  });

  test("keeps a successful run with an answer successful and lists no denial", async () => {
    const result = await runAgy(request("success"));
    expect(result.deniedActions).toEqual([]);
  });

  test("fails with the streamed text and stderr when the CLI exits without a result", async () => {
    const result = await runAgy(request("crash"));
    expect(result.status).toBe("FAILED");
    expect(result.response).toBe("Half an ans");
    expect(result.error).toContain("code 3");
    expect(result.stderrTail).toContain("fatal: lost connection");
  });

  test("stops the process when the signal aborts", async () => {
    const controller = new AbortController();
    const req = request("hang", {
      signal: controller.signal,
      killGraceMs: 200,
      onProgress: (title) => {
        if (title.startsWith("Antigravity started")) controller.abort();
      },
    });
    const result = await runAgy(req);
    expect(result.status).toBe("CANCELLED");
    expect(result.response).toBe("Working on it");
    expect(alive(recorded(req.record).pid)).toBe(false);
  });

  test("stops at once and says how to sign in when the CLI asks for authentication", async () => {
    const req = request("auth", { killGraceMs: 200 });
    const started = Date.now();
    const result = await runAgy(req);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(result.status).toBe("FAILED");
    expect(result.error).toBe(NOT_SIGNED_IN_ERROR);
    expect(result.stderrTail).toBe("");
    expect(alive(recorded(req.record).pid)).toBe(false);
  });

  test("stops a run with no sign of progress, and the command it hung on", async () => {
    const req = request("stall", { stallMs: 300, killGraceMs: 200 });
    const started = Date.now();
    const result = await runAgy(req);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(result.status).toBe("STALLED");
    expect(result.stalledStep).toBe("run_command ssh host 'opencode run'");
    expect(result.error).toContain("made no progress");
    expect(result.error).toContain("ssh host 'opencode run'");
    expect(result.conversationID).toBe("conv-123");
    // The hung command ran in a process group of its own, as agy's commands do.
    const hung = Number(readFileSync(`${req.record}.hung`, "utf8"));
    await Bun.sleep(100);
    expect(alive(hung)).toBe(false);
    expect(alive(recorded(req.record).pid)).toBe(false);
  });

  test("counts changes to the CLI's files as progress while the stream is quiet", async () => {
    const quiet = await runAgy(request("slow", { stallMs: 300, killGraceMs: 200 }));
    expect(quiet.status).toBe("STALLED");
    const busy = await runAgy(
      request("slow", { stallMs: 300, killGraceMs: 200, activity: () => Date.now() }),
    );
    expect(busy.status).toBe("SUCCESS");
    expect(busy.response).toBe("Slow but done.\n");
    expect((await runAgy(request("slow"))).status).toBe("SUCCESS");
  });

  test("kills a CLI that outlives its timeout", async () => {
    const req = request("hang", { timeoutMinutes: 0.0005, backstopGraceMs: 50, killGraceMs: 200 });
    const result = await runAgy(req);
    expect(result.status).toBe("TIMEOUT");
    expect(result.error).toContain("did not finish");
    expect(alive(recorded(req.record).pid)).toBe(false);
  });

  test("tells a run the CLI cut short at its time limit from a failed one", async () => {
    const result = await runAgy(request("print-timeout"));
    expect(result.status).toBe("TIMEOUT");
    expect(result.error).toContain("terminated conv-123/task-2 (gh run watch 42, running 13s)");
    expect(result.response).toBe("Waiting for the pipeline.\n");
    expect(result.conversationID).toBe("conv-123");
    expect(result.steps).toEqual([
      { n: 1, tool: "run_command", target: "gh run watch 42", state: "running" },
    ]);
  });

  test("never kills a run without a time limit", async () => {
    const result = await runAgy(request("slow", { timeoutMinutes: 0, backstopGraceMs: 50 }));
    expect(result.status).toBe("SUCCESS");
    expect(result.response).toBe("Slow but done.\n");
  });

  test("reports a missing executable", async () => {
    const result = await runAgy({
      command: [join(workdir(), "no-such-agy")],
      cwd: workdir(),
      task: "t",
      timeoutMinutes: 1,
      signal: new AbortController().signal,
    });
    expect(result.status).toBe("FAILED");
    expect(result.error).toContain("could not start");
  });
});
