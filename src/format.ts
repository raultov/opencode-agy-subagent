import type { RunResult } from "./agy.js";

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
export function formatResult(result: RunResult, maxChars: number): string {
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
    if (answer === "" && result.stderrTail !== "") {
      lines.push(`CLI output (last lines):\n${result.stderrTail.split("\n").slice(-8).join("\n")}`);
    }
  }
  if (result.conversationID !== undefined) {
    lines.push(
      `Conversation: ${result.conversationID} (pass it as conversation_id to follow up on this task)`,
    );
  }
  if (result.notices.length > 0) {
    lines.push(
      "Actions Antigravity skipped for lack of approval (allow them in " +
        "~/.gemini/antigravity-cli/settings.json, or do them yourself):",
      ...result.notices.map((notice) => `- ${notice}`),
    );
  }
  if (result.toolErrors.length > 0) {
    lines.push("Tool errors during the run:", ...result.toolErrors.map((error) => `- ${error}`));
  }
  if (result.toolCalls > 0) {
    lines.push("Antigravity may have changed files: review the working tree before relying on it.");
  }

  return truncateMiddle(lines.join("\n"), maxChars);
}
