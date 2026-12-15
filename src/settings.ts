/** Reasoning effort levels the Antigravity CLI accepts (`agy --effort`). */
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];

export function isEffort(value: unknown): value is Effort {
  return typeof value === "string" && (EFFORTS as readonly string[]).includes(value);
}

/** Plugin settings, resolved from the `options` of the plugin entry in `opencode.json`. */
export interface AgySettings {
  /** Antigravity CLI executable, looked up on `PATH` unless absolute. */
  readonly executable: string;
  /** Default model slug (`agy models`); unset uses the CLI's own default. */
  readonly model?: string;
  /** Default reasoning effort; unset uses the CLI's own default. */
  readonly effort?: Effort;
  /** Wall-clock limit per run, passed to `agy --print-timeout`. */
  readonly timeoutMinutes: number;
  /** Runs allowed at the same time; further calls wait for a free slot. */
  readonly maxConcurrent: number;
  /** Longest answer returned to the calling model; longer ones keep their start and end. */
  readonly maxOutputChars: number;
}

export const DEFAULT_SETTINGS: AgySettings = {
  executable: "agy",
  timeoutMinutes: 30,
  maxConcurrent: 2,
  maxOutputChars: 60_000,
};

function optionalString(options: Record<string, unknown>, key: string): string | undefined {
  const value = options[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`opencode-agy-subagent: option "${key}" must be a non-empty string`);
  }
  return value.trim();
}

function positiveInteger(options: Record<string, unknown>, key: string, fallback: number): number {
  const value = options[key];
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new Error(`opencode-agy-subagent: option "${key}" must be a positive integer`);
  }
  return value;
}

/** Validates the plugin options; an invalid value fails plugin setup with a message naming it. */
export function settingsFrom(options: Record<string, unknown>): AgySettings {
  const effort = options.effort;
  if (effort !== undefined && !isEffort(effort)) {
    throw new Error(`opencode-agy-subagent: option "effort" must be one of ${EFFORTS.join(", ")}`);
  }
  const model = optionalString(options, "model");
  return {
    executable: optionalString(options, "executable") ?? DEFAULT_SETTINGS.executable,
    ...(model === undefined ? {} : { model }),
    ...(effort === undefined ? {} : { effort }),
    timeoutMinutes: positiveInteger(options, "timeoutMinutes", DEFAULT_SETTINGS.timeoutMinutes),
    maxConcurrent: positiveInteger(options, "maxConcurrent", DEFAULT_SETTINGS.maxConcurrent),
    maxOutputChars: positiveInteger(options, "maxOutputChars", DEFAULT_SETTINGS.maxOutputChars),
  };
}
