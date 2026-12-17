/**
 * Progress metadata shared by the server tool and the TUI part.
 *
 * opencode's generic TUI renderer ignores a custom tool's progress metadata, so the TUI part
 * identifies this plugin's progress events by `source` and shows them in its own status line.
 */
export const PROGRESS_SOURCE = "agy_task";

export interface AgyProgressMetadata {
  readonly title: string;
  readonly source: typeof PROGRESS_SOURCE;
  /** When the call started (epoch ms), so a TUI that reloads mid-run still shows the right time. */
  readonly startedAt: number;
}

export interface AgyProgress {
  readonly title: string;
  readonly startedAt?: number;
}

/** Builds the metadata passed to `toolCtx.progress` for one progress title. */
export function progressMetadata(title: string, startedAt: number): AgyProgressMetadata {
  return { title, source: PROGRESS_SOURCE, startedAt };
}

/** Reads one of this plugin's progress updates; undefined for any other tool's metadata. */
export function parseProgress(metadata: unknown): AgyProgress | undefined {
  if (typeof metadata !== "object" || metadata === null || Array.isArray(metadata)) {
    return undefined;
  }
  const record = metadata as Record<string, unknown>;
  if (record.source !== PROGRESS_SOURCE || typeof record.title !== "string") return undefined;
  const title = record.title.trim();
  if (title === "") return undefined;
  const startedAt = record.startedAt;
  return typeof startedAt === "number" && Number.isFinite(startedAt)
    ? { title, startedAt }
    : { title };
}
