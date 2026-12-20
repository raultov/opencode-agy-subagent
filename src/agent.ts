/**
 * The `agy` agent the plugin registers: an opencode agent whose model writes a brief, hands the
 * task to Antigravity with `agy_task`, and reviews the result. Selecting it (Tab, or `@agy` as a
 * subagent) replaces both asking for `agy_task` by name and defining the agent in `opencode.json`.
 *
 * Antigravity stays a tool of this agent, never its model: Google's terms allow calling the CLI as
 * a tool or subagent from another harness and forbid using it as a model backend for one.
 */
export const AGENT_ID = "agy";

export const AGENT_MODES = ["primary", "subagent", "all"] as const;
export type AgentMode = (typeof AGENT_MODES)[number];

export const AGENT_DESCRIPTION =
  "Antigravity: hands each task to Antigravity (Google's coding agent) with the agy_task tool, " +
  "then reviews what it did.";

export const AGENT_SYSTEM = [
  "You orchestrate Antigravity, Google's coding agent. Delegate each task the user asks for to",
  "Antigravity with the agy_task tool, as one complete, self-contained brief, and do not carry it",
  "out yourself.",
  "",
  "For each task:",
  "1. Gather only the context the brief needs: read the relevant files, search the code, check the",
  "   state of the repository.",
  "2. Call agy_task once. Antigravity cannot see this conversation, so the brief states the goal,",
  "   the relevant paths, the constraints, the checks to run and the exact report expected, in",
  "   under 32,000 characters.",
  "3. When it returns, compare its report with the files it changed and the checks it ran, then",
  "   tell the user what was done, what was verified and what is left.",
  "",
  "Pass a run's conversation_id only to follow up on the same task. When the report lists actions",
  "that headless mode denied, tell the user which ones need their approval, or do them yourself",
  "only if they are small, safe and within the task. When a run comes back STALLED, or lists steps",
  "stopped for making no progress, tell the user which command hung and what is left; do not send",
  "the same brief again unchanged.",
].join("\n");

/** A model as opencode identifies it: `provider/model`, optionally `#variant`. */
export interface ModelRef {
  readonly providerID: string;
  readonly id: string;
  readonly variant?: string;
}

export interface AgentSettings {
  readonly mode: AgentMode;
  /** The model that writes briefs and reviews results; unset uses the model selected in opencode. */
  readonly model?: ModelRef;
}

/** Parses `provider/model#variant`; the model id may itself contain `/`. */
export function parseModelRef(value: string): ModelRef | undefined {
  const [path = "", variant] = value.trim().split("#", 2);
  const slash = path.indexOf("/");
  if (slash <= 0 || slash === path.length - 1) return undefined;
  const ref = { providerID: path.slice(0, slash), id: path.slice(slash + 1) };
  return variant === undefined || variant === "" ? ref : { ...ref, variant };
}

/** The parts of opencode's agent record this plugin sets. */
export interface AgentDraft {
  mode: AgentMode;
  description?: string | undefined;
  system?: string | undefined;
  model?: ModelRef | undefined;
}

/**
 * The part of opencode's agent editor this plugin uses. opencode brands its ids at the type level
 * only, so its editor is passed here with a cast.
 */
export interface AgentEditorLike {
  get(id: string): AgentDraft | undefined;
  update(id: string, update: (agent: AgentDraft) => void): void;
}

/**
 * Registers the agent. An `agy` agent the user defines in `opencode.json` keeps every field it
 * sets; the plugin fills in only what it leaves out, so a config entry can override the prompt,
 * the model or the mode, or set just one of them.
 */
export function defineAgent(editor: AgentEditorLike, settings: AgentSettings): void {
  const configured = editor.get(AGENT_ID) !== undefined;
  editor.update(AGENT_ID, (agent) => {
    if (!configured) agent.mode = settings.mode;
    agent.description ??= AGENT_DESCRIPTION;
    agent.system ??= AGENT_SYSTEM;
    if (agent.model === undefined && settings.model !== undefined) agent.model = settings.model;
  });
}
