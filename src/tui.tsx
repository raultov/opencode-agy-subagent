/**
 * TUI part: opencode's generic renderer for plugin tools shows only the tool name and input, so
 * this part keeps a status line above the prompt while an `agy_task` call runs: its latest
 * progress, how long it has run, and how long it has been quiet.
 *
 * Shipped as source: opencode compiles `.tsx` plugin files with OpenTUI's Solid transform and
 * resolves `solid-js` and `@opentui/*` to its own copies.
 */
import type { Context } from "@opencode/plugin/tui/context";
import type { RGBA } from "@opentui/core";
import { type Accessor, createSignal, For, Show } from "solid-js";
import { type AgyRun, belongsTo, describeRun, type SessionTree, watchAgyRuns } from "./runs.js";

export const TUI_PLUGIN_ID = "opencode-agy-subagent.tui";

const TICK_MS = 1_000;

export function AgyStatus(props: {
  readonly runs: Accessor<readonly AgyRun[]>;
  readonly now: Accessor<number>;
  readonly sessions: SessionTree;
  readonly sessionID: string;
  readonly color?: string | RGBA;
}) {
  const visible = () =>
    props.runs().filter((run) => belongsTo(props.sessions, run.sessionID, props.sessionID));
  return (
    <Show when={visible().length > 0}>
      <box flexDirection="column" paddingLeft={3} flexShrink={0}>
        <For each={visible()}>
          {(run) => <text fg={props.color}>{describeRun(run, props.now())}</text>}
        </For>
      </box>
    </Show>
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
      const removeSlot = context.ui.slot({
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
      return () => {
        clearInterval(timer);
        removeSlot();
        stopWatching();
      };
    },
  };
}

export default createAgyProgressPlugin();
