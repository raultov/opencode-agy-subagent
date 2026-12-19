/**
 * Tracks the `agy_task` calls in progress from opencode's event stream, for the TUI status line.
 * Kept free of JSX and Solid so it can be tested without a renderer.
 */
import type { Data } from "@opencode/plugin/tui/context";
import { formatDuration } from "./format.js";
import { type AgyStep, parseProgress } from "./progress.js";

export interface AgyRun {
  readonly sessionID: string;
  readonly callID: string;
  readonly title: string;
  readonly startedAt: number;
  readonly updatedAt: number;
  /** Antigravity's latest steps, as the last progress update carried them. */
  readonly steps: readonly AgyStep[];
  /** Steps so far, including those no longer in `steps`. */
  readonly stepCount: number;
}

/** A run quiet for this long says so: some steps (CI watches, test suites) last many minutes. */
export const QUIET_AFTER_MS = 15_000;

export type Unsubscribe = () => void;

type ExecutionEnd =
  "session.execution.succeeded" | "session.execution.failed" | "session.execution.interrupted";

const EXECUTION_ENDS: readonly ExecutionEnd[] = [
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
];

/** The part of the TUI's `context.data` the tracker subscribes to. */
export type RunEvents = Pick<Data, "on">;

/** The part of the TUI's `context.data.session` used to place a run in a session tree. */
export interface SessionTree {
  get(sessionID: string): { readonly parentID?: string } | undefined;
  root(sessionID: string): string;
}

function callKey(sessionID: string, callID: string): string {
  return `${sessionID}\u0000${callID}`;
}

/**
 * Follows opencode's tool events and reports the running `agy_task` calls after every change.
 * A call ends with its tool event, or with its session's execution if that event was missed.
 */
export function watchAgyRuns(
  events: RunEvents,
  onChange: (runs: readonly AgyRun[]) => void,
  clock: () => number = Date.now,
): Unsubscribe {
  const runs = new Map<string, AgyRun>();
  const publish = (): void => onChange([...runs.values()]);

  const offs: Unsubscribe[] = [
    events.on("session.tool.progress", (event) => {
      const progress = parseProgress(event.data.metadata);
      if (progress === undefined) return;
      const now = clock();
      const key = callKey(event.data.sessionID, event.data.id);
      const previous = runs.get(key);
      // A start in the future can only come from a skewed server clock; count from now instead.
      const startedAt =
        progress.startedAt !== undefined
          ? Math.min(progress.startedAt, now)
          : (previous?.startedAt ?? now);
      const steps = progress.steps ?? previous?.steps ?? [];
      runs.set(key, {
        sessionID: event.data.sessionID,
        callID: event.data.id,
        title: progress.title,
        startedAt,
        updatedAt: now,
        steps,
        stepCount: progress.stepCount ?? Math.max(previous?.stepCount ?? 0, steps.length),
      });
      publish();
    }),
    ...(["session.tool.success", "session.tool.failed"] as const).map((type) =>
      events.on(type, (event) => {
        if (runs.delete(callKey(event.data.sessionID, event.data.id))) publish();
      }),
    ),
    ...EXECUTION_ENDS.map((type) =>
      events.on(type, (event) => {
        let removed = false;
        for (const [key, run] of runs) {
          if (run.sessionID !== event.data.sessionID) continue;
          runs.delete(key);
          removed = true;
        }
        if (removed) publish();
      }),
    ),
  ];

  return () => {
    for (const off of offs) off();
    runs.clear();
  };
}

const MAX_SESSION_DEPTH = 32;

/** True when a run belongs to the viewed session or to one of its subagent sessions. */
export function belongsTo(sessions: SessionTree, runSessionID: string, viewSessionID: string) {
  if (runSessionID === viewSessionID) return true;
  let current = sessions.get(runSessionID)?.parentID;
  for (let depth = 0; current !== undefined && depth < MAX_SESSION_DEPTH; depth++) {
    if (current === viewSessionID) return true;
    current = sessions.get(current)?.parentID;
  }
  return sessions.root(runSessionID) === viewSessionID;
}

/** One status line: `agy_task · <latest progress> · <elapsed>[ · no update for <quiet>]`. */
export function describeRun(run: AgyRun, now: number): string {
  const parts = ["agy_task", run.title, formatDuration((now - run.startedAt) / 1000)];
  const quiet = now - run.updatedAt;
  if (quiet >= QUIET_AFTER_MS) parts.push(`no update for ${formatDuration(quiet / 1000)}`);
  return parts.join(" · ");
}
