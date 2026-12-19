import { describe, expect, test } from "bun:test";
import {
  AGENT_DESCRIPTION,
  AGENT_ID,
  AGENT_SYSTEM,
  type AgentDraft,
  type AgentEditorLike,
  defineAgent,
  parseModelRef,
} from "../src/agent.js";

/** Stand-in for opencode's agent editor: `update` creates a primary agent, as `Agent.Info.default` does. */
function editor(initial: Record<string, AgentDraft> = {}): AgentEditorLike & {
  agents: Record<string, AgentDraft>;
} {
  const agents = { ...initial };
  return {
    agents,
    get: (id) => agents[id],
    update: (id, update) => {
      agents[id] ??= { mode: "primary" };
      update(agents[id]);
    },
  };
}

describe("parseModelRef", () => {
  test("reads provider/model, with a model id that holds slashes and an optional variant", () => {
    expect(parseModelRef("opencode-go/deepseek-v4.1-flash")).toEqual({
      providerID: "opencode-go",
      id: "deepseek-v4.1-flash",
    });
    expect(parseModelRef("openrouter/anthropic/claude-sonnet-5-5#high")).toEqual({
      providerID: "openrouter",
      id: "anthropic/claude-sonnet-5-5",
      variant: "high",
    });
  });

  test("rejects anything without both parts", () => {
    for (const value of ["deepseek", "/model", "provider/", ""]) {
      expect(parseModelRef(value)).toBeUndefined();
    }
  });
});

describe("defineAgent", () => {
  test("creates the agy agent with its mode, prompt, description and model", () => {
    const e = editor();
    defineAgent(e, {
      mode: "all",
      model: { providerID: "opencode-go", id: "deepseek-v4.1-flash" },
    });
    expect(e.agents[AGENT_ID]).toEqual({
      mode: "all",
      description: AGENT_DESCRIPTION,
      system: AGENT_SYSTEM,
      model: { providerID: "opencode-go", id: "deepseek-v4.1-flash" },
    });
  });

  test("leaves the model unset so the agent uses the one selected in opencode", () => {
    const e = editor();
    defineAgent(e, { mode: "all" });
    expect(e.agents[AGENT_ID]?.model).toBeUndefined();
  });

  test("keeps what an agy agent from the user's config sets and fills in the rest", () => {
    const e = editor({
      [AGENT_ID]: {
        mode: "subagent",
        system: "My own prompt.",
        model: { providerID: "anthropic", id: "claude-haiku-5-5" },
      },
    });
    defineAgent(e, {
      mode: "all",
      model: { providerID: "opencode-go", id: "deepseek-v4.1-flash" },
    });
    expect(e.agents[AGENT_ID]).toEqual({
      mode: "subagent",
      system: "My own prompt.",
      model: { providerID: "anthropic", id: "claude-haiku-5-5" },
      description: AGENT_DESCRIPTION,
    });
  });

  test("tells the model to delegate through agy_task and review the result", () => {
    expect(AGENT_SYSTEM).toContain("agy_task");
    expect(AGENT_SYSTEM).toContain("do not carry it\nout yourself");
    expect(AGENT_SYSTEM).toContain("32,000 characters");
  });
});
