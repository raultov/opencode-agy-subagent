/**
 * opencode V2 plugin: the `agy_task` tool delegates one complete task to the official Antigravity
 * CLI (`agy`) in headless mode, in the session's directory, and returns its answer.
 *
 * Antigravity runs as a subagent with its own harness, tools, sign-in and permission settings.
 * The tool never acts as a model backend for opencode's own loop: each call hands over a whole
 * task, which is the use Google's Antigravity terms permit.
 */
import { join } from "node:path";
import { define, type Plugin } from "@opencode/plugin/promise/plugin";
import { type AgentEditorLike, defineAgent } from "./agent.js";
import { latestActivity } from "./follow.js";
import { formatResult } from "./format.js";
import { parseTaskInput, TASK_INPUT_SCHEMA } from "./input.js";
import { antigravityCliDir, runSettings } from "./permissions.js";
import { progressMetadata, resultMetadata } from "./progress.js";
import { Semaphore } from "./semaphore.js";
import { type AgySettings, settingsFrom } from "./settings.js";
import { runTask } from "./task.js";

export {
  AGENT_DESCRIPTION,
  AGENT_ID,
  AGENT_SYSTEM,
  type AgentSettings,
  defineAgent,
  parseModelRef,
} from "./agent.js";
export { buildArgs, parseLine, type RunRequest, type RunResult, runAgy } from "./agy.js";
export { formatDuration, formatResult, truncateMiddle } from "./format.js";
export { MAX_TASK_CHARS, parseTaskInput, TASK_INPUT_SCHEMA, type TaskInput } from "./input.js";
export { type PermissionRules, runSettings } from "./permissions.js";
export { Semaphore } from "./semaphore.js";
export {
  type AgySettings,
  DEFAULT_SETTINGS,
  EFFORTS,
  type Effort,
  settingsFrom,
} from "./settings.js";
export { resumePrompt, runTask, stallPrompt, type TaskRequest, type TaskResult } from "./task.js";

export const TOOL_NAME = "agy_task";

/** Permission action asked before each run; its resource is the directory Antigravity works in. */
export const PERMISSION_ACTION = "agy";

/** What a run may do. With every command allowed, the brief is what holds Antigravity back. */
function permissionNote({ permissions }: AgySettings): string {
  return permissions?.allow?.includes("command(*)")
    ? "Nobody can approve actions during a run: unless a deny rule blocks them, commands run " +
        "without asking, those that push, publish or delete included. Say in `task` which of " +
        "these the user authorised and that the others are off limits."
    : "Nobody can approve actions during a run: what those settings do not allow (often commands " +
        "that need network access) is denied and listed in the report, so you can do it yourself.";
}

/** How long a run may take and what ends it sooner, so that a brief is not built around a guess. */
function limitsNote({ timeoutMinutes, stallMinutes, resumesAfterStall }: AgySettings): string {
  const limit =
    timeoutMinutes === 0
      ? "A run has no time limit, so it can wait for a test suite or a CI pipeline itself."
      : `A run may take up to ${timeoutMinutes} minutes, waits for a test suite or a CI pipeline ` +
        "included; split a task to save time only if it needs longer.";
  if (stallMinutes === 0) return limit;
  const resumed =
    resumesAfterStall === 0
      ? ""
      : ` and resumed (${resumesAfterStall === 1 ? "once" : `up to ${resumesAfterStall} times`}) to carry on without that step`;
  return (
    `${limit} It is stopped sooner only if it looks hung: after ${stallMinutes} minutes without ` +
    `output from its commands or any other activity it is stopped${resumed}, and the report names ` +
    "the step. A command that keeps printing, such as `gh run watch --interval 30`, never looks " +
    "hung; one that sends its output to a file does if it takes that long."
  );
}

/** What the calling model reads about the tool, with the limits the plugin's options set. */
export function toolDescription(settings: AgySettings): string {
  return [
    "Delegate one complete, self-contained task to Antigravity (Google's coding agent) by running " +
      "the official Antigravity CLI in headless mode in this session's directory. Antigravity " +
      "works on its own with its own tools: it can read and edit files and run commands, within " +
      `its own permission settings, and returns its final answer. ${permissionNote(settings)}`,
    limitsNote(settings),
    "Use it for whole tasks worth handing off: investigating a question across the repository, " +
      "implementing a well-scoped change, or reviewing code when a second agent's view helps. " +
      "Antigravity cannot see this conversation, so put the goal, the relevant paths, the " +
      "constraints and the report you expect into `task`. A run usually takes minutes and spends " +
      "the user's Antigravity quota.",
    "Send one complete task per call, or continue the same task with the `conversation_id` a run " +
      "reported. Do not use it as a model for single completions or to drive your own step-by-step " +
      "loop. Review the files it changed before relying on them.",
  ].join("\n\n");
}

export function createAgySubagent(): Plugin {
  return define({
    id: "opencode-agy-subagent",
    setup: async (ctx) => {
      const settings = settingsFrom((ctx.options ?? {}) as Record<string, unknown>);
      const slots = new Semaphore(settings.maxConcurrent);
      // Where the CLI writes command output and transcripts: a stalled run shows no change there.
      const brainDir = join(antigravityCliDir(), "brain");

      const agent = settings.agent;
      if (agent !== false) {
        await ctx.agent.transform((editor) => {
          defineAgent(editor as unknown as AgentEditorLike, agent);
        });
      }

      await ctx.tool.transform((editor) => {
        editor.add({
          name: TOOL_NAME,
          description: toolDescription(settings),
          input: TASK_INPUT_SCHEMA,
          // On the native tool list the model sees the whole description, including the limits.
          options: { codemode: false },
          execute: async (rawInput, toolCtx) => {
            const input = parseTaskInput(rawInput);
            const session = await ctx.session.get({ sessionID: toolCtx.sessionID });
            const directory = session.location.directory ?? ctx.location.directory;

            await ctx.permission.assert({
              sessionID: toolCtx.sessionID,
              agent: toolCtx.agent,
              source: { type: "tool", messageID: toolCtx.messageID, id: toolCtx.id },
              action: PERMISSION_ACTION,
              resources: [directory],
              save: [directory],
              metadata: { task: input.task },
            });

            const startedAt = Date.now();
            if (slots.free === 0) {
              await toolCtx.progress(
                progressMetadata("Waiting for a free Antigravity slot", startedAt),
              );
            }
            const release = await slots.acquire(toolCtx.signal);
            try {
              const model = input.model ?? settings.model;
              const effort = input.effort ?? settings.effort;
              // Read on every call: the user's Antigravity rules may change between calls.
              const extra = runSettings(settings.permissions);
              const result = await runTask({
                command: [settings.executable],
                cwd: directory,
                task: input.task,
                ...(model === undefined ? {} : { model }),
                ...(effort === undefined ? {} : { effort }),
                ...(input.conversationID === undefined
                  ? {}
                  : { conversationID: input.conversationID }),
                ...(extra.settings === undefined ? {} : { settings: extra.settings }),
                timeoutMinutes: settings.timeoutMinutes,
                resumesAfterDenial: settings.resumesAfterDenial,
                stallMs: settings.stallMinutes * 60_000,
                resumesAfterStall: settings.resumesAfterStall,
                activity: (conversationID) => latestActivity(brainDir, conversationID),
                signal: toolCtx.signal,
                onProgress: (title, steps) => {
                  void toolCtx
                    .progress(progressMetadata(title, startedAt, steps))
                    .catch(() => undefined);
                },
              });
              return {
                content: formatResult(
                  result,
                  settings.maxOutputChars,
                  extra.warning === undefined ? [] : [extra.warning],
                ),
                // Saved with the call: the TUI's activity panel shows its steps afterwards.
                metadata: { ...resultMetadata(result) },
              };
            } finally {
              release();
            }
          },
        });
      });
    },
  });
}

export const AgySubagentPlugin = createAgySubagent();

export default AgySubagentPlugin;
