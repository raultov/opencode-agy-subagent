# opencode-agy-subagent

opencode V2 plugin that adds an `agy_task` tool: it delegates one complete task to
[Antigravity](https://antigravity.google/) by running the official Antigravity CLI (`agy`) in
[headless mode](https://antigravity.google/docs/cli/headless) in the session's directory, and
returns its answer.

Antigravity works as a subagent with its own harness, tools, sign-in and permission settings. It
can read and edit files and run commands in that directory, then reports back. opencode's model
decides when a task is worth handing off, writes a self-contained brief, and reviews the result.
The plugin also registers an [`agy` agent](#the-agy-agent) that hands every task to Antigravity
this way, so you select it with Tab or `@agy` instead of asking for the tool by name.

While a run is in progress, the opencode TUI shows a status line above the prompt, in the session
that called the tool and in the sessions above it, with Antigravity's latest steps under it:

```text
agy_task · Antigravity: write_file ~/repo/test_calc.py (4 tool calls) · 26s
  ✓ 2 run_command ls -la ~/repo
  ✓ 3 edit_file ~/repo/calc.py
  ▸ 4 write_file ~/repo/test_calc.py
  … 1 earlier · /agy-activity shows them all
```

The first line holds the latest progress: the conversation id when the run starts, then each step
as it starts with the command, path or URL it acts on, and the tool calls finished so far. It also
shows the time since the call started and, once a step has been quiet for 15 seconds, how long.
The lines under it are the last three steps: `▸` running, `✓` done, `✗` failed, `⊘` denied.

The whole history stays in the **`/agy-activity`** panel (also in the command palette as
"Antigravity activity"; Esc closes it): every `agy_task` call of the session and of its subagent
sessions, such as those of `@agy`, with its outcome, duration, Antigravity conversation, the first
line of its brief, and every step it took. Running calls update live; finished ones come from the
session's saved messages, so the history is still there after the TUI restarts:

```text
Antigravity activity · 1 agy_task call

agy_task · SUCCESS · 48s · 10 steps · conversation 0398805a-0322-43ae-b71f-14148a86c69d
  Work in the repository at ~/repo.
  ✓ 1 read_file ~/repo/calc.py
  ✓ 2 run_command ls -la ~/repo
  ✓ 3 edit_file ~/repo/calc.py
  ✓ 4 write_file ~/repo/test_calc.py
  ✓ 5 run_command python3 -m unittest
  …
```

The tool's result also lists the steps (the last 40), so the calling model can check them against
the changed files, and clients without the TUI part show them too. A result keeps up to 300 steps
for the panel. For Antigravity's reasoning, see [Following a run](#following-a-run). opencode's
generic renderer for plugin tools does not display progress metadata, so the package's `./tui` part
(`src/tui.tsx`, compiled by opencode at load) draws all this.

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
    // Or { "package": "…", "options": { … } }, see Options.
    "@raultov/opencode-agy-subagent@0.8.0"
  ],
  // Ask before every delegation; "always allow" saves the approval for that directory.
  "permissions": [{ "action": "agy", "resource": "*", "effect": "ask" }]
}
```

Before each run the tool asks for the `agy` permission with the session directory as resource.
What Antigravity may do during the run is set apart; see [Permissions](#permissions), including how
to give it the [same access as an opencode agent](#same-access-as-an-opencode-agent).

## The agy agent

Besides the tool, the plugin registers an opencode agent named `agy`. Its model does not do the
work: it gathers the context a brief needs, hands the task to Antigravity with `agy_task`, then
checks the changed files and the checks Antigravity ran, and reports. There is nothing to ask for
by name and no agent to define in `opencode.json`:

- Select **agy** with Tab (or the agent picker) to work with it as the session's main agent.
- Mention **@agy** from another agent to hand it one task as a subagent.

By default the agent uses the model selected in opencode (`/model`), so you can pick a cheap model
for the orchestration while Antigravity does the work. To pin one, set `agent.model`:

```jsonc
{
  "package": "@raultov/opencode-agy-subagent@0.8.0",
  "options": {
    "agent": { "model": "opencode-go/deepseek-v4.1-flash" }
  }
}
```

| `agent` option | Default | Meaning |
| --- | --- | --- |
| `model` | the model selected in opencode | `provider/model` (optionally `#variant`) of the orchestrating model |
| `mode` | `all` | `primary` (Tab only), `subagent` (`@agy` only) or `all` (both) |

`"agent": false` registers no agent. An `agents.agy` entry in `opencode.json` still works and wins:
the plugin fills in only the fields it leaves out (prompt, description, model, mode), so you can set
just `"model"` there, or replace the prompt with your own `"system"`. Tested with opencode 2.6.4,
including a session where the agent, asked to fix a bug without any mention of `agy_task`, briefed
Antigravity, let it make the change, and ran the tests itself to check it.

### Why an agent and not a model in `/model`

`/model` lists models that opencode's own agent loop calls on every step, with its system prompt,
tools and history, and for titles and summaries. Making Antigravity one of them would turn it into
the inference backend of another harness, which Google's
[FAQ](https://antigravity.google/docs/faq) names as not permitted: "repurpose the Antigravity
harness as a raw model proxy for an external agent loop or inference backend". It permits "calling
it as a tool or subagent from another harness" and "configuring it through supported customization
and extension mechanisms (such as custom agents …)", which is what the `agy` agent and its tool do.
See also [Why a subagent and not a model provider](#why-a-subagent-and-not-a-model-provider).

## Options

| Option | Default | Meaning |
| --- | --- | --- |
| `executable` | `agy` | CLI executable, looked up on `PATH` unless absolute |
| `model` | CLI default | Default model slug (`agy models`) |
| `effort` | CLI default | Default effort: `low`, `medium`, `high`, `xhigh` or `max` |
| `timeoutMinutes` | `120` | Limit per call, resumes included, passed to `agy --print-timeout`; `0` sets none (see [Long runs](#long-runs)) |
| `maxConcurrent` | `2` | Runs at the same time; further calls wait |
| `maxOutputChars` | `60000` | Longest result returned; longer answers keep their start and end |
| `permissions` | none | `allow`, `ask` and `deny` rule lists for `agy_task` runs only (see [Permissions](#permissions)) |
| `resumesAfterDenial` | `2` | Times a run that a denied action stopped is resumed; `0` returns it as it is |
| `stallMinutes` | `10` | Minutes without any sign of progress after which a run is stopped as stalled; `0` never stops it (see [When a run hangs](#when-a-run-hangs)) |
| `resumesAfterStall` | `1` | Times a stalled run is resumed; `0` returns it as it is |
| `agent` | `{ "mode": "all" }` | The [agy agent](#the-agy-agent): `model` and `mode`, or `false` for none |

## Tool input

| Field | Required | Meaning |
| --- | --- | --- |
| `task` | yes | The complete brief: goal, relevant paths, constraints, expected report (up to 32,000 characters) |
| `model` | no | Model slug for this run |
| `effort` | no | Effort for this run |
| `conversation_id` | no | Continue an earlier run on the same task |

The result is Antigravity's answer followed by a short report: status, duration, tool calls,
model, tokens, the conversation id to follow up with, the actions headless mode denied, the CLI's
permission notices and tool errors.

Stopping the opencode call stops the run (SIGTERM, then SIGKILL, to the CLI's process group on
Linux and macOS).

## Long runs

A run may wait for something slow, such as a test suite or a release pipeline: `timeoutMinutes` (120
by default) only ends a run that keeps busy without ever finishing. One that hangs is stopped much
sooner, see [When a run hangs](#when-a-run-hangs).

The tool's description states the limits in force and whether Antigravity may run any command, so
the calling model does not have to look them up, or split a task and poll to stay under a limit it
guessed. To wait for a pipeline, a command that prints as it goes is enough, for example
`gh run watch <id> --exit-status --interval 30`. Tested with agy 1.6.4: a run that waited 33 minutes
for one command, which printed a line every 30 seconds, ended normally.

When a run does reach the limit, the CLI ends it together with the command in progress. The report
says `TIMEOUT` and names that command, and the calling model can go on with the same conversation
by passing its `conversation_id`.

## When a run hangs

Antigravity can sit waiting on a command that never finishes and prints nothing: a remote command
waiting for input, a process that never exits, a network call that never answers. It runs such a
command in the foreground or as a background task and waits for it, and no message reaches it while
a run goes on (tested with agy 1.6.1). The calling model is waiting on the tool call meanwhile, so
without a limit nothing happens until `timeoutMinutes`, and the model only learns about it then.

So the plugin watches for signs of progress: events from the CLI, and changes to the files the CLI
writes for the conversation (each command's output under
`~/.gemini/antigravity-cli/brain/<conversation>/.system_generated/tasks/`, and the transcript). A
long command that keeps printing, such as a test suite or `gh run watch`, keeps the run alive. When
nothing changes for `stallMinutes` (10 by default), the plugin:

1. Stops the run, and the commands it started. The CLI runs commands in process groups of their
   own, so the plugin ends every process below the CLI, not only its group (on Windows,
   `taskkill /T`).
2. Resumes the conversation, up to `resumesAfterStall` times, telling Antigravity which step made no
   progress, that it was stopped, and not to start it again the same way; Antigravity can then find
   out why it hung, carry on with the rest of the task and report.
3. If the run stalls again, returns it with status `STALLED`, the step that hung and the
   conversation id, so the calling model knows; the `agy` agent's prompt tells it to tell you.

The report lists every step stopped this way. Tested with agy 1.6.1: a task whose first step was a
silent `sleep 900` was stopped after a minute without progress (with `stallMinutes` set that low
for the test), the `sleep` was gone, and the resumed Antigravity did the next step and reported that
the first one hung. If your tasks run commands that stay silent for a long time on purpose, raise
`stallMinutes`, or set it to `0`. The transcript and output files are internal to the CLI; if a
version stops writing them, only the CLI's events count, which still catches a run that is silent.

## Following a run

The status line and the `/agy-activity` panel show which steps Antigravity took, not why. The
headless stream the plugin reads carries the tool calls only: the turns between them arrive without
text. For the reasoning and the full detail,
the package ships `agy-follow`, which reads the transcript the CLI keeps for each conversation and
prints it as the run goes on. Run it in a terminal:

```sh
# The most recently active conversation
npx -y -p @raultov/opencode-agy-subagent@0.8.0 agy-follow
# A given conversation: the id the status line shows when the run starts, or its start
npx -y -p @raultov/opencode-agy-subagent@0.8.0 agy-follow 39712717
```

It prints what the run has done so far, then each new step, until Ctrl+C (`--once` stops at the
current end):

```text
◆ task: Run the /update-setup routine for the setup documented in …
· Sandbox restrictions block network calls, so the version check needs to run outside it.
☐ plan: ✔ Check live versions | ▸ Update workstation tools | Update knot-server | Report
▶ run_command: gh api repos/raultov/knot/releases/tags/v1.29.0 --jq .body  (Fetch knot v1.29.0 release notes)
▶ read_file: /home/me/.gemini/config/mcp_config.json
  ↳ exit 4
» Done: knot updated to 1.29.0, knot-server pending a rebuild.
```

| Mark | Meaning |
| --- | --- |
| `◆` | The task, or a message that resumed the conversation |
| `·` | Antigravity's summary of its reasoning for the next step |
| `☐` | Its plan: `✔` done, `▸` in progress |
| `▶` | A tool call: the command, path or URL, and Antigravity's own description in brackets |
| `↳` | The exit code of a command that failed |
| `»` | Text Antigravity wrote, such as its answer |

The reasoning lines are the summaries the CLI stores, not the model's full reasoning. The
transcript is an internal CLI file (`~/.gemini/antigravity-cli/brain/<conversation>/.system_generated/logs/transcript.jsonl`),
not a documented interface: `agy-follow` was tested with agy 1.6.1, and a later CLI version may
change the file so that it shows less or nothing. The status line does not depend on it.

## Permissions

Two separate checks apply to a delegated task:

1. **opencode** asks for the `agy` permission once, before the run (see [Install](#install)).
2. **Antigravity** decides on every action during the run, with its own rules. opencode's rules
   for its agents (`shell`, `edit`, `read`, …) do not reach it.

### Antigravity's rules by default

Without the `permissions` option, the CLI's
[headless permissions](https://antigravity.google/docs/cli/headless#permissions-in-headless-mode)
and the rules in `~/.gemini/antigravity-cli/settings.json` apply. Since agy 1.5.7 headless runs use
`auto` mode where available: workspace edits and commands in the terminal sandbox run, and commands
that must leave the sandbox (network access, files outside the workspace) go through a safety
check. Nobody can approve during a run what neither a rule nor that check allows, so it is denied.
The check is not deterministic: the same command may pass one run and be denied the next.

### When an action is denied

Since agy 1.6 a denied action **ends the run at once**: the CLI reports `SUCCESS` with an empty
answer and lists the action in `denied_actions`. The plugin reports such a run as `DENIED`, names
the action (for example `command(npm install)`) and, up to `resumesAfterDenial` times, resumes the
conversation: it tells Antigravity the action stays denied and asks it to carry on without it, or
to report what it did, what is left and what needs approval. Each resume uses the time left of
`timeoutMinutes`.

An action that one of your `deny` rules blocks does not end the run: the step fails, Antigravity
carries on, and the report lists the failure under tool errors.

### Rules for `agy_task` runs only

The `permissions` option holds `allow`, `ask` and `deny` lists in the CLI's
[rule syntax](https://antigravity.google/docs/permissions?tab=cli) (`command(…)`, `read_file(…)`,
`write_file(…)`, `read_url(…)`, `execute_url(…)`, `mcp(…)`). They apply to delegated runs only, so
your global Antigravity settings and interactive `agy` sessions stay as they are.

The plugin passes them with `agy --settings`, which applies to that run only. That flag replaces
the whole `permissions` object of `~/.gemini/antigravity-cli/settings.json`, so the plugin reads
your rules from that file on every call and adds its own to them; it never writes the file. If the
file cannot be read, the run goes ahead with your rules alone and the report warns about it.
Rules decide before `auto` mode's safety check, so an allowed action is never denied at random.
The plugin never passes `--dangerously-skip-permissions`.

### Same access as an opencode agent

opencode V2's [default policy](https://opencode.ai/docs/permissions#defaults) allows every action
to an agent without its own rules; only the `read` tool asks before it reads `.env` files. To give
delegated runs that same access, allow every Antigravity action:

```jsonc
{
  "package": "@raultov/opencode-agy-subagent@0.8.0",
  "options": {
    "permissions": {
      "allow": [
        "command(*)",
        "read_file(*)",
        "write_file(*)",
        "read_url(*)",
        "execute_url(*)",
        "mcp(*)"
      ]
    }
  }
}
```

| opencode action | Antigravity rule | What it allows |
| --- | --- | --- |
| `shell` | `command(*)` | Every command, in or outside the terminal sandbox, including lines with `$(…)` |
| `read`, `glob`, `grep`, `external_directory` | `read_file(*)` | Reading any path |
| `edit` (edit, write, patch) | `write_file(*)` | Writing any path |
| `webfetch` | `read_url(*)` | Fetching any site; it also opens the sandbox's network to every domain |
| Browser automation (an MCP server in opencode) | `execute_url(*)` | Antigravity's browser subagent opening any site |
| `<server>_<tool>` (MCP) | `mcp(*)` | Every tool of the servers in `~/.gemini/config/mcp_config.json` |

Tested with agy 1.6.1 in `accept-edits` mode, where every action without a rule needs approval:
without these rules, an `rm -rf` of a directory outside the workspace and the overwrite of a file in
a hidden directory outside it were both denied; with them, both ran.

What still differs from an opencode agent:

- **`.env` files.** Antigravity's file rules take paths, not patterns, so they cannot ask for
  `*.env` alone: Antigravity reads `.env` files without asking. An opencode agent can as well,
  through `shell`, since only its `read` tool asks.
- **`ask` cannot be answered.** Nobody can approve an action during a run, so an `ask` rule here
  works as a `deny`.
- **The CLI's fixed guardrails stay.** For example, Antigravity's own credential files remain out
  of reach.
- **The rules do not follow opencode's.** The plugin does not read opencode's permission rules; if
  you restrict an agent there (say, deny `git push *`), add the matching rule here as well.

### Deny rules

A deny rule wins over any allow rule, so you can allow everything and list what not to do. Two
limits, both tested with agy 1.6.1:

- **Write them as `regex:` rules.** The CLI matches command lines that contain `$(…)`, backticks,
  `{a,b}` and similar constructs only in full, so the prefix rule `command(curl)` stops
  `curl https://…` but not `curl $(echo https://…)`, which `command(*)` then allows.
  `command(regex:.*curl.*)` stops both.
- **They are not a security boundary.** No deny rule stops `bash -c 'curl …'`, `python -c …` or a
  script that Antigravity writes and then runs. Deny rules prevent accidents. To restrict what
  Antigravity can run, list the commands it may run instead of `command(*)`.

```jsonc
"permissions": {
  "allow": ["command(*)", "read_file(*)", "write_file(*)", "read_url(*)", "execute_url(*)", "mcp(*)"],
  "deny": ["command(regex:.*sudo.*)"]
}
```

### Terminal sandbox on Ubuntu

On Ubuntu and other systems that restrict unprivileged user namespaces
(`kernel.apparmor_restrict_unprivileged_userns = 1`), the CLI's terminal sandbox is unavailable
(its log says "Terminal sandbox unavailable"), `auto` mode is off, and every shell command that is
not allowed is denied. Either allow the commands Antigravity needs, or give the CLI the sandbox it
needs (for example an AppArmor profile that grants `userns` to the `agy` binary).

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
with provenance and creates the GitHub Release from the `CHANGELOG.md` section of that version.
npm accepts the upload through
[trusted publishing](https://docs.npmjs.com/trusted-publishers), so there is no token to renew: the
package's settings on npmjs.com name `release.yml` as its trusted publisher.

## License

MIT
