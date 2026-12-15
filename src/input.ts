import { EFFORTS, type Effort, isEffort } from "./settings.js";

/**
 * Longest task accepted. The task travels as one command-line argument, and Linux caps a single
 * argument at 128 KiB; tasks are briefs, not documents, so a lower bound keeps a margin.
 */
export const MAX_TASK_CHARS = 32_000;

/** One delegated task, as the calling model sends it. */
export interface TaskInput {
  readonly task: string;
  readonly model?: string;
  readonly effort?: Effort;
  readonly conversationID?: string;
}

/** JSON Schema of the tool input; `parseTaskInput` enforces the same rules. */
export const TASK_INPUT_SCHEMA = {
  type: "object",
  properties: {
    task: {
      type: "string",
      minLength: 1,
      maxLength: MAX_TASK_CHARS,
      description:
        "The complete task for Antigravity. It cannot see this conversation: state the goal, the " +
        "relevant files or paths, constraints, and what to report back.",
    },
    model: {
      type: "string",
      description:
        "Antigravity model slug (as listed by `agy models`). Omit to use the configured default.",
    },
    effort: {
      type: "string",
      enum: [...EFFORTS],
      description: "Reasoning effort for this run. Omit to use the configured default.",
    },
    conversation_id: {
      type: "string",
      description:
        "Continue an earlier Antigravity run on the same task, using the conversation id that run " +
        "reported. Omit to start a new conversation.",
    },
  },
  required: ["task"],
  additionalProperties: false,
};

function optionalText(raw: Record<string, unknown>, key: string): string | undefined {
  const value = raw[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new Error(`"${key}" must be a string`);
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

/** Parses the tool input; throws an error whose message tells the model what to fix. */
export function parseTaskInput(raw: unknown): TaskInput {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("input must be an object with a `task` string");
  }
  const record = raw as Record<string, unknown>;
  const task = optionalText(record, "task");
  if (task === undefined) throw new Error("`task` must be a non-empty string");
  if (task.length > MAX_TASK_CHARS) {
    throw new Error(
      `\`task\` is ${task.length} characters; keep it under ${MAX_TASK_CHARS} and point to files instead of pasting them`,
    );
  }
  const effort = record.effort;
  if (effort !== undefined && effort !== null && !isEffort(effort)) {
    throw new Error(`\`effort\` must be one of ${EFFORTS.join(", ")}`);
  }
  const model = optionalText(record, "model");
  const conversationID = optionalText(record, "conversation_id");
  return {
    task,
    ...(model === undefined ? {} : { model }),
    ...(isEffort(effort) ? { effort } : {}),
    ...(conversationID === undefined ? {} : { conversationID }),
  };
}
