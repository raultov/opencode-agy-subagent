/**
 * opencode V2 plugin: the `agy_task` tool delegates one complete task to the official Antigravity
 * CLI (`agy`) in headless mode, in the session's directory, and returns its answer.
 *
 * Antigravity runs as a subagent with its own harness, tools, sign-in and permission settings.
 * The tool never acts as a model backend for opencode's own loop: each call hands over a whole
 * task, which is the use Google's Antigravity terms permit.
 */
import { define, type Plugin } from "@opencode/plugin/promise/plugin";
import { runAgy } from "./agy.js";
import { formatResult } from "./format.js";
import { parseTaskInput, TASK_INPUT_SCHEMA } from "./input.js";
import { progressMetadata } from "./progress.js";
import { Semaphore } from "./semaphore.js";
import { settingsFrom } from "./settings.js";

export { buildArgs, parseLine, type RunRequest, type RunResult, runAgy } from "./agy.js";
export { formatDuration, formatResult, truncateMiddle } from "./format.js";
export { MAX_TASK_CHARS, parseTaskInput, TASK_INPUT_SCHEMA, type TaskInput } from "./input.js";
export { Semaphore } from "./semaphore.js";
export {
  type AgySettings,
  DEFAULT_SETTINGS,
  EFFORTS,
  type Effort,
  settingsFrom,
} from "./settings.js";

export const TOOL_NAME = "agy_task";

/** Permission action asked before each run; its resource is the directory Antigravity works in. */
export const PERMISSION_ACTION = "agy";

export const TOOL_DESCRIPTION = [
  "Delegate one complete, self-contained task to Antigravity (Google's coding agent) by running the",
  "official Antigravity CLI in headless mode in this session's directory. Antigravity works on its",
  "own with its own tools: it can read and edit files and run commands, within its own permission",
  "settings, and returns its final answer.",
  "",
  "Use it for whole tasks worth handing off: investigating a question across the repository,",
  "implementing a well-scoped change, or reviewing code when a second agent's view helps.",
  "Antigravity cannot see this conversation, so put the goal, the relevant paths, the constraints",
  "and the report you expect into `task`. A run usually takes minutes and spends the user's",
  "Antigravity quota.",
  "",
  "Send one complete task per call, or continue the same task with the `conversation_id` a run",
  "reported. Do not use it as a model for single completions or to drive your own step-by-step",
  "loop. Review the files it changed before relying on them.",
].join("\n");

export function createAgySubagent(): Plugin {
  return define({
    id: "opencode-agy-subagent",
    setup: async (ctx) => {
      const settings = settingsFrom((ctx.options ?? {}) as Record<string, unknown>);
      const slots = new Semaphore(settings.maxConcurrent);

      await ctx.tool.transform((editor) => {
        editor.add({
          name: TOOL_NAME,
          description: TOOL_DESCRIPTION,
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
              const result = await runAgy({
                command: [settings.executable],
                cwd: directory,
                task: input.task,
                ...(model === undefined ? {} : { model }),
                ...(effort === undefined ? {} : { effort }),
                ...(input.conversationID === undefined
                  ? {}
                  : { conversationID: input.conversationID }),
                timeoutMinutes: settings.timeoutMinutes,
                signal: toolCtx.signal,
                onProgress: (title) => {
                  void toolCtx.progress(progressMetadata(title, startedAt)).catch(() => undefined);
                },
              });
              return {
                content: formatResult(result, settings.maxOutputChars),
                metadata: {
                  status: result.status,
                  toolCalls: result.toolCalls,
                  ...(result.conversationID === undefined
                    ? {}
                    : { conversationID: result.conversationID }),
                },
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
