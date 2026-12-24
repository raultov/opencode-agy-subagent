/**
 * Runs one delegated task. A run can end without an answer in two ways the task recovers from by
 * resuming the conversation, since no message reaches Antigravity while a run goes on:
 * - since agy 1.6 an action that headless mode denies ends the run at once; Antigravity is told the
 *   action stays denied;
 * - a run that shows no sign of progress (typically Antigravity waiting on a command that hangs) is
 *   stopped as stalled; Antigravity is told which step hung and that it was stopped.
 * Either way it can carry on without that step or report what is left.
 */

import { type ProgressListener, type RunRequest, type RunResult, runAgy } from "./agy.js";
import { formatDuration } from "./format.js";
import type { AgyStep } from "./progress.js";

export interface TaskRequest extends RunRequest {
  /** Resumes allowed after a denied action ended a run; 0 returns the denied run as it is. */
  readonly resumesAfterDenial: number;
  /** Resumes allowed after a run was stopped as stalled; 0 or unset returns it as it is. */
  readonly resumesAfterStall?: number;
}

export interface TaskResult extends RunResult {
  /** Times the conversation was resumed, after a denied action or a stall. */
  readonly resumes: number;
  /** Each time a run was stopped as stalled: the step that hung, or `unknown step`. */
  readonly stalls: readonly string[];
}

/** With less time left than this, a stopped run is returned instead of resumed. */
const MIN_RESUME_MINUTES = 1;

/** The message that resumes a conversation stopped because it made no progress. */
export function stallPrompt(step: string | undefined, stallMs: number): string {
  return [
    `Your previous step made no progress for ${formatDuration(stallMs / 1_000)}: no output from ` +
      "it and no other activity, so the harness that launched you stopped the run and killed the " +
      "commands it was running.",
    step === undefined ? "" : `The step that was running: ${step}`,
    "",
    "Do not start it again the same way. If you can find out quickly and safely why it hung (for " +
      "example a command waiting for input or for a password, a network call that never answers, " +
      "a remote process that never exits), do so without running it again.",
    "Carry on with the rest of the task without it if you can. Then answer with your report: " +
      "what you did, what is left, and what hung, with its exact command.",
  ]
    .filter((line, index) => index !== 1 || line !== "")
    .join("\n");
}

/** The message that resumes a conversation a denied action stopped. */
export function resumePrompt(denied: readonly string[]): string {
  return [
    "Headless mode denied this, which stopped your previous step:",
    ...denied.map((action) => `- ${action}`),
    "",
    "Nobody can approve actions in this run, so the same action, or another way of doing it, " +
      "will be denied again. Do not retry it.",
    "Carry on with the rest of the task without it if you can. Then answer with your report: " +
      "what you did, what is left, and each denied action with its exact command or path, so " +
      "the user can run it or allow it.",
  ].join("\n");
}

/** Numbers a resumed run's steps after those of the runs before it. */
function continueSteps(earlier: readonly AgyStep[], steps: readonly AgyStep[]): AgyStep[] {
  return [...earlier, ...steps.map((step) => ({ ...step, n: step.n + earlier.length }))];
}

function merge(
  runs: readonly [RunResult, ...RunResult[]],
  steps: readonly AgyStep[],
  /** Measured here: the CLI's figure covers more than this run when it continues a conversation. */
  durationSeconds: number,
): TaskResult {
  const first = runs[0];
  const last = runs[runs.length - 1] ?? first;
  const stalls = runs
    .filter((run) => run.status === "STALLED")
    .map((run) => run.stalledStep ?? "unknown step");
  if (runs.length === 1) return { ...last, durationSeconds, resumes: 0, stalls };
  const unique = (items: readonly string[]): string[] => [...new Set(items)];
  const latest = [...runs].reverse();
  const conversationID = last.conversationID ?? first.conversationID;
  const model = latest.find((run) => run.model !== undefined)?.model;
  // The CLI counts usage over the whole conversation, so the latest figure covers every run.
  const usage = latest.find((run) => run.usage !== undefined)?.usage;
  return {
    ...last,
    ...(conversationID === undefined ? {} : { conversationID }),
    ...(model === undefined ? {} : { model }),
    ...(usage === undefined ? {} : { usage }),
    durationSeconds,
    toolCalls: runs.reduce((sum, run) => sum + run.toolCalls, 0),
    toolErrors: runs.flatMap((run) => run.toolErrors),
    notices: unique(runs.flatMap((run) => run.notices)),
    deniedActions: unique(runs.flatMap((run) => run.deniedActions)),
    steps,
    resumes: runs.length - 1,
    stalls,
  };
}

export async function runTask(request: TaskRequest): Promise<TaskResult> {
  const startedAt = Date.now();
  // Steps of the runs before the current one, so the history goes on across resumes.
  let earlier: readonly AgyStep[] = [];
  const listener = request.onProgress;
  const onProgress: ProgressListener | undefined =
    listener === undefined
      ? undefined
      : (title, steps) =>
          listener(title, steps === undefined ? undefined : continueSteps(earlier, steps));
  let last = await runAgy({ ...request, ...(onProgress === undefined ? {} : { onProgress }) });
  const runs: [RunResult, ...RunResult[]] = [last];
  earlier = continueSteps(earlier, last.steps);
  const budget = { DENIED: request.resumesAfterDenial, STALLED: request.resumesAfterStall ?? 0 };
  const used = { DENIED: 0, STALLED: 0 };
  while (
    (last.status === "DENIED" || last.status === "STALLED") &&
    last.conversationID !== undefined &&
    used[last.status] < budget[last.status] &&
    !request.signal.aborted
  ) {
    const limited = request.timeoutMinutes > 0;
    const minutesLeft = request.timeoutMinutes - (Date.now() - startedAt) / 60_000;
    if (limited && minutesLeft < MIN_RESUME_MINUTES) break;
    const reason = last.status;
    used[reason] += 1;
    listener?.(
      reason === "DENIED"
        ? `Antigravity: action denied, resuming (${used.DENIED}/${budget.DENIED})`
        : `Antigravity: no progress, stopped ${last.stalledStep ?? "the run"}; resuming (${used.STALLED}/${budget.STALLED})`,
      earlier,
    );
    last = await runAgy({
      ...request,
      ...(onProgress === undefined ? {} : { onProgress }),
      task:
        reason === "DENIED"
          ? resumePrompt(last.deniedActions)
          : stallPrompt(last.stalledStep, request.stallMs ?? 0),
      conversationID: last.conversationID,
      timeoutMinutes: limited ? minutesLeft : 0,
    });
    runs.push(last);
    earlier = continueSteps(earlier, last.steps);
  }
  return merge(runs, earlier, (Date.now() - startedAt) / 1_000);
}
