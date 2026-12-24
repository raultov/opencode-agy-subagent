import type { AgyStep } from "./progress.js";
import type { TaskResult } from "./task.js";

/** Steps listed in the result the model reads; the TUI's activity panel shows every step. */
const LISTED_STEPS = 40;
const STEP_TARGET_CHARS = 120;

const STEP_NOTES: Record<AgyStep["state"], string> = {
  running: " (did not finish)",
  done: "",
  failed: " (failed)",
  denied: " (denied)",
};

/** One step as a line: `12. run_command bun test (failed)`. */
export function describeStep(step: AgyStep): string {
  const target =
    step.target === undefined
      ? ""
      : ` ${step.target.length > STEP_TARGET_CHARS ? `${step.target.slice(0, STEP_TARGET_CHARS)}…` : step.target}`;
  return `${step.n}. ${step.tool}${target}${STEP_NOTES[step.state]}`;
}

export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return minutes > 0 ? `${minutes}m ${rest}s` : `${rest}s`;
}

/** Keeps the start and the end of an over-long text, where answers put their summary. */
export function truncateMiddle(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const marker = `\n\n[… ${text.length - maxChars} characters omitted …]\n\n`;
  const keep = Math.max(0, maxChars - marker.length);
  const head = Math.ceil(keep * 0.6);
  return text.slice(0, head) + marker + text.slice(text.length - (keep - head));
}

/** The tool result the calling model reads: Antigravity's answer, then a short report of the run. */
export function formatResult(
  result: TaskResult,
  maxChars: number,
  warnings: readonly string[] = [],
): string {
  const succeeded = result.status === "SUCCESS";
  const answer = result.response.trim();
  const lines: string[] = [];

  if (answer !== "") {
    lines.push(succeeded ? answer : `Partial answer:\n${answer}`, "");
  }
  lines.push("---");

  const facts = [`status ${result.status}`];
  if (result.durationSeconds !== undefined) facts.push(formatDuration(result.durationSeconds));
  facts.push(`${result.toolCalls} tool call${result.toolCalls === 1 ? "" : "s"}`);
  if (result.model !== undefined) facts.push(`model ${result.model}`);
  if (result.usage !== undefined) facts.push(`${result.usage.totalTokens} tokens`);
  lines.push(`Antigravity run: ${facts.join(" · ")}`);

  if (!succeeded) {
    lines.push(`Error: ${result.error ?? "the run did not succeed"}`);
    // A denial is listed below; the CLI's own lines about it add nothing.
    if (answer === "" && result.stderrTail !== "" && result.deniedActions.length === 0) {
      lines.push(`CLI output (last lines):\n${result.stderrTail.split("\n").slice(-8).join("\n")}`);
    }
  }
  if (result.conversationID !== undefined) {
    lines.push(
      `Conversation: ${result.conversationID} (pass it as conversation_id to follow up on this task)`,
    );
  }
  if (result.status === "TIMEOUT" && result.conversationID !== undefined) {
    lines.push(
      "Antigravity was still working when the plugin's time limit (`timeoutMinutes`) ended the run " +
        "and the commands in progress. If its steps show it was getting somewhere, call agy_task " +
        "again with that conversation_id: it keeps its context and can finish.",
    );
  }
  if (result.stalls.length > 0) {
    lines.push(
      "Stopped for making no progress (no output and no activity), together with the commands " +
        "they were running:",
      ...result.stalls.map((step) => `- ${step}`),
    );
  }
  if (result.resumes > 0) {
    const why =
      result.stalls.length > 0 && result.deniedActions.length > 0
        ? "after a denied action or a stalled step"
        : result.stalls.length > 0
          ? "after a stalled step"
          : "after a denied action";
    lines.push(
      `The plugin resumed the conversation ${result.resumes} time${result.resumes === 1 ? "" : "s"} ` +
        `${why}, so Antigravity could carry on without it and report.`,
    );
  }
  if (result.deniedActions.length > 0) {
    lines.push(
      "Denied in headless mode, so not done (do them yourself, or the user can allow them for " +
        "agy_task runs with the plugin's `permissions` option):",
      ...result.deniedActions.map((action) => `- ${action}`),
    );
  }
  if (result.notices.length > 0) {
    lines.push(
      "Permission notices from the CLI:",
      ...result.notices.map((notice) => `- ${notice}`),
    );
  }
  for (const warning of warnings) lines.push(`Warning: ${warning}`);
  if (result.toolErrors.length > 0) {
    lines.push("Tool errors during the run:", ...result.toolErrors.map((error) => `- ${error}`));
  }
  if (result.steps.length > 0) {
    const listed = result.steps.slice(-LISTED_STEPS);
    lines.push(
      listed.length < result.steps.length
        ? `Antigravity's steps (the last ${listed.length} of ${result.steps.length}):`
        : "Antigravity's steps:",
      ...listed.map(describeStep),
    );
  }
  if (result.toolCalls > 0) {
    lines.push("Antigravity may have changed files: review the working tree before relying on it.");
  }

  return truncateMiddle(lines.join("\n"), maxChars);
}
