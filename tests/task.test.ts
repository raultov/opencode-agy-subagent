import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resumePrompt, runTask, type TaskRequest } from "../src/task.js";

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

describe("runTask", () => {
  test("returns a run without denials as it is", async () => {
    const result = await runTask(request("success"));
    expect(result.status).toBe("SUCCESS");
    expect(result.resumes).toBe(0);
    expect(result.durationSeconds).toBe(75.4);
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
