# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.8.0] - 2026-12-24

### Changed

- `timeoutMinutes` defaults to 120 (was 30), and `0` sets no limit. Since 0.7.0 a run that hangs is
  stopped after `stallMinutes`, so the 30 minutes only cut runs that were working: releases that
  wait for their CI take 19 to 28 minutes. A value set in `opencode.json` still applies.
- The tool's description states the limits in force: how long a run may take, what counts as a hang
  and what does not (`gh run watch` prints as it goes, a command that writes to a file does not),
  and, when the plugin's rules allow every command, that the brief must say which pushes, publishes
  and deletions the user authorised. Without them, a calling model read the plugin's configuration,
  split a release into phases and told Antigravity not to use `gh run watch`. The package exports
  `toolDescription(settings)` in place of `TOOL_DESCRIPTION`.
- A run that reaches `timeoutMinutes` comes back as `TIMEOUT` instead of `ERROR` or `FAILED`, and the
  report says how to let it finish.

### Fixed

- The report gives the time the call took. For a follow-up with `conversation_id` it repeated the
  CLI's figure, which covers more than that run: 63 minutes for one of 22.

## [0.7.0] - 2026-12-20

### Added

- Stall watchdog. Antigravity can wait silently on a command that never finishes (seen with agy
  1.6.1: a remote `opencode run` over `ssh` hung for 12 minutes until the run hit its 30-minute
  limit, and no message reaches Antigravity mid-run). When neither the CLI's events nor the files it
  writes for the conversation (each command's output, the transcript) change for `stallMinutes`
  (default 10, `0` never), the plugin stops the run and resumes the conversation, up to
  `resumesAfterStall` times (default 1), telling Antigravity which step hung so it carries on
  without it and reports. A run that stalls again comes back as `STALLED`, with the step that hung.
- The report lists the steps stopped for making no progress; the `agy` agent's prompt tells the
  orchestrating model to tell the user what hung instead of sending the same brief again.

### Fixed

- Stopping a run (cancelled, timed out, stalled, not signed in) also ends the commands the CLI
  started. They run in process groups of their own, so a hung command could outlive the CLI; the
  plugin now ends every process below it (`taskkill /T` on Windows).

## [0.6.0] - 2026-12-19

### Added

- A visible history of what Antigravity did. Every step it takes (tool, command, path or URL, and
  whether it ran, finished, failed or was denied) is kept for the whole task, resumes included:
  - Under the status line above the prompt, the last three steps of each running call, with a
    pointer to the full history. Each step used to overwrite the previous one.
  - `/agy-activity` panel (also "Antigravity activity" in the command palette): every `agy_task`
    call of the session and its subagent sessions (such as `@agy`'s), with outcome, duration,
    conversation, brief and every step. Running calls update live; finished ones are rebuilt from
    the saved messages, so the history survives TUI restarts.
  - The tool's result lists the last 40 steps for the calling model, and its metadata keeps up to
    300 for the panel.

## [0.5.0] - 2026-12-19

### Added

- The plugin registers an `agy` agent (mode `all`: Tab as the main agent, `@agy` as a subagent).
  Its model gathers the context for a brief, hands the task to Antigravity with `agy_task` and
  reviews the result, so nothing has to ask for the tool by name and no agent has to be defined in
  `opencode.json`. Option `agent`: `model` (default: the model selected in opencode), `mode`, or
  `false` for no agent. An `agents.agy` entry in `opencode.json` wins: the plugin fills in only the
  fields it leaves out.
- README: why the plugin offers an agent and not a model in `/model` (Google's FAQ forbids using the
  Antigravity harness as the model backend of another agent loop).

## [0.4.0] - 2026-12-19

### Added

- `agy-follow` command (`npx -p @raultov/opencode-agy-subagent agy-follow [conversation-id]`):
  prints what an Antigravity run is doing as it goes on, from the transcript the CLI keeps for each
  conversation: the task, the reasoning summaries, the plan, each tool call with its command or
  path and description, failed exit codes and the answer. The headless stream the plugin reads
  carries no reasoning. The transcript is an internal CLI file, tested with agy 1.6.1.

### Changed

- The status line names each step as it starts, with the command, path or URL it acts on, so a
  long command is visible while it runs; it used to show only the tool name once the step ended.
  Paths under the home directory start with `~`, and long targets are clipped.
- The first progress update names the conversation, for `agy-follow`.

## [0.3.1] - 2026-12-19

### Fixed

- A denied command is no longer reported with the path of a file written after it (for example
  `command(/repo/notes.md)`). A successful file write ends without output, as a denied step does,
  and the denial took the latest such step. Each denial now takes the latest step of its kind,
  including one that started and never finished.

### Documentation

- README: how the plugin's rules relate to opencode's, how to give `agy_task` runs the same access
  as an opencode agent with the default policy (tested with agy 1.6.1), what still differs, and
  why deny rules should be `regex:` rules and are not a security boundary. The earlier example
  `command(git push)` was a prefix deny rule, which a command with `$(…)` gets past.

## [0.3.0] - 2026-12-19

### Fixed

- A run that headless mode stopped by denying an action no longer comes back as `SUCCESS` with no
  answer. Since agy 1.6 the CLI ends the run at the first denied action and lists it only in the
  result's `denied_actions`. The plugin now reports `DENIED`, names the action with its command or
  path (for example `command(npm install)`) and resumes the conversation so Antigravity carries on
  without it or reports what is left. The older shape, a tool step that fails with a `PERMISSION`
  error, counts as a denial too.

### Added

- `resumesAfterDenial` option (default `2`): how often a run that a denied action stopped is
  resumed; each resume uses the time left of `timeoutMinutes`.
- `permissions` option: `allow`, `ask` and `deny` rules for `agy_task` runs only, passed with
  `agy --settings` and added to the rules in `~/.gemini/antigravity-cli/settings.json`, which the
  plugin reads but never writes.
- The tool description tells the calling model that actions nobody approved are denied and listed
  in the report.

### Changed

- The report lists denied actions apart from the CLI's permission notices, and leaves out the CLI's
  own lines about a denial it already lists.

## [0.2.0] - 2026-12-17

### Added

- TUI part (`./tui`, shipped as `src/tui.tsx`): while an `agy_task` call runs, a status line above
  the prompt shows its latest progress, the time since it started and, after 15 seconds without an
  update, how long it has been quiet. opencode's generic renderer for plugin tools does not display
  progress metadata, so until now a run showed only "Running agy_task…" for many minutes.
- Progress updates carry `source: "agy_task"` and the call's `startedAt`, so the TUI recognizes
  them and keeps the right elapsed time after a reload.

## [0.1.1] - 2026-12-16

### Fixed

- A run on a machine where the Antigravity CLI is not signed in fails at once with "the
  Antigravity CLI is not signed in: run `agy` once in a terminal and sign in, then retry". The CLI
  printed a sign-in URL and waited about a minute for a code a headless run can never receive, so
  each call took up to two minutes to fail and returned the URL to the model.

## [0.1.0] - 2026-12-15

### Added

- `agy_task` tool: delegates one complete task to the official Antigravity CLI in headless mode
  (`agy --prompt=… --output-format stream-json`) in the session's directory and returns its answer
  with a run report (status, duration, tool calls, model, tokens, conversation id, skipped actions,
  tool errors).
- Asks the `agy` permission, with the session directory as resource, before each run.
- Options `executable`, `model`, `effort`, `timeoutMinutes`, `maxConcurrent` and `maxOutputChars`.
- Published as `@raultov/opencode-agy-subagent`; CI on every push and an npm release (with
  provenance) for every `v*` tag.
- Progress updates per tool call, cancellation with the opencode call, and a kill backstop past
  `--print-timeout`.
- Tool steps that end in `ERROR` (failed or denied) count as tool calls and report the first line
  of their error.

[Unreleased]: https://github.com/raultov/opencode-agy-subagent/compare/v0.8.0...HEAD
[0.8.0]: https://github.com/raultov/opencode-agy-subagent/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/raultov/opencode-agy-subagent/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/raultov/opencode-agy-subagent/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/raultov/opencode-agy-subagent/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/raultov/opencode-agy-subagent/compare/v0.3.1...v0.4.0
[0.3.1]: https://github.com/raultov/opencode-agy-subagent/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/raultov/opencode-agy-subagent/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/raultov/opencode-agy-subagent/compare/v0.1.1...v0.2.0
[0.1.1]: https://github.com/raultov/opencode-agy-subagent/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/raultov/opencode-agy-subagent/releases/tag/v0.1.0
