import { AGENT_MODES, type AgentMode, type AgentSettings, parseModelRef } from "./agent.js";
import { type PermissionRules, parsePermissionRules } from "./permissions.js";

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
  /**
   * Wall-clock limit per run, passed to `agy --print-timeout`; 0 sets none. `stallMinutes` catches
   * a run that hangs, so this only ends one that keeps busy without ever finishing.
   */
  readonly timeoutMinutes: number;
  /** Runs allowed at the same time; further calls wait for a free slot. */
  readonly maxConcurrent: number;
  /** Longest answer returned to the calling model; longer ones keep their start and end. */
  readonly maxOutputChars: number;
  /** Permission rules for delegated runs only, added to the user's Antigravity rules. */
  readonly permissions?: PermissionRules;
  /** Times a run that a denied action ended is resumed, so Antigravity carries on or reports. */
  readonly resumesAfterDenial: number;
  /**
   * Minutes without any sign of progress (no event from the CLI, no output from its commands, no
   * new transcript step) after which a run counts as stalled and is stopped; 0 never stops it.
   */
  readonly stallMinutes: number;
  /** Times a stalled run is resumed, telling Antigravity what hung, so it carries on or reports. */
  readonly resumesAfterStall: number;
  /** The `agy` agent the plugin registers; `false` registers none. */
  readonly agent: AgentSettings | false;
}

export const DEFAULT_SETTINGS: AgySettings = {
  executable: "agy",
  timeoutMinutes: 120,
  maxConcurrent: 2,
  maxOutputChars: 60_000,
  resumesAfterDenial: 2,
  stallMinutes: 10,
  resumesAfterStall: 1,
  agent: { mode: "all" },
};

function agentSettings(value: unknown): AgentSettings | false {
  if (value === undefined || value === true) return DEFAULT_SETTINGS.agent;
  if (value === false) return false;
  const invalid = (detail: string): Error =>
    new Error(`opencode-agy-subagent: option "agent" ${detail}`);
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw invalid('must be false, or an object with optional "model" and "mode"');
  }
  const { model, mode, ...rest } = value as Record<string, unknown>;
  const unknown = Object.keys(rest);
  if (unknown.length > 0) throw invalid(`has unknown keys: ${unknown.join(", ")}`);
  if (mode !== undefined && !(AGENT_MODES as readonly unknown[]).includes(mode)) {
    throw invalid(`"mode" must be one of ${AGENT_MODES.join(", ")}`);
  }
  let ref: AgentSettings["model"];
  if (model !== undefined) {
    ref = typeof model === "string" ? parseModelRef(model) : undefined;
    if (ref === undefined) throw invalid('"model" must look like "provider/model"');
  }
  return {
    mode: (mode as AgentMode | undefined) ?? "all",
    ...(ref === undefined ? {} : { model: ref }),
  };
}

function optionalString(options: Record<string, unknown>, key: string): string | undefined {
  const value = options[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`opencode-agy-subagent: option "${key}" must be a non-empty string`);
  }
  return value.trim();
}

function integer(
  options: Record<string, unknown>,
  key: string,
  fallback: number,
  min: 0 | 1 = 1,
): number {
  const value = options[key];
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min) {
    const kind = min === 1 ? "a positive integer" : "a non-negative integer";
    throw new Error(`opencode-agy-subagent: option "${key}" must be ${kind}`);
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
  const permissions = parsePermissionRules(options.permissions);
  return {
    executable: optionalString(options, "executable") ?? DEFAULT_SETTINGS.executable,
    ...(model === undefined ? {} : { model }),
    ...(effort === undefined ? {} : { effort }),
    timeoutMinutes: integer(options, "timeoutMinutes", DEFAULT_SETTINGS.timeoutMinutes, 0),
    maxConcurrent: integer(options, "maxConcurrent", DEFAULT_SETTINGS.maxConcurrent),
    maxOutputChars: integer(options, "maxOutputChars", DEFAULT_SETTINGS.maxOutputChars),
    ...(permissions === undefined ? {} : { permissions }),
    resumesAfterDenial: integer(
      options,
      "resumesAfterDenial",
      DEFAULT_SETTINGS.resumesAfterDenial,
      0,
    ),
    stallMinutes: integer(options, "stallMinutes", DEFAULT_SETTINGS.stallMinutes, 0),
    resumesAfterStall: integer(options, "resumesAfterStall", DEFAULT_SETTINGS.resumesAfterStall, 0),
    agent: agentSettings(options.agent),
  };
}
