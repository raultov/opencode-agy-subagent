# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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

[Unreleased]: https://github.com/raultov/opencode-agy-subagent/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/raultov/opencode-agy-subagent/releases/tag/v0.1.0
