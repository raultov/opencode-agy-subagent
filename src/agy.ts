/**
 * Runs one Antigravity CLI task in headless mode (`agy --prompt=… --output-format stream-json`)
 * and collects its result.
 *
 * The CLI is spawned unmodified, as a child process, with its own sign-in and its own permission
 * settings; nothing here reads or forwards Antigravity credentials. That is the use Google's
 * Antigravity terms allow (calling the harness as a tool or subagent from another harness), as
 * opposed to driving it as a model backend.
 */
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
import { formatDuration } from "./format.js";
import { homeDirectory } from "./permissions.js";
import type { AgyStep, StepState } from "./progress.js";
import type { Effort } from "./settings.js";

/** Receives each progress title, with Antigravity's steps so far. */
export type ProgressListener = (title: string, steps?: readonly AgyStep[]) => void;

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
  /** Settings for this run only (`agy --settings`); each top-level key replaces the user's. */
  readonly settings?: Readonly<Record<string, unknown>>;
  /** Wall-clock limit; 0 sets none. */
  readonly timeoutMinutes: number;
  readonly signal: AbortSignal;
  readonly onProgress?: ProgressListener;
  /** Delay between SIGTERM and SIGKILL when a run is stopped. */
  readonly killGraceMs?: number;
  /** Time without any sign of progress after which the run is stopped as stalled; 0 or unset never. */
  readonly stallMs?: number;
  /**
   * Latest change (epoch ms) to the files the CLI writes for a conversation while it works: command
   * output and transcript. A command that prints keeps a run alive though the stream is quiet.
   */
  readonly activity?: (conversationID: string) => number | undefined;
  /** Extra time after `--print-timeout` before the process is killed from here. */
  readonly backstopGraceMs?: number;
}

export interface RunResult {
  /**
   * CLI terminal status (`SUCCESS`, `ERROR`, …); `CANCELLED`/`FAILED` when no result arrived,
   * `DENIED` when the run ended without an answer because headless mode denied an action,
   * `STALLED` when it was stopped after making no progress, and `TIMEOUT` when it reached
   * `timeoutMinutes` while still working.
   */
  readonly status: string;
  /** The step that was running when a stalled run was stopped, as `tool target`. */
  readonly stalledStep?: string;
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
  /** Actions headless mode denied, as `action(target)`, e.g. `command(npm install)`. */
  readonly deniedActions: readonly string[];
  /** Antigravity's tool calls, in the order they started. */
  readonly steps: readonly AgyStep[];
  readonly exitCode: number | null;
  readonly stderrTail: string;
}

/** `--print-timeout` value: whole minutes as such (`0m` is no limit), else whole seconds. */
export function printTimeout(minutes: number): string {
  return Number.isInteger(minutes) ? `${minutes}m` : `${Math.max(1, Math.round(minutes * 60))}s`;
}

export function buildArgs(request: RunRequest): string[] {
  // `--prompt=` keeps a task that starts with "-" from being read as a flag.
  const args = [
    ...request.command.slice(1),
    `--prompt=${request.task}`,
    "--output-format",
    "stream-json",
    "--print-timeout",
    printTimeout(request.timeoutMinutes),
  ];
  if (request.model !== undefined) args.push("--model", request.model);
  if (request.effort !== undefined) args.push("--effort", request.effort);
  if (request.conversationID !== undefined) args.push("--conversation", request.conversationID);
  if (request.settings !== undefined) args.push("--settings", JSON.stringify(request.settings));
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

/**
 * What the CLI prints when it has no usable sign-in. It then waits about a minute for an
 * authorization code that a headless run can never receive, so the run is stopped at once.
 */
const AUTH_PROMPT_PATTERN = /authentication required|run 'agy' to log in/i;

export const NOT_SIGNED_IN_ERROR =
  "the Antigravity CLI is not signed in: run `agy` once in a terminal and sign in, then retry";

export const DENIED_ERROR =
  "headless mode denied an action Antigravity needed, and that ended the run before it answered";

const MAX_TARGET_CHARS = 200;

/** A tool step a denial may belong to: what it acts on, and whether it runs a command. */
interface ToolTarget {
  readonly target: string | undefined;
  readonly command: boolean;
}

/** What a tool step acts on: its command line, or else its first text parameter (a path, a URL). */
function toolTarget(parameters: unknown): ToolTarget {
  const params = asObject(parameters);
  const commandLine = asString(params?.CommandLine);
  const value =
    commandLine ??
    Object.values(params ?? {}).find((entry): entry is string => typeof entry === "string");
  const line = value?.replace(/\s+/g, " ").trim();
  const target =
    line === undefined || line === ""
      ? undefined
      : line.length > MAX_TARGET_CHARS
        ? `${line.slice(0, MAX_TARGET_CHARS)}…`
        : line;
  return { target, command: commandLine !== undefined };
}

const MAX_TITLE_TARGET_CHARS = 80;

/** Progress title for a tool step: the tool, what it acts on, and the tool calls finished so far. */
export function stepTitle(toolName: string, target: string | undefined, toolCalls: number): string {
  const home = homeDirectory();
  const shortened =
    target !== undefined && home !== "" && target.startsWith(home)
      ? `~${target.slice(home.length)}`
      : target;
  const shown =
    shortened === undefined
      ? ""
      : ` ${shortened.length > MAX_TITLE_TARGET_CHARS ? `${shortened.slice(0, MAX_TITLE_TARGET_CHARS)}…` : shortened}`;
  return `Antigravity: ${toolName}${shown} (${toolCalls} tool call${toolCalls === 1 ? "" : "s"})`;
}

/** Removes and returns the latest step of the wanted kind, with its key. */
function takeLatest(
  pool: Array<[number, ToolTarget]>,
  command: boolean,
): [number, ToolTarget] | undefined {
  for (let index = pool.length - 1; index >= 0; index -= 1) {
    if (pool[index]?.[1].command === command) return pool.splice(index, 1)[0];
  }
  return undefined;
}

/** Mutable state collected while the stream is read. */
class RunState {
  conversationID: string | undefined;
  model: string | undefined;
  result: JsonObject | undefined;
  streamedText = "";
  toolCalls = 0;
  readonly toolErrors: string[] = [];
  readonly notices: string[] = [];
  readonly deniedActions: string[] = [];
  /** Antigravity's tool calls in the order they started: the history the TUI shows. */
  readonly steps: AgyStep[] = [];
  /** Position in `steps` of each tool step, by its key. */
  private readonly stepPositions = new Map<number, number>();
  /**
   * Tool steps, by key, that have not finished or finished with neither output nor error: a denied
   * step ends either way, and so does a successful file write. The key is the step index.
   */
  private readonly unanswered = new Map<number, ToolTarget>();
  /** Key for a step without an index; such a step cannot be matched to its start. */
  private unindexed = -1;
  stderrTail = "";
  authRequired = false;

  private addDenial(action: string, target: string | undefined): void {
    const text = target === undefined ? action : `${action}(${target})`;
    if (!this.deniedActions.includes(text)) this.deniedActions.push(text);
  }

  private recordStep(key: number, tool: string, target: string | undefined, state: StepState) {
    const position = this.stepPositions.get(key);
    const n = position === undefined ? this.steps.length + 1 : (this.steps[position]?.n ?? 0);
    const step: AgyStep = { n, tool, ...(target === undefined ? {} : { target }), state };
    if (position === undefined) {
      this.stepPositions.set(key, this.steps.length);
      this.steps.push(step);
    } else {
      this.steps[position] = step;
    }
  }

  /** The latest step still running, or else the latest step, as `tool target`. */
  lastOpenStep(): string | undefined {
    const running = this.steps.filter((entry) => entry.state === "running");
    const step = running.at(-1) ?? this.steps.at(-1);
    if (step === undefined) return undefined;
    return step.target === undefined ? step.tool : `${step.tool} ${step.target}`;
  }

  private markDenied(key: number): void {
    const position = this.stepPositions.get(key);
    const step = position === undefined ? undefined : this.steps[position];
    if (position !== undefined && step !== undefined) {
      this.steps[position] = { ...step, state: "denied" };
    }
  }

  handleEvent(event: JsonObject, onProgress: ProgressListener | undefined): void {
    const kind = asString(event.event);
    if (kind === "init") {
      this.conversationID ??= asString(event.conversation_id);
      this.model = asString(asObject(event.init)?.model) ?? this.model;
      // The id names the transcript to follow with `agy-follow` while the run goes on.
      onProgress?.(
        this.conversationID === undefined
          ? "Antigravity started"
          : `Antigravity started · conversation ${this.conversationID}`,
        this.steps,
      );
      return;
    }
    if (kind === "result") {
      this.result = asObject(event.result);
      // Since agy 1.6 a denied action ends the run at once, and the result lists it.
      const denied = this.result?.denied_actions;
      if (Array.isArray(denied)) {
        const actions = denied.map((entry) => {
          const item = asObject(entry);
          return asString(item?.action) ?? asString(item?.display_name) ?? "action";
        });
        // Each denial takes the latest step of its kind, so a later file write is not mistaken
        // for a denied command.
        const pool = [...this.unanswered.entries()];
        const taken = [...actions]
          .reverse()
          .map((action) => takeLatest(pool, action === "command"))
          .reverse();
        actions.forEach((action, index) => {
          const entry = taken[index];
          this.addDenial(action, entry?.[1].target);
          if (entry !== undefined) this.markDenied(entry[0]);
        });
      }
      return;
    }
    if (kind !== "step_update") return;
    const step = asObject(event.step_update);
    if (!step) return;
    this.conversationID ??= asString(step.conversation_id);
    const stepType = asString(step.step_type);
    const state = asString(step.state);
    const stepIndex = asNumber(step.step_index);
    if (stepType === "tool" && state === "ACTIVE") {
      // Shown when a step starts, so a long command is named while it runs.
      const toolName = asString(step.tool_name) ?? "tool";
      const tool = toolTarget(asObject(step.tool_info)?.parameters);
      if (stepIndex !== undefined) {
        this.unanswered.set(stepIndex, tool);
        if (!this.stepPositions.has(stepIndex)) {
          this.recordStep(stepIndex, toolName, tool.target, "running");
        }
      }
      onProgress?.(stepTitle(toolName, tool.target, this.toolCalls), this.steps);
    }
    if (stepType === "agent_response") {
      this.streamedText += asString(step.text_delta) ?? "";
      return;
    }
    // A finished tool step ends in DONE, or in ERROR when it failed or was denied.
    if (stepType === "tool" && (state === "DONE" || state === "ERROR")) {
      this.toolCalls += 1;
      const toolName = asString(step.tool_name) ?? "tool";
      const info = asObject(step.tool_info);
      const error = asObject(info?.error);
      const message = asString(error?.message) ?? (state === "ERROR" ? "failed" : undefined);
      if (message !== undefined) this.toolErrors.push(`${toolName}: ${firstLine(message)}`);
      const tool = toolTarget(info?.parameters);
      const key = stepIndex ?? this.unindexed--;
      this.unanswered.delete(key);
      // agy 1.5 reported a denial as a failed step with a PERMISSION error.
      const denied = asString(error?.type) === "PERMISSION";
      this.recordStep(
        key,
        toolName,
        tool.target,
        denied ? "denied" : message === undefined ? "done" : "failed",
      );
      if (denied) {
        this.addDenial(toolName === "run_command" ? "command" : toolName, tool.target);
      } else if (message === undefined && info?.output === undefined) {
        this.unanswered.set(key, tool);
      }
      onProgress?.(stepTitle(toolName, tool.target, this.toolCalls), this.steps);
      return;
    }
    if (step.subagent_info !== undefined && state === "ACTIVE") {
      onProgress?.("Antigravity: running subagents", this.steps);
    }
  }

  /** Returns true when this chunk shows the CLI asking for a sign-in. */
  handleStderr(chunk: string): boolean {
    this.stderrTail = (this.stderrTail + chunk).slice(-STDERR_TAIL_CHARS);
    const asksForSignIn = !this.authRequired && AUTH_PROMPT_PATTERN.test(this.stderrTail);
    if (asksForSignIn) this.authRequired = true;
    for (const line of chunk.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed === "" || !NOTICE_PATTERN.test(trimmed)) continue;
      if (this.notices.length < MAX_NOTICES && !this.notices.includes(trimmed)) {
        this.notices.push(trimmed);
      }
    }
    return asksForSignIn;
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

/**
 * Every process below `pid`. The CLI runs commands in terminals of their own process group, so
 * signalling its group alone can leave a hung command running after the CLI is gone.
 */
export function descendants(pid: number): number[] {
  const listing = spawnSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8" });
  if (listing.status !== 0 || typeof listing.stdout !== "string") return [];
  const children = new Map<number, number[]>();
  for (const line of listing.stdout.split("\n")) {
    const [child, parent] = line.trim().split(/\s+/).map(Number);
    if (child === undefined || parent === undefined || Number.isNaN(child)) continue;
    children.set(parent, [...(children.get(parent) ?? []), child]);
  }
  const found: number[] = [];
  const queue = [pid];
  for (let current = queue.shift(); current !== undefined; current = queue.shift()) {
    for (const child of children.get(current) ?? []) {
      if (child === pid || found.includes(child)) continue;
      found.push(child);
      queue.push(child);
    }
  }
  return found;
}

function stopProcess(child: ChildProcess, killGraceMs: number): void {
  if (process.platform === "win32") {
    // `/T` ends the whole tree; on Windows there is no process group to signal.
    if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
      spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
    }
    return;
  }
  // Listed before any signal: once the CLI exits, its commands are no longer below it.
  const tree = child.pid === undefined ? [] : descendants(child.pid);
  const signalAll = (signal: NodeJS.Signals): void => {
    if (child.exitCode === null && child.signalCode === null && child.pid !== undefined) {
      try {
        process.kill(-child.pid, signal);
      } catch {
        child.kill(signal);
      }
    }
    for (const pid of tree) {
      try {
        process.kill(pid, signal);
      } catch {
        // Already gone.
      }
    }
  };
  signalAll("SIGTERM");
  const timer = setTimeout(() => signalAll("SIGKILL"), killGraceMs);
  timer.unref();
}

export async function runAgy(request: RunRequest): Promise<RunResult> {
  const [executable] = request.command;
  if (executable === undefined) throw new Error("no Antigravity CLI executable configured");
  const state = new RunState();
  const killGraceMs = request.killGraceMs ?? 5_000;
  let stopReason: "cancelled" | "timeout" | "auth" | "stalled" | undefined;
  let spawnError: Error | undefined;

  const child = spawn(executable, buildArgs(request), {
    cwd: request.cwd,
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
    windowsHide: true,
  });

  const stop = (reason: "cancelled" | "timeout" | "auth" | "stalled"): void => {
    if (stopReason !== undefined) return;
    stopReason = reason;
    stopProcess(child, killGraceMs);
  };
  const onAbort = (): void => stop("cancelled");
  if (request.signal.aborted) onAbort();
  else request.signal.addEventListener("abort", onAbort, { once: true });

  // `--print-timeout` makes the CLI finish on its own; this only catches a CLI that hangs past it.
  const backstopMs = request.timeoutMinutes * 60_000 + (request.backstopGraceMs ?? 60_000);
  const backstop =
    request.timeoutMinutes > 0 ? setTimeout(() => stop("timeout"), backstopMs) : undefined;
  backstop?.unref();

  // A run counts as stalled when neither the CLI nor its commands show any sign of life: Antigravity
  // can sit waiting on a command that hangs without output, and no message reaches it mid-turn.
  let lastSign = Date.now();
  const stallMs = request.stallMs ?? 0;
  const watchdog =
    stallMs > 0
      ? setInterval(
          () => {
            const files =
              state.conversationID === undefined
                ? undefined
                : request.activity?.(state.conversationID);
            const quiet = Date.now() - Math.max(lastSign, files ?? 0);
            if (quiet >= stallMs) stop("stalled");
          },
          Math.min(15_000, Math.max(20, stallMs / 4)),
        )
      : undefined;
  watchdog?.unref();

  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => {
    lastSign = Date.now();
    if (state.handleStderr(chunk)) stop("auth");
  });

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
      lastSign = Date.now();
      const event = parseLine(line);
      if (event) state.handleEvent(event, request.onProgress);
    }
  }
  const exitCode = await exited;
  clearTimeout(backstop);
  if (watchdog !== undefined) clearInterval(watchdog);
  request.signal.removeEventListener("abort", onAbort);

  const base = {
    toolCalls: state.toolCalls,
    toolErrors: state.toolErrors,
    notices: state.notices,
    deniedActions: state.deniedActions,
    steps: state.steps,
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
  if (state.authRequired) {
    // The CLI's output here is a sign-in URL the calling model cannot use.
    return { ...base, status: "FAILED", response: "", error: NOT_SIGNED_IN_ERROR, stderrTail: "" };
  }
  const result = state.result;
  if (stopReason === "stalled") {
    const stalledStep = state.lastOpenStep();
    return {
      ...base,
      status: "STALLED",
      response: state.streamedText,
      error:
        `Antigravity made no progress for ${formatDuration(stallMs / 1_000)} (no event from the ` +
        "CLI, no output from its commands), so the run was stopped" +
        (stalledStep === undefined ? "" : ` while this step was running: ${stalledStep}`),
      ...(stalledStep === undefined ? {} : { stalledStep }),
    };
  }
  if (result === undefined || stopReason !== undefined) {
    const error =
      stopReason === "cancelled"
        ? "the run was stopped before it finished"
        : stopReason === "timeout"
          ? `the CLI did not finish within ${request.timeoutMinutes} minutes`
          : `the CLI exited (code ${exitCode ?? "none"}) without a result`;
    return {
      ...base,
      status:
        stopReason === "cancelled" ? "CANCELLED" : stopReason === "timeout" ? "TIMEOUT" : "FAILED",
      response: state.streamedText,
      error,
    };
  }
  const conversationID = asString(result.conversation_id) ?? state.conversationID;
  const durationSeconds = asNumber(result.duration_seconds);
  const usage = parseUsage(result.usage);
  // The CLI calls a run its time limit cut short an ERROR, like any other failure.
  const timedOut = result.finished_reason === "print_timeout";
  const status = timedOut ? "TIMEOUT" : (asString(result.status) ?? "UNKNOWN");
  const response = asString(result.response) ?? state.streamedText;
  // The CLI calls such a run a success, with an empty answer.
  const denied = status === "SUCCESS" && response.trim() === "" && state.deniedActions.length > 0;
  const error = denied ? DENIED_ERROR : asString(result.error);
  return {
    ...base,
    status: denied ? "DENIED" : status,
    response,
    ...(error === undefined || error === "" ? {} : { error }),
    ...(conversationID === undefined || conversationID === "" ? {} : { conversationID }),
    ...(durationSeconds === undefined ? {} : { durationSeconds }),
    ...(usage === undefined ? {} : { usage }),
  };
}
