/**
 * The history the TUI's activity panel shows: every `agy_task` call of a session tree and the steps
 * Antigravity took in it. Finished calls come from the session's messages, where each call's result
 * metadata keeps its steps, so the history survives TUI restarts; running calls come from their live
 * progress. Kept free of JSX and Solid so it can be tested without a renderer.
 */
import { formatDuration } from "./format.js";
import { type AgyStep, PROGRESS_SOURCE, parseSteps } from "./progress.js";
import type { AgyRun } from "./runs.js";

export interface AgyCall {
  readonly sessionID: string;
  readonly callID: string;
  readonly state: "running" | "completed" | "error";
  /** The run's own status once finished: `SUCCESS`, `DENIED`, `FAILED`, … */
  readonly status?: string;
  /** First line of the brief. */
  readonly task: string;
  readonly conversationID?: string;
  readonly steps: readonly AgyStep[];
  /** Steps in the call, including those not in `steps`. */
  readonly stepCount: number;
  readonly startedAt?: number;
  readonly endedAt?: number;
}

type JsonObject = Record<string, unknown>;

function asObject(value: unknown): JsonObject | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonObject)
    : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

const MAX_TASK_CHARS = 160;

function firstLine(text: unknown): string {
  const line = (typeof text === "string" ? text : "").trim().split(/\r?\n/, 1)[0] ?? "";
  return line.length > MAX_TASK_CHARS ? `${line.slice(0, MAX_TASK_CHARS)}…` : line;
}

/** The `agy_task` calls in one session's messages, oldest first. */
export function callsFromMessages(sessionID: string, messages: readonly unknown[]): AgyCall[] {
  const calls: AgyCall[] = [];
  for (const message of messages) {
    const record = asObject(message);
    if (record?.type !== "assistant" || !Array.isArray(record.content)) continue;
    for (const entry of record.content) {
      const part = asObject(entry);
      if (part?.type !== "tool" || part.name !== PROGRESS_SOURCE || typeof part.id !== "string") {
        continue;
      }
      const state = asObject(part.state);
      const status = state?.status;
      if (status !== "running" && status !== "completed" && status !== "error") continue;
      const metadata = asObject(state?.metadata);
      const ours = metadata?.source === PROGRESS_SOURCE;
      const steps = (ours ? parseSteps(metadata?.steps) : undefined) ?? [];
      const time = asObject(part.time);
      const startedAt = asNumber(ours ? metadata?.startedAt : undefined) ?? asNumber(time?.created);
      const endedAt = asNumber(time?.completed);
      const runStatus = ours && status !== "running" ? metadata?.status : undefined;
      const conversationID = ours ? metadata?.conversationID : undefined;
      calls.push({
        sessionID,
        callID: part.id,
        state: status,
        ...(typeof runStatus === "string" ? { status: runStatus } : {}),
        task: firstLine(asObject(state?.input)?.task),
        ...(typeof conversationID === "string" ? { conversationID } : {}),
        steps,
        stepCount: Math.max(asNumber(ours ? metadata?.stepCount : undefined) ?? 0, steps.length),
        ...(startedAt === undefined ? {} : { startedAt }),
        ...(endedAt === undefined ? {} : { endedAt }),
      });
    }
  }
  return calls;
}

/**
 * Puts the live progress of running calls over what the messages hold, and adds running calls the
 * messages do not show yet.
 */
export function withLiveRuns(calls: readonly AgyCall[], runs: readonly AgyRun[]): AgyCall[] {
  const live = new Map(runs.map((run) => [`${run.sessionID}\u0000${run.callID}`, run]));
  const merged = calls.map((call) => {
    const key = `${call.sessionID}\u0000${call.callID}`;
    const run = live.get(key);
    if (run === undefined || call.state !== "running") return call;
    live.delete(key);
    return {
      ...call,
      steps: run.steps,
      stepCount: Math.max(run.stepCount, call.stepCount),
      startedAt: run.startedAt,
    };
  });
  for (const run of live.values()) {
    if (calls.some((call) => call.sessionID === run.sessionID && call.callID === run.callID)) {
      continue;
    }
    merged.push({
      sessionID: run.sessionID,
      callID: run.callID,
      state: "running",
      task: "",
      steps: run.steps,
      stepCount: run.stepCount,
      startedAt: run.startedAt,
    });
  }
  return merged;
}

const STEP_MARKS: Record<AgyStep["state"], string> = {
  running: "▸",
  done: "✓",
  failed: "✗",
  denied: "⊘",
};

const MAX_LINE_TARGET_CHARS = 160;

/** One step as a line: `✓ 12 run_command bun test`. */
export function stepLine(step: AgyStep): string {
  const target =
    step.target === undefined
      ? ""
      : ` ${step.target.length > MAX_LINE_TARGET_CHARS ? `${step.target.slice(0, MAX_LINE_TARGET_CHARS)}…` : step.target}`;
  return `${STEP_MARKS[step.state]} ${step.n} ${step.tool}${target}`;
}

/** A call's heading: its outcome, how long it ran, its steps and its Antigravity conversation. */
export function callHeading(call: AgyCall, now: number): string {
  const outcome =
    call.state === "running"
      ? "running"
      : (call.status ?? (call.state === "error" ? "ERROR" : "finished"));
  const parts = [`agy_task · ${outcome}`];
  if (call.startedAt !== undefined) {
    parts.push(formatDuration(((call.endedAt ?? now) - call.startedAt) / 1_000));
  }
  parts.push(`${call.stepCount} step${call.stepCount === 1 ? "" : "s"}`);
  if (call.conversationID !== undefined) parts.push(`conversation ${call.conversationID}`);
  return parts.join(" · ");
}

/** A note for the steps a call had beyond those it still lists, or undefined. */
export function earlierStepsNote(call: { steps: readonly AgyStep[]; stepCount: number }) {
  const hidden = call.stepCount - call.steps.length;
  return hidden > 0 ? `… ${hidden} earlier step${hidden === 1 ? "" : "s"}` : undefined;
}
