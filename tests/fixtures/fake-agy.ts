#!/usr/bin/env bun
/**
 * Stand-in for the Antigravity CLI in tests. Emits the documented headless `stream-json` events
 * for a scenario and records how it was launched.
 *
 * Scenario and record file come from leading `--fake-mode=` / `--fake-record=` arguments, or from
 * the FAKE_AGY_MODE / FAKE_AGY_RECORD environment variables when launched as a bare executable.
 */
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";

const own = process.argv.slice(2);
const flag = (name: string): string | undefined =>
  own.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const mode = flag("fake-mode") ?? process.env.FAKE_AGY_MODE ?? "success";
const record = flag("fake-record") ?? process.env.FAKE_AGY_RECORD;
const args = own.filter((arg) => !arg.startsWith("--fake-"));

if (record) {
  writeFileSync(record, JSON.stringify({ args, cwd: process.cwd(), pid: process.pid }));
}

const conversation = "conv-123";
const emit = (event: unknown): void => {
  process.stdout.write(`${JSON.stringify(event)}\n`);
};
const usage = {
  input_tokens: 100,
  output_tokens: 20,
  thinking_tokens: 5,
  cache_read_tokens: 50,
  total_tokens: 125,
};
const init = (): void =>
  emit({
    event: "init",
    conversation_id: conversation,
    init: {
      cwd: process.cwd(),
      tools: ["run_command"],
      permission_mode: "auto",
      model: "fake-model",
    },
  });
const toolStep = (index: number, error?: string): void =>
  emit({
    event: "step_update",
    step_update: {
      conversation_id: conversation,
      step_index: index,
      state: "DONE",
      step_type: "tool",
      tool_name: "run_command",
      tool_info: {
        name: "run_command",
        parameters: { CommandLine: "ls" },
        output: "file\n",
        ...(error ? { error: { type: "EXEC", message: error } } : {}),
      },
    },
  });
const answer = (text: string): void =>
  emit({
    event: "step_update",
    step_update: {
      conversation_id: conversation,
      step_index: 9,
      state: "DONE",
      step_type: "agent_response",
      text_delta: text,
    },
  });
const result = (
  status: string,
  response: string,
  error?: string,
  extra: Record<string, unknown> = {},
): void =>
  emit({
    event: "result",
    result: {
      conversation_id: conversation,
      status,
      response,
      ...(error ? { error } : {}),
      duration_seconds: 75.4,
      num_turns: 1,
      usage,
      ...extra,
    },
  });
/** Shape seen from agy 1.6.1: the denied step ends without output and the CLI stops the run. */
const deniedRun = (): void => {
  init();
  toolStep(1);
  const step = (state: string, info: Record<string, unknown>): void =>
    emit({
      event: "step_update",
      step_update: {
        conversation_id: conversation,
        step_index: 2,
        state,
        step_type: "tool",
        tool_name: "run_command",
        tool_info: info,
      },
    });
  const info = {
    name: "run_command",
    parameters: { CommandLine: "curl -sSI https://example.com" },
  };
  step("ACTIVE", info);
  step("DONE", info);
  process.stderr.write(
    'jetski: no output produced — a tool required the "command" permission that headless mode cannot prompt for, so it was auto-denied.\n',
  );
  result("SUCCESS", "", undefined, {
    denied_actions: [{ action: "command", display_name: "Bash" }],
  });
};
const resumed = args.includes("--conversation");

switch (mode) {
  case "success":
    init();
    toolStep(1);
    toolStep(2);
    answer("All done.\n");
    result("SUCCESS", "All done.\n");
    break;
  case "error":
    init();
    result("ERROR", "", "invalid model selection");
    process.exitCode = 1;
    break;
  case "notice":
    init();
    process.stderr.write(
      "notice: run_command(rm -rf build) requires approval; add command(rm) to permissions.allow\n",
    );
    answer("Skipped the cleanup.\n");
    result("SUCCESS", "Skipped the cleanup.\n");
    break;
  case "tool-error":
    init();
    toolStep(1, "exit status 2");
    result("SUCCESS", "Tried.\n");
    break;
  case "denied":
    // Shape seen from agy 1.5.31 when headless mode denies an unsandboxed command.
    init();
    emit({
      event: "step_update",
      step_update: {
        conversation_id: conversation,
        step_index: 2,
        state: "ERROR",
        step_type: "tool",
        tool_name: "run_command",
        tool_info: {
          name: "run_command",
          parameters: { CommandLine: "for f in *.md; do head -1 $f; done" },
          error: {
            type: "PERMISSION",
            message:
              'permission check failed for unsandboxed "for f in *.md": user denied permission to run command:\nDo not attempt to circumvent this denial.',
          },
        },
      },
    });
    process.stderr.write(
      'jetski: no output produced — a tool required the "command" permission that headless mode cannot prompt for, so it was auto-denied. Add an allow-rule under permissions.allow in settings.json\n',
    );
    result("SUCCESS", "");
    break;
  case "denied-run":
    deniedRun();
    break;
  case "stall":
  case "stall-then-report": {
    if (mode === "stall-then-report" && resumed) {
      init();
      answer("Report: the ssh command hung, so I skipped it.\n");
      result("SUCCESS", "Report: the ssh command hung, so I skipped it.\n");
      break;
    }
    // Like agy: the command runs in a process group of its own, and the run then waits silently.
    init();
    emit({
      event: "step_update",
      step_update: {
        conversation_id: conversation,
        step_index: 3,
        state: "ACTIVE",
        step_type: "tool",
        tool_name: "run_command",
        tool_info: { name: "run_command", parameters: { CommandLine: "ssh host 'opencode run'" } },
      },
    });
    const hung = spawn("sleep", ["30"], { detached: true, stdio: "ignore" });
    if (record) writeFileSync(`${record}.hung`, String(hung.pid));
    setInterval(() => undefined, 1_000);
    break;
  }
  case "print-timeout": {
    // Shape seen from agy 1.6.4 when `--print-timeout` expires while a command is running.
    init();
    emit({
      event: "step_update",
      step_update: {
        conversation_id: conversation,
        step_index: 2,
        state: "ACTIVE",
        step_type: "tool",
        tool_name: "run_command",
        tool_info: { name: "run_command", parameters: { CommandLine: "gh run watch 42" } },
      },
    });
    const error =
      "print timeout after 30m0s while the agent was waiting on 1 background task(s); the " +
      "response may be incomplete; terminated conv-123/task-2 (gh run watch 42, running 13s)";
    process.stderr.write(`error: ${error}\n`);
    result("ERROR", "Waiting for the pipeline.\n", error, { finished_reason: "print_timeout" });
    process.exitCode = 3;
    break;
  }
  case "slow":
    // Quiet on the stream for a while, then finishes.
    init();
    toolStep(1);
    setTimeout(() => {
      answer("Slow but done.\n");
      result("SUCCESS", "Slow but done.\n");
    }, 900);
    break;
  case "denied-after-write": {
    // A denied command that never reports DONE, then a file write that succeeds without output.
    init();
    const step = (index: number, state: string, tool: string, parameters: unknown): void =>
      emit({
        event: "step_update",
        step_update: {
          conversation_id: conversation,
          step_index: index,
          state,
          step_type: "tool",
          tool_name: tool,
          tool_info: { name: tool, parameters },
        },
      });
    step(2, "ACTIVE", "run_command", { CommandLine: "npm install" });
    step(3, "ACTIVE", "write_file", { Path: "/repo/notes.md" });
    step(3, "DONE", "write_file", { Path: "/repo/notes.md" });
    result("SUCCESS", "", undefined, {
      denied_actions: [{ action: "command", display_name: "Bash" }],
    });
    break;
  }
  case "deny-then-work":
    if (resumed) {
      init();
      toolStep(1);
      answer("Listed the files instead.\n");
      result("SUCCESS", "Listed the files instead.\n");
    } else {
      deniedRun();
    }
    break;
  case "deny-then-report":
    if (resumed) {
      init();
      answer("Could not fetch the headers; run curl yourself.\n");
      result("SUCCESS", "Could not fetch the headers; run curl yourself.\n");
    } else {
      deniedRun();
    }
    break;
  case "auth":
    // What agy 1.5.31 prints without a sign-in; it then waits about a minute for a code.
    process.stderr.write(
      "Authentication required. Please visit the URL to log in:\n  https://accounts.google.com/o/oauth2/auth?client_id=fake\n\nWaiting for authentication (timeout 60s)...\n",
    );
    setInterval(() => undefined, 1_000);
    break;
  case "crash":
    init();
    answer("Half an ans");
    process.stderr.write("fatal: lost connection\n");
    process.exit(3);
    break;
  case "hang": {
    // One write, so the partial answer is already in the pipe when a test stops the run on `init`.
    let lines = "";
    const write = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: string) => {
      lines += chunk;
      return true;
    }) as typeof process.stdout.write;
    init();
    answer("Working on it");
    process.stdout.write = write;
    write(lines);
    setInterval(() => undefined, 1_000);
    break;
  }
  default:
    process.stderr.write(`unknown fake mode ${mode}\n`);
    process.exit(64);
}
