/**
 * Runs one delegated task. Since agy 1.6 an action that headless mode denies ends the run at once,
 * without an answer. The task then resumes the conversation, tells Antigravity the action stays
 * denied, and lets it carry on without it or report what is left.
 */
import { type RunRequest, type RunResult, runAgy } from "./agy.js";

export interface TaskRequest extends RunRequest {
  /** Resumes allowed after a denied action ended a run; 0 returns the denied run as it is. */
  readonly resumesAfterDenial: number;
}

export interface TaskResult extends RunResult {
  /** Times the conversation was resumed after a denied action. */
  readonly resumes: number;
}

/** With less time left than this, a denied run is returned instead of resumed. */
const MIN_RESUME_MINUTES = 1;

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

function merge(runs: readonly [RunResult, ...RunResult[]], elapsedSeconds: number): TaskResult {
  const first = runs[0];
  const last = runs[runs.length - 1] ?? first;
  if (runs.length === 1) return { ...last, resumes: 0 };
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
    durationSeconds: elapsedSeconds,
    toolCalls: runs.reduce((sum, run) => sum + run.toolCalls, 0),
    toolErrors: runs.flatMap((run) => run.toolErrors),
    notices: unique(runs.flatMap((run) => run.notices)),
    deniedActions: unique(runs.flatMap((run) => run.deniedActions)),
    resumes: runs.length - 1,
  };
}

export async function runTask(request: TaskRequest): Promise<TaskResult> {
  const startedAt = Date.now();
  let last = await runAgy(request);
  const runs: [RunResult, ...RunResult[]] = [last];
  while (
    last.status === "DENIED" &&
    last.conversationID !== undefined &&
    runs.length <= request.resumesAfterDenial &&
    !request.signal.aborted
  ) {
    const minutesLeft = request.timeoutMinutes - (Date.now() - startedAt) / 60_000;
    if (minutesLeft < MIN_RESUME_MINUTES) break;
    request.onProgress?.(
      `Antigravity: action denied, resuming (${runs.length}/${request.resumesAfterDenial})`,
    );
    last = await runAgy({
      ...request,
      task: resumePrompt(last.deniedActions),
      conversationID: last.conversationID,
      timeoutMinutes: minutesLeft,
    });
    runs.push(last);
  }
  return merge(runs, (Date.now() - startedAt) / 1_000);
}
