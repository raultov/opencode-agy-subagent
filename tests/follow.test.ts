import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  findTranscript,
  followTranscript,
  formatTranscriptEntry,
  latestActivity,
  transcriptPath,
} from "../src/follow.js";

let brain: string;

beforeEach(() => {
  brain = mkdtempSync(join(tmpdir(), "agy-follow-"));
});

afterEach(() => {
  rmSync(brain, { recursive: true, force: true });
});

/** Shapes seen in agy 1.6.1 transcripts; tool arguments are JSON text, string values twice over. */
const planner = {
  type: "PLANNER_RESPONSE",
  step_index: 7,
  thinking: "Sandbox blocks network calls,\nso the version check needs to run outside it.\n\n",
  tool_calls: [
    {
      name: "run_command",
      args: {
        CommandLine: '"bash scripts/check-versions.sh"',
        BypassSandbox: "true",
        toolSummary: '"Check component versions"',
      },
    },
    { name: "read_file", args: { Path: '"/repo/README.md"' } },
    {
      name: "update_steps",
      args: {
        steps:
          '[{"status":"completed","title":"Read docs"},{"status":"in_progress","title":"Update tools"},{"status":"pending","title":"Report"}]',
      },
    },
    { name: "search_web", args: '{"query":"\\"knot release\\""}' },
  ],
};

describe("formatTranscriptEntry", () => {
  test("shows the reasoning, each tool call with its target and summary, and the plan", () => {
    expect(formatTranscriptEntry(planner)).toEqual([
      "· Sandbox blocks network calls, so the version check needs to run outside it.",
      "▶ run_command: bash scripts/check-versions.sh  (Check component versions)",
      "▶ read_file: /repo/README.md",
      "☐ plan: ✔ Read docs | ▸ Update tools | Report",
      '▶ search_web: {"query":"knot release"}',
    ]);
  });

  test("shows the task, answers and failed exit codes, and skips the rest", () => {
    expect(
      formatTranscriptEntry({
        type: "USER_INPUT",
        content: "<USER_REQUEST>\nUpdate it\n</USER_REQUEST>",
      }),
    ).toEqual(["◆ task: Update it"]);
    expect(formatTranscriptEntry({ type: "PLANNER_RESPONSE", content: "All done." })).toEqual([
      "» All done.",
    ]);
    expect(formatTranscriptEntry({ type: "GENERIC", exit_code: 4, content: "x" })).toEqual([
      "  ↳ exit 4",
    ]);
    expect(formatTranscriptEntry({ type: "GENERIC", exit_code: 0, content: "x" })).toEqual([]);
    expect(formatTranscriptEntry({ type: "SYSTEM_MESSAGE", content: "x" })).toEqual([]);
    expect(formatTranscriptEntry("not an object")).toEqual([]);
  });
});

function transcript(id: string, lines: unknown[], modifiedSecondsAgo = 0): string {
  const path = transcriptPath(brain, id);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
  const time = Date.now() / 1_000 - modifiedSecondsAgo;
  utimesSync(path, time, time);
  return path;
}

describe("findTranscript", () => {
  test("picks the most recently written transcript, or the one an id prefix names", () => {
    transcript("aaaa-old", [], 60);
    const recent = transcript("bbbb-new", []);
    mkdirSync(join(brain, "cccc-no-transcript"));

    expect(findTranscript(brain)).toEqual({ conversationID: "bbbb-new", path: recent });
    expect(findTranscript(brain, "aaaa")?.conversationID).toBe("aaaa-old");
    expect(findTranscript(brain, "cccc")).toBeUndefined();
    expect(findTranscript(join(brain, "missing"))).toBeUndefined();
  });
});

describe("latestActivity", () => {
  test("takes the latest change among the transcript and the command output files", () => {
    const path = transcript("conv", [], 120);
    const tasks = join(dirname(dirname(path)), "tasks");
    mkdirSync(tasks);
    writeFileSync(join(tasks, "task-1.log"), "");
    writeFileSync(join(tasks, "task-2.log"), "still printing\n");
    const now = Date.now() / 1_000;
    utimesSync(join(tasks, "task-1.log"), now - 300, now - 300);
    utimesSync(join(tasks, "task-2.log"), now - 5, now - 5);

    expect(Math.round((latestActivity(brain, "conv") ?? 0) / 1_000)).toBe(Math.round(now - 5));
    rmSync(tasks, { recursive: true });
    expect(Math.round((latestActivity(brain, "conv") ?? 0) / 1_000)).toBe(Math.round(now - 120));
    expect(latestActivity(brain, "missing")).toBeUndefined();
  });
});

describe("followTranscript", () => {
  test("prints what is there and stops when not following", async () => {
    const path = transcript("conv", [{ type: "USER_INPUT", content: "Task" }, planner]);
    const lines: string[] = [];
    await followTranscript(path, { follow: false, write: (line) => lines.push(line) });
    expect(lines[0]).toBe("◆ task: Task");
    expect(lines).toHaveLength(6);
  });

  test("prints entries as they are appended, even split mid-line, until stopped", async () => {
    const path = transcript("conv", [{ type: "USER_INPUT", content: "Task" }]);
    const lines: string[] = [];
    const controller = new AbortController();
    const done = followTranscript(path, {
      follow: true,
      pollMs: 10,
      signal: controller.signal,
      write: (line) => lines.push(line),
    });
    const entry = JSON.stringify({ type: "PLANNER_RESPONSE", content: "Résumé ✔" });
    const bytes = Buffer.from(`${entry}\n`);
    // Split inside the multi-byte "✔" to check that partial characters wait for the rest.
    const cut = bytes.indexOf(Buffer.from("✔")) + 1;
    appendFileSync(path, bytes.subarray(0, cut));
    await Bun.sleep(50);
    expect(lines).toEqual(["◆ task: Task"]);
    appendFileSync(path, bytes.subarray(cut));
    await Bun.sleep(50);
    controller.abort();
    await done;
    expect(lines).toEqual(["◆ task: Task", "» Résumé ✔"]);
  });
});
