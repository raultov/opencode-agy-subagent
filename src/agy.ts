/**
 * Runs one Antigravity CLI task in headless mode (`agy --prompt=… --output-format stream-json`)
 * and collects its result.
 *
 * The CLI is spawned unmodified, as a child process, with its own sign-in and its own permission
 * settings; nothing here reads or forwards Antigravity credentials. That is the use Google's
 * Antigravity terms allow (calling the harness as a tool or subagent from another harness), as
 * opposed to driving it as a model backend.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { Effort } from "./settings.js";

export interface Usage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly thinkingTokens: number;
  readonly cacheReadTokens: number;
  readonly totalTokens: number;
}

export interface RunRequest {
  /** Executable followed by any leading arguments, e.g. `["agy"]`. */
  readonly command: readonly string[];
  readonly cwd: string;
  readonly task: string;
  readonly model?: string;
  readonly effort?: Effort;
  readonly conversationID?: string;
  readonly timeoutMinutes: number;
  readonly signal: AbortSignal;
  readonly onProgress?: (title: string) => void;
  /** Delay between SIGTERM and SIGKILL when a run is stopped. */
  readonly killGraceMs?: number;
  /** Extra time after `--print-timeout` before the process is killed from here. */
  readonly backstopGraceMs?: number;
}

export interface RunResult {
  /** CLI terminal status (`SUCCESS`, `ERROR`, …), or `CANCELLED`/`FAILED` when no result arrived. */
  readonly status: string;
  readonly response: string;
  readonly error?: string;
  readonly conversationID?: string;
  readonly model?: string;
  readonly durationSeconds?: number;
  readonly usage?: Usage;
  readonly toolCalls: number;
  readonly toolErrors: readonly string[];
  /** Permission notices the CLI printed (actions it skipped for lack of approval). */
  readonly notices: readonly string[];
  readonly exitCode: number | null;
  readonly stderrTail: string;
}

export function buildArgs(request: RunRequest): string[] {
  // `--prompt=` keeps a task that starts with "-" from being read as a flag.
  const args = [
    ...request.command.slice(1),
    `--prompt=${request.task}`,
    "--output-format",
    "stream-json",
    "--print-timeout",
    `${request.timeoutMinutes}m`,
  ];
  if (request.model !== undefined) args.push("--model", request.model);
  if (request.effort !== undefined) args.push("--effort", request.effort);
  if (request.conversationID !== undefined) args.push("--conversation", request.conversationID);
  return args;
}

type JsonObject = Record<string, unknown>;

function asObject(value: unknown): JsonObject | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonObject)
    : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function parseUsage(value: unknown): Usage | undefined {
  const usage = asObject(value);
  if (!usage) return undefined;
  return {
    inputTokens: asNumber(usage.input_tokens) ?? 0,
    outputTokens: asNumber(usage.output_tokens) ?? 0,
    thinkingTokens: asNumber(usage.thinking_tokens) ?? 0,
    cacheReadTokens: asNumber(usage.cache_read_tokens) ?? 0,
    totalTokens: asNumber(usage.total_tokens) ?? 0,
  };
}

const MAX_ERROR_CHARS = 300;

/** First line of a tool error, bounded: the CLI appends multi-line guidance meant for its own model. */
function firstLine(message: string): string {
  const line = message.split(/\r?\n/, 1)[0]?.trim() ?? "";
  return line.length > MAX_ERROR_CHARS ? `${line.slice(0, MAX_ERROR_CHARS)}…` : line;
}

const NOTICE_PATTERN =
  /\b(denied|not allowed|requires? (approval|permission)|permissions?\.allow)\b/i;
const MAX_NOTICES = 10;
const STDERR_TAIL_CHARS = 4_000;

/** Mutable state collected while the stream is read. */
class RunState {
  conversationID: string | undefined;
  model: string | undefined;
  result: JsonObject | undefined;
  streamedText = "";
  toolCalls = 0;
  readonly toolErrors: string[] = [];
  readonly notices: string[] = [];
  stderrTail = "";

  handleEvent(event: JsonObject, onProgress: ((title: string) => void) | undefined): void {
    const kind = asString(event.event);
    if (kind === "init") {
      this.conversationID ??= asString(event.conversation_id);
      this.model = asString(asObject(event.init)?.model) ?? this.model;
      onProgress?.("Antigravity started");
      return;
    }
    if (kind === "result") {
      this.result = asObject(event.result);
      return;
    }
    if (kind !== "step_update") return;
    const step = asObject(event.step_update);
    if (!step) return;
    this.conversationID ??= asString(step.conversation_id);
    const stepType = asString(step.step_type);
    const state = asString(step.state);
    if (stepType === "agent_response") {
      this.streamedText += asString(step.text_delta) ?? "";
      return;
    }
    // A finished tool step ends in DONE, or in ERROR when it failed or was denied.
    if (stepType === "tool" && (state === "DONE" || state === "ERROR")) {
      this.toolCalls += 1;
      const toolName = asString(step.tool_name) ?? "tool";
      const error = asObject(asObject(step.tool_info)?.error);
      const message = asString(error?.message) ?? (state === "ERROR" ? "failed" : undefined);
      if (message !== undefined) this.toolErrors.push(`${toolName}: ${firstLine(message)}`);
      onProgress?.(`Antigravity: ${toolName} (${this.toolCalls} tool calls)`);
      return;
    }
    if (step.subagent_info !== undefined && state === "ACTIVE") {
      onProgress?.("Antigravity: running subagents");
    }
  }

  handleStderr(chunk: string): void {
    this.stderrTail = (this.stderrTail + chunk).slice(-STDERR_TAIL_CHARS);
    for (const line of chunk.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed === "" || !NOTICE_PATTERN.test(trimmed)) continue;
      if (this.notices.length < MAX_NOTICES && !this.notices.includes(trimmed)) {
        this.notices.push(trimmed);
      }
    }
  }
}

/** Parses one NDJSON line; anything that is not a JSON object is ignored. */
export function parseLine(line: string): JsonObject | undefined {
  const trimmed = line.trim();
  if (trimmed === "") return undefined;
  try {
    return asObject(JSON.parse(trimmed));
  } catch {
    return undefined;
  }
}

function stopProcess(child: ChildProcess, killGraceMs: number): void {
  const signalGroup = (signal: NodeJS.Signals): void => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    try {
      // The child leads its own process group on POSIX, so tools it started stop with it.
      if (process.platform !== "win32" && child.pid !== undefined) process.kill(-child.pid, signal);
      else child.kill(signal);
    } catch {
      child.kill(signal);
    }
  };
  signalGroup("SIGTERM");
  const timer = setTimeout(() => signalGroup("SIGKILL"), killGraceMs);
  timer.unref();
}

export async function runAgy(request: RunRequest): Promise<RunResult> {
  const [executable] = request.command;
  if (executable === undefined) throw new Error("no Antigravity CLI executable configured");
  const state = new RunState();
  const killGraceMs = request.killGraceMs ?? 5_000;
  let stopReason: "cancelled" | "timeout" | undefined;
  let spawnError: Error | undefined;

  const child = spawn(executable, buildArgs(request), {
    cwd: request.cwd,
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
    windowsHide: true,
  });

  const stop = (reason: "cancelled" | "timeout"): void => {
    stopReason ??= reason;
    stopProcess(child, killGraceMs);
  };
  const onAbort = (): void => stop("cancelled");
  if (request.signal.aborted) onAbort();
  else request.signal.addEventListener("abort", onAbort, { once: true });

  // `--print-timeout` makes the CLI finish on its own; this only catches a CLI that hangs past it.
  const backstopMs = request.timeoutMinutes * 60_000 + (request.backstopGraceMs ?? 60_000);
  const backstop = setTimeout(() => stop("timeout"), backstopMs);
  backstop.unref();

  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => state.handleStderr(chunk));

  const exited = new Promise<number | null>((resolve) => {
    child.once("error", (error) => {
      spawnError = error;
      resolve(null);
    });
    child.once("close", (code) => resolve(code));
  });

  if (child.stdout) {
    const lines = createInterface({ input: child.stdout, crlfDelay: Number.POSITIVE_INFINITY });
    // A process that failed to start never closes its stdout; end the read loop instead.
    child.once("error", () => lines.close());
    for await (const line of lines) {
      const event = parseLine(line);
      if (event) state.handleEvent(event, request.onProgress);
    }
  }
  const exitCode = await exited;
  clearTimeout(backstop);
  request.signal.removeEventListener("abort", onAbort);

  const base = {
    toolCalls: state.toolCalls,
    toolErrors: state.toolErrors,
    notices: state.notices,
    exitCode,
    stderrTail: state.stderrTail.trim(),
    ...(state.conversationID === undefined ? {} : { conversationID: state.conversationID }),
    ...(state.model === undefined ? {} : { model: state.model }),
  };

  if (spawnError !== undefined) {
    return {
      ...base,
      status: "FAILED",
      response: "",
      error: `could not start "${executable}": ${spawnError.message}`,
    };
  }
  const result = state.result;
  if (result === undefined || stopReason !== undefined) {
    const error =
      stopReason === "cancelled"
        ? "the run was stopped before it finished"
        : stopReason === "timeout"
          ? `the CLI did not finish within ${request.timeoutMinutes} minutes`
          : `the CLI exited (code ${exitCode ?? "none"}) without a result`;
    return {
      ...base,
      status: stopReason === "cancelled" ? "CANCELLED" : "FAILED",
      response: state.streamedText,
      error,
    };
  }
  const conversationID = asString(result.conversation_id) ?? state.conversationID;
  const durationSeconds = asNumber(result.duration_seconds);
  const usage = parseUsage(result.usage);
  const error = asString(result.error);
  return {
    ...base,
    status: asString(result.status) ?? "UNKNOWN",
    response: asString(result.response) ?? state.streamedText,
    ...(error === undefined || error === "" ? {} : { error }),
    ...(conversationID === undefined || conversationID === "" ? {} : { conversationID }),
    ...(durationSeconds === undefined ? {} : { durationSeconds }),
    ...(usage === undefined ? {} : { usage }),
  };
}
