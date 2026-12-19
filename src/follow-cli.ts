#!/usr/bin/env node
/**
 * `agy-follow [conversation-id] [--once]`: prints what an Antigravity run is doing, from the
 * transcript the CLI keeps, and keeps printing until Ctrl+C. Without an id it follows the most
 * recently active conversation; an id prefix is enough.
 */
import { join } from "node:path";
import { findTranscript, followTranscript } from "./follow.js";
import { antigravityCliDir } from "./permissions.js";

const USAGE = `Usage: agy-follow [conversation-id] [--once]

Prints the reasoning summaries, tool calls, plan and failed exit codes of an Antigravity
conversation, from the transcript the CLI keeps, and follows it until Ctrl+C.

  conversation-id  the id agy_task shows when a run starts (a prefix is enough);
                   by default, the most recently active conversation
  --once           print what is there and exit`;

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  const once = args.includes("--once");
  const positional = args.filter((arg) => !arg.startsWith("-"));
  const unknown = args.filter((arg) => arg.startsWith("-") && arg !== "--once");
  if (positional.length > 1 || unknown.length > 0) {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }
  const brainDir = join(antigravityCliDir(), "brain");
  const found = findTranscript(brainDir, positional[0]);
  if (found === undefined) {
    const which = positional[0] === undefined ? "any conversation" : `"${positional[0]}"`;
    process.stderr.write(`agy-follow: no transcript for ${which} under ${brainDir}\n`);
    return 1;
  }
  process.stderr.write(`Conversation ${found.conversationID}${once ? "" : " (Ctrl+C to stop)"}\n`);
  const controller = new AbortController();
  process.once("SIGINT", () => controller.abort());
  await followTranscript(found.path, {
    follow: !once,
    signal: controller.signal,
    write: (line) => process.stdout.write(`${line}\n`),
  });
  return 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    process.stderr.write(`agy-follow: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  },
);
