/**
 * TUI part: opencode's generic renderer for plugin tools shows only the tool name and input, so
 * this part shows what Antigravity does:
 * - above the prompt, while an `agy_task` call runs: its latest progress, how long it has run, how
 *   long it has been quiet, and its latest steps;
 * - in the `/agy-activity` panel: every `agy_task` call of the session and its subagent sessions,
 *   with all the steps Antigravity took, running or finished.
 *
 * Shipped as source: opencode compiles `.tsx` plugin files with OpenTUI's Solid transform and
 * resolves `solid-js` and `@opentui/*` to its own copies.
 */
import type { Context, PanelInput } from "@opencode/plugin/tui/context";
import type { RGBA } from "@opentui/core";
import { type Accessor, createEffect, createMemo, createSignal, For, Show } from "solid-js";
import {
  type AgyCall,
  callHeading,
  callsFromMessages,
  earlierStepsNote,
  stepLine,
  withLiveRuns,
} from "./activity.js";
import { type AgyRun, belongsTo, describeRun, type SessionTree, watchAgyRuns } from "./runs.js";

export const TUI_PLUGIN_ID = "opencode-agy-subagent.tui";
export const ACTIVITY_PANEL = "opencode-agy-subagent.activity";
export const ACTIVITY_COMMAND = "opencode-agy-subagent.activity";
export const ACTIVITY_SLASH = "agy-activity";

const TICK_MS = 1_000;
/** Steps shown under a running call above the prompt; the panel shows them all. */
export const RECENT_STEPS = 3;

type Color = string | RGBA | undefined;

export function AgyStatus(props: {
  readonly runs: Accessor<readonly AgyRun[]>;
  readonly now: Accessor<number>;
  readonly sessions: SessionTree;
  readonly sessionID: string;
  readonly color?: Color;
}) {
  const visible = () =>
    props.runs().filter((run) => belongsTo(props.sessions, run.sessionID, props.sessionID));
  return (
    <Show when={visible().length > 0}>
      <box flexDirection="column" paddingLeft={3} flexShrink={0}>
        <For each={visible()}>
          {(run) => (
            <box flexDirection="column">
              <text fg={props.color}>{describeRun(run, props.now())}</text>
              <For each={run.steps.slice(-RECENT_STEPS)}>
                {(step) => (
                  <text fg={props.color} wrapMode="none" truncate>
                    {`  ${stepLine(step)}`}
                  </text>
                )}
              </For>
              <Show when={run.stepCount > RECENT_STEPS}>
                <text fg={props.color}>
                  {`  … ${run.stepCount - RECENT_STEPS} earlier · /${ACTIVITY_SLASH} shows them all`}
                </text>
              </Show>
            </box>
          )}
        </For>
      </box>
    </Show>
  );
}

/** The panel's contents: each call's heading, brief and steps, oldest call first. */
export function AgyActivity(props: {
  readonly calls: Accessor<readonly AgyCall[]>;
  readonly now: Accessor<number>;
  readonly color?: Color;
  readonly muted?: Color;
}) {
  const count = () => props.calls().length;
  return (
    <box flexDirection="column" flexGrow={1} paddingLeft={1} paddingRight={1}>
      <text fg={props.color}>
        {`Antigravity activity · ${count()} agy_task call${count() === 1 ? "" : "s"}`}
      </text>
      <Show
        when={count() > 0}
        fallback={<text fg={props.muted}>No agy_task calls in this session yet.</text>}
      >
        <scrollbox flexGrow={1} stickyScroll stickyStart="bottom">
          <For each={props.calls()}>
            {(call) => (
              <box flexDirection="column" marginTop={1}>
                <text fg={props.color}>{callHeading(call, props.now())}</text>
                <Show when={call.task !== ""}>
                  <text fg={props.muted} wrapMode="none" truncate>
                    {`  ${call.task}`}
                  </text>
                </Show>
                <Show when={earlierStepsNote(call)}>
                  {(note) => <text fg={props.muted}>{`  ${note()}`}</text>}
                </Show>
                <For each={call.steps}>
                  {(step) => (
                    <text fg={props.muted} wrapMode="none" truncate>
                      {`  ${stepLine(step)}`}
                    </text>
                  )}
                </For>
              </box>
            )}
          </For>
        </scrollbox>
      </Show>
    </box>
  );
}

/** The session panel: loads the session tree's messages and keeps the history current. */
function ActivityPanel(props: {
  readonly context: Context;
  readonly panel: PanelInput;
  readonly runs: Accessor<readonly AgyRun[]>;
  readonly now: Accessor<number>;
}) {
  const data = props.context.data;
  const synced = new Set<string>();
  // The viewed session and its subagent sessions, where `@agy` calls run.
  const sessionIDs = createMemo(() => {
    const view = props.panel.sessionID;
    const ids = new Set([view, ...data.session.family(view)]);
    for (const session of data.session.list()) {
      if (belongsTo(data.session, session.id, view)) ids.add(session.id);
    }
    for (const run of props.runs()) {
      if (belongsTo(data.session, run.sessionID, view)) ids.add(run.sessionID);
    }
    return [...ids];
  });
  createEffect(() => {
    for (const id of sessionIDs()) {
      if (synced.has(id)) continue;
      synced.add(id);
      void data.session.message.sync(id).catch(() => undefined);
    }
  });
  const calls = createMemo(() => {
    const view = props.panel.sessionID;
    const fromMessages = sessionIDs().flatMap((id) =>
      callsFromMessages(id, data.session.message.list(id) ?? []),
    );
    const live = props.runs().filter((run) => belongsTo(data.session, run.sessionID, view));
    return withLiveRuns(fromMessages, live).sort(
      (left, right) => (left.startedAt ?? 0) - (right.startedAt ?? 0),
    );
  });
  props.context.keymap.layer(() => ({
    commands: [{ title: "Close the Antigravity activity", bind: "escape", run: props.panel.close }],
  }));
  return (
    <AgyActivity
      calls={calls}
      now={props.now}
      color={props.context.theme.text.base}
      muted={props.context.theme.text.muted}
    />
  );
}

export function createAgyProgressPlugin() {
  return {
    id: TUI_PLUGIN_ID,
    setup(context: Context) {
      const [runs, setRuns] = createSignal<readonly AgyRun[]>([]);
      const [now, setNow] = createSignal(Date.now());
      const stopWatching = watchAgyRuns(context.data, (next) => {
        setNow(Date.now());
        setRuns(next);
      });
      const timer = setInterval(() => {
        if (runs().length > 0) setNow(Date.now());
      }, TICK_MS);
      const removeStatus = context.ui.slot({
        append: "session.composer.top",
        render: (input) => (
          <AgyStatus
            runs={runs}
            now={now}
            sessions={context.data.session}
            sessionID={input.sessionID}
            color={context.theme.text.muted}
          />
        ),
      });
      const removePanel = context.ui.slot({
        append: "session.panel",
        render: (panel) => (
          <Show when={panel.name === ACTIVITY_PANEL}>
            <ActivityPanel context={context} panel={panel} runs={runs} now={now} />
          </Show>
        ),
      });
      context.keymap.layer(() => ({
        mode: "global",
        commands: [
          {
            id: ACTIVITY_COMMAND,
            title: "Antigravity activity",
            description: "Show the steps Antigravity took in this session's agy_task calls",
            group: "Antigravity",
            palette: true,
            slash: { name: ACTIVITY_SLASH },
            run: () => {
              if (context.ui.panel.current()?.name === ACTIVITY_PANEL) {
                context.ui.panel.close();
              } else if (!context.ui.panel.open(ACTIVITY_PANEL)) {
                context.ui.toast.show({
                  message: "Open a session to see its Antigravity activity",
                  variant: "info",
                });
              }
            },
          },
        ],
      }));
      return () => {
        clearInterval(timer);
        removeStatus();
        removePanel();
        stopWatching();
      };
    },
  };
}

export default createAgyProgressPlugin();
