/**
 * Follows the transcript the Antigravity CLI keeps for each conversation, for `agy-follow`.
 *
 * The headless stream the plugin reads carries the tool calls but not the reasoning. The CLI also
 * writes every step to `brain/<conversation>/.system_generated/logs/transcript.jsonl` as the run
 * goes on: the reasoning summary of each turn, the tool calls with all their arguments, the plan,
 * and the results. That file is internal to the CLI and undocumented, so everything here reads it
 * leniently: unknown entries and fields are skipped.
 */
import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";

type JsonObject = Record<string, unknown>;

function asObject(value: unknown): JsonObject | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonObject)
    : undefined;
}

/** The CLI stores tool arguments as JSON text, sometimes twice over; this undoes it. */
function decode(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

function oneLine(value: unknown): string {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return (text ?? "").replace(/\s+/g, " ").trim();
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

const TARGET_KEYS = ["CommandLine", "Path", "AbsolutePath", "TargetFile", "Url"] as const;

function describeToolCall(call: JsonObject): string {
  const name = typeof call.name === "string" ? call.name : "tool";
  const raw = asObject(decode(call.args)) ?? {};
  const args = Object.fromEntries(Object.entries(raw).map(([key, value]) => [key, decode(value)]));
  if (name === "update_steps" && Array.isArray(args.steps)) {
    const steps = args.steps.map((entry) => {
      const step = asObject(entry);
      const mark = step?.status === "completed" ? "✔ " : step?.status === "in_progress" ? "▸ " : "";
      return `${mark}${oneLine(step?.title ?? "")}`;
    });
    return `☐ plan: ${steps.join(" | ")}`;
  }
  const key = TARGET_KEYS.find((candidate) => args[candidate] !== undefined);
  const { toolSummary, ...rest } = args;
  const target = clip(oneLine(key === undefined ? rest : args[key]), 200);
  const summary = toolSummary === undefined ? "" : `  (${oneLine(toolSummary)})`;
  return `▶ ${name}: ${target}${summary}`;
}

/** Readable lines for one transcript entry; none for entries without anything to show. */
export function formatTranscriptEntry(entry: unknown): string[] {
  const item = asObject(entry);
  if (!item) return [];
  if (item.type === "USER_INPUT") {
    const text = oneLine(String(item.content ?? "").replace(/<\/?USER_REQUEST>/g, ""));
    return text === "" ? [] : [`◆ task: ${clip(text, 200)}`];
  }
  if (item.type === "PLANNER_RESPONSE") {
    const lines: string[] = [];
    const thinking = oneLine(item.thinking ?? "");
    if (thinking !== "") lines.push(`· ${thinking}`);
    const content = oneLine(item.content ?? "");
    if (content !== "") lines.push(`» ${clip(content, 300)}`);
    if (Array.isArray(item.tool_calls)) {
      for (const call of item.tool_calls) {
        const object = asObject(call);
        if (object) lines.push(describeToolCall(object));
      }
    }
    return lines;
  }
  if (item.type === "GENERIC" && typeof item.exit_code === "number" && item.exit_code !== 0) {
    return [`  ↳ exit ${item.exit_code}`];
  }
  return [];
}

export function transcriptPath(brainDir: string, conversationID: string): string {
  return join(brainDir, conversationID, ".system_generated", "logs", "transcript.jsonl");
}

function modified(path: string): number | undefined {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return undefined;
  }
}

/**
 * Latest change (epoch ms) to what the CLI writes for a conversation while it works: the output
 * file of each command (`tasks/task-<n>.log`, foreground or background) and the transcript. A
 * command that keeps printing shows the run is alive while the stream itself is quiet.
 */
export function latestActivity(brainDir: string, conversationID: string): number | undefined {
  const root = join(brainDir, conversationID, ".system_generated");
  let latest = modified(transcriptPath(brainDir, conversationID));
  let names: string[];
  try {
    names = readdirSync(join(root, "tasks"));
  } catch {
    return latest;
  }
  for (const name of names) {
    const time = modified(join(root, "tasks", name));
    if (time !== undefined && (latest === undefined || time > latest)) latest = time;
  }
  return latest;
}

/**
 * The transcript of the conversation whose id starts with `conversation`, or of the most recently
 * active conversation when none is given.
 */
export function findTranscript(
  brainDir: string,
  conversation?: string,
): { conversationID: string; path: string } | undefined {
  if (!existsSync(brainDir)) return undefined;
  let found: { conversationID: string; path: string; modified: number } | undefined;
  for (const entry of readdirSync(brainDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (conversation !== undefined && !entry.name.startsWith(conversation)) continue;
    const path = transcriptPath(brainDir, entry.name);
    if (!existsSync(path)) continue;
    const modified = statSync(path).mtimeMs;
    if (found === undefined || modified > found.modified) {
      found = { conversationID: entry.name, path, modified };
    }
  }
  return found === undefined
    ? undefined
    : { conversationID: found.conversationID, path: found.path };
}

export interface FollowOptions {
  /** Keep reading what the CLI appends; otherwise stop at the current end of the file. */
  readonly follow: boolean;
  readonly write: (line: string) => void;
  readonly signal?: AbortSignal;
  readonly pollMs?: number;
}

function pause(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

/** Writes the transcript's readable lines, then, when following, each entry as the CLI adds it. */
export async function followTranscript(path: string, options: FollowOptions): Promise<void> {
  let position = 0;
  let pending = "";
  let decoder = new StringDecoder("utf8");

  const readNew = (): void => {
    const size = statSync(path).size;
    if (size < position) {
      // Rewritten from the start (for example when the CLI compacts a conversation).
      position = 0;
      pending = "";
      decoder = new StringDecoder("utf8");
    }
    if (size === position) return;
    const buffer = Buffer.alloc(size - position);
    const fd = openSync(path, "r");
    try {
      readSync(fd, buffer, 0, buffer.length, position);
    } finally {
      closeSync(fd);
    }
    position = size;
    const lines = (pending + decoder.write(buffer)).split("\n");
    pending = lines.pop() ?? "";
    for (const line of lines) {
      if (line.trim() === "") continue;
      let entry: unknown;
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }
      for (const text of formatTranscriptEntry(entry)) options.write(text);
    }
  };

  readNew();
  while (options.follow && !options.signal?.aborted) {
    await pause(options.pollMs ?? 500, options.signal);
    if (!options.signal?.aborted) readNew();
  }
}
