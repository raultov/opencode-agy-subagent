/**
 * Progress and result metadata shared by the server tool and the TUI part.
 *
 * opencode's generic TUI renderer ignores a custom tool's progress metadata, so the TUI part
 * identifies this plugin's progress events by `source` and shows them in its own status line and
 * activity panel.
 */
export const PROGRESS_SOURCE = "agy_task";

export const STEP_STATES = ["running", "done", "failed", "denied"] as const;
export type StepState = (typeof STEP_STATES)[number];

/** One action Antigravity took during a task: a tool call and what it acted on. */
export interface AgyStep {
  /** Position in the task, from 1. */
  readonly n: number;
  readonly tool: string;
  /** The command, path or URL, when the step has one. */
  readonly target?: string;
  readonly state: StepState;
}

/**
 * Steps each progress update carries. An update replaces the previous one, so the latest steps
 * travel together; the TUI keeps what it has seen, and the result holds the whole history.
 */
export const PROGRESS_STEPS = 50;
/** Steps the result's metadata keeps, for the history shown after the call. */
export const RESULT_STEPS = 300;

export interface AgyProgressMetadata {
  readonly title: string;
  readonly source: typeof PROGRESS_SOURCE;
  /** When the call started (epoch ms), so a TUI that reloads mid-run still shows the right time. */
  readonly startedAt: number;
  readonly steps?: readonly AgyStep[];
  /** Steps so far, including those no longer in `steps`. */
  readonly stepCount?: number;
}

export interface AgyProgress {
  readonly title: string;
  readonly startedAt?: number;
  readonly steps?: readonly AgyStep[];
  readonly stepCount?: number;
}

/** Builds the metadata passed to `toolCtx.progress` for one progress title. */
export function progressMetadata(
  title: string,
  startedAt: number,
  steps?: readonly AgyStep[],
): AgyProgressMetadata {
  return {
    title,
    source: PROGRESS_SOURCE,
    startedAt,
    ...(steps === undefined
      ? {}
      : { steps: steps.slice(-PROGRESS_STEPS), stepCount: steps.length }),
  };
}

export interface AgyResultMetadata {
  readonly source: typeof PROGRESS_SOURCE;
  readonly status: string;
  readonly toolCalls: number;
  readonly conversationID?: string;
  readonly steps: readonly AgyStep[];
  readonly stepCount: number;
}

/** Metadata of the finished call: what the TUI's activity panel shows for it later. */
export function resultMetadata(result: {
  readonly status: string;
  readonly toolCalls: number;
  readonly conversationID?: string;
  readonly steps: readonly AgyStep[];
}): AgyResultMetadata {
  return {
    source: PROGRESS_SOURCE,
    status: result.status,
    toolCalls: result.toolCalls,
    ...(result.conversationID === undefined ? {} : { conversationID: result.conversationID }),
    steps: result.steps.slice(-RESULT_STEPS),
    stepCount: result.steps.length,
  };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** Reads a list of steps, skipping malformed entries; undefined when there is no list. */
export function parseSteps(value: unknown): AgyStep[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const steps: AgyStep[] = [];
  for (const entry of value) {
    const record = asRecord(entry);
    const n = finiteNumber(record?.n);
    const state = record?.state;
    if (record === undefined || n === undefined || typeof record.tool !== "string") continue;
    if (!(STEP_STATES as readonly unknown[]).includes(state)) continue;
    steps.push({
      n,
      tool: record.tool,
      ...(typeof record.target === "string" ? { target: record.target } : {}),
      state: state as StepState,
    });
  }
  return steps;
}

/** Reads one of this plugin's progress updates; undefined for any other tool's metadata. */
export function parseProgress(metadata: unknown): AgyProgress | undefined {
  const record = asRecord(metadata);
  if (record?.source !== PROGRESS_SOURCE || typeof record.title !== "string") return undefined;
  const title = record.title.trim();
  if (title === "") return undefined;
  const startedAt = finiteNumber(record.startedAt);
  const steps = parseSteps(record.steps);
  const stepCount = finiteNumber(record.stepCount);
  return {
    title,
    ...(startedAt === undefined ? {} : { startedAt }),
    ...(steps === undefined ? {} : { steps }),
    ...(stepCount === undefined ? {} : { stepCount }),
  };
}
