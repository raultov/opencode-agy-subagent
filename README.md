# opencode-agy-subagent

opencode V2 plugin that adds an `agy_task` tool: it delegates one complete task to
[Antigravity](https://antigravity.google/) by running the official Antigravity CLI (`agy`) in
[headless mode](https://antigravity.google/docs/cli/headless) in the session's directory, and
returns its answer.

Antigravity works as a subagent with its own harness, tools, sign-in and permission settings. It
can read and edit files and run commands in that directory, then reports back. opencode's model
decides when a task is worth handing off, writes a self-contained brief, and reviews the result.

While a run is in progress, the opencode TUI shows a status line above the prompt, in the session
that called the tool and in the sessions above it:

```text
agy_task · Antigravity: run_command (12 tool calls) · 4m 10s · no update for 1m 30s
```

It holds the latest progress (start, tool calls, subagents), the time since the call started and,
once a step has been quiet for 15 seconds, how long. opencode's generic renderer for plugin tools
does not display progress metadata, so the package's `./tui` part (`src/tui.tsx`, compiled by
opencode at load) draws it.

## Why a subagent and not a model provider

Google's [Antigravity terms](https://antigravity.google/terms) (section 6) and
[FAQ](https://antigravity.google/docs/faq) permit running the unmodified harness through its
supported interfaces, including "calling it as a tool or subagent from another harness" and the CLI
in headless mode. They prohibit using Antigravity credentials in third-party software and
"repurposing the Antigravity harness to act as a raw model proxy for an external agent loop or
inference backend". Accounts that did either have been suspended.

This plugin stays on the permitted side:

- It spawns the official `agy` binary unmodified; it never reads, copies or forwards Antigravity
  credentials or calls Google endpoints itself.
- Each call hands over a whole task and Antigravity runs its own agent loop. opencode's
  conversation, system prompt and tools are not sent; only the brief the model writes.
- It runs for one user on their machine, with at most `maxConcurrent` runs at a time.

This is a reading of the published terms, not legal advice, and Google does not disclose how its
automated enforcement classifies traffic.

## Requirements

- opencode V2 (developed against 2.4.6).
- The Antigravity CLI installed and signed in: run `agy` once interactively. Without a sign-in
  the tool fails at once and says so.
- Every MCP server in `~/.gemini/config/mcp_config.json` must complete the CLI's handshake. agy
  1.5.31 sends `server/discover` before `initialize`, and a stdio server that ignores requests sent
  before `initialize` (instead of answering with an error) makes every headless run wait until its
  timeout; agy also tries to connect servers marked `"disabled": true`. If `agy -p "Reply OK"`
  hangs, check `~/.gemini/antigravity-cli/log/` for "still connecting".

## Install

Add the plugin to `plugins` in `~/.config/opencode/opencode.json`. opencode installs it from npm
(a local checkout path also works, after `bun install && bun run build`):

```jsonc
{
  "plugins": [
    {
      "package": "@raultov/opencode-agy-subagent@0.2.0",
      "options": { "timeoutMinutes": 30 }
    }
  ],
  // Ask before every delegation; "always allow" saves the approval for that directory.
  "permissions": [{ "action": "agy", "resource": "*", "effect": "ask" }]
}
```

Before each run the tool asks for the `agy` permission with the session directory as resource.

## Options

| Option | Default | Meaning |
| --- | --- | --- |
| `executable` | `agy` | CLI executable, looked up on `PATH` unless absolute |
| `model` | CLI default | Default model slug (`agy models`) |
| `effort` | CLI default | Default effort: `low`, `medium`, `high`, `xhigh` or `max` |
| `timeoutMinutes` | `30` | Limit per run, passed to `agy --print-timeout` |
| `maxConcurrent` | `2` | Runs at the same time; further calls wait |
| `maxOutputChars` | `60000` | Longest result returned; longer answers keep their start and end |

## Tool input

| Field | Required | Meaning |
| --- | --- | --- |
| `task` | yes | The complete brief: goal, relevant paths, constraints, expected report (up to 32,000 characters) |
| `model` | no | Model slug for this run |
| `effort` | no | Effort for this run |
| `conversation_id` | no | Continue an earlier run on the same task |

The result is Antigravity's answer followed by a short report: status, duration, tool calls,
model, tokens, the conversation id to follow up with, actions it skipped for lack of approval
(see `permissions.allow` in `~/.gemini/antigravity-cli/settings.json`) and tool errors.

What Antigravity may do without asking depends on the CLI's
[headless permissions](https://antigravity.google/docs/cli/headless#permissions-in-headless-mode):
since agy 1.5.7 headless runs use `auto` mode where available, which lets workspace edits and
safe commands run and soft-denies risky ones. The plugin never passes
`--dangerously-skip-permissions`.

On Ubuntu and other systems that restrict unprivileged user namespaces
(`kernel.apparmor_restrict_unprivileged_userns = 1`), the CLI's terminal sandbox is unavailable
(its log says "Terminal sandbox unavailable"), `auto` mode is off, and every shell command that is
not in `permissions.allow` is denied. Antigravity then often answers with nothing: a denied step can
end as `ERROR` or as `DONE` with empty output, with the denial only on stderr. The run report lists
these denials. Either allow the commands Antigravity needs, or give the CLI the sandbox it needs
(for example an AppArmor profile that grants `userns` to the `agy` binary).

Stopping the opencode call stops the run (SIGTERM, then SIGKILL, to the CLI's process group on
Linux and macOS).

## Development

```sh
bun install
bun run check      # Biome
bun run typecheck
bun test           # hermetic: a fake agy emits the documented stream-json events
bun run build
```

## Release

CI runs Biome, the typecheck, the tests and the build on every push to `main`. Pushing a tag
`vX.Y.Z` that matches `version` in `package.json` runs the same gate, publishes the package to npm
with provenance (`NPM_TOKEN` repository secret) and creates the GitHub Release from the
`CHANGELOG.md` section of that version.

## License

MIT
