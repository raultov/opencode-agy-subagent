/**
 * Permission rules for delegated runs only. They reach the CLI with `agy --settings`, which
 * replaces the user's whole `permissions` object for that run, so they are added to the rules in
 * the user's Antigravity settings first. That file is only read, never written.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const RULE_LISTS = ["allow", "ask", "deny"] as const;
export type RuleList = (typeof RULE_LISTS)[number];
export type PermissionRules = Partial<Record<RuleList, readonly string[]>>;

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Validates the `permissions` plugin option; undefined when it holds no rule. */
export function parsePermissionRules(value: unknown): PermissionRules | undefined {
  if (value === undefined) return undefined;
  const invalid = new Error(
    'opencode-agy-subagent: option "permissions" must be an object whose "allow", "ask" and ' +
      '"deny" keys hold lists of rules such as "command(git)"',
  );
  if (!isObject(value)) throw invalid;
  const rules: Partial<Record<RuleList, string[]>> = {};
  for (const [key, list] of Object.entries(value)) {
    if (!(RULE_LISTS as readonly string[]).includes(key) || !Array.isArray(list)) throw invalid;
    const trimmed = list.map((rule) => (typeof rule === "string" ? rule.trim() : ""));
    if (trimmed.includes("")) throw invalid;
    if (trimmed.length > 0) rules[key as RuleList] = trimmed;
  }
  return Object.keys(rules).length === 0 ? undefined : rules;
}

/** Home directory as the CLI, a Go program, finds it: `$HOME`, or `%USERPROFILE%` on Windows. */
export function homeDirectory(): string {
  const fromEnv = process.platform === "win32" ? process.env.USERPROFILE : process.env.HOME;
  return fromEnv !== undefined && fromEnv !== "" ? fromEnv : homedir();
}

/** The CLI's data directory: settings, logs and conversation transcripts. */
export function antigravityCliDir(): string {
  return join(homeDirectory(), ".gemini", "antigravity-cli");
}

export function userSettingsPath(): string {
  return join(antigravityCliDir(), "settings.json");
}

function readUserPermissions(path: string): JsonObject {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  const settings: unknown = JSON.parse(text);
  if (!isObject(settings)) throw new Error("it does not hold a JSON object");
  const permissions = settings.permissions;
  if (permissions === undefined) return {};
  if (!isObject(permissions)) throw new Error('its "permissions" is not an object');
  return permissions;
}

export interface RunSettings {
  /** Value for `agy --settings`; absent when the plugin adds nothing. */
  readonly settings?: JsonObject;
  /** Why the plugin's rules were left out of this run. */
  readonly warning?: string;
}

/** Settings for one run: the user's permission rules with the plugin's rules added. */
export function runSettings(
  rules: PermissionRules | undefined,
  path: string = userSettingsPath(),
): RunSettings {
  if (rules === undefined) return {};
  let user: JsonObject;
  try {
    user = readUserPermissions(path);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    // Passing the plugin's rules alone would drop the user's, deny rules included.
    return {
      warning: `the plugin's \`permissions\` rules were not applied: could not read ${path} (${reason})`,
    };
  }
  const permissions: JsonObject = { ...user };
  for (const list of RULE_LISTS) {
    const own = user[list];
    const kept = Array.isArray(own) ? own.filter((rule) => typeof rule === "string") : [];
    const added = rules[list] ?? [];
    if (added.length > 0) permissions[list] = [...new Set([...kept, ...added])];
  }
  return { settings: { permissions } };
}
