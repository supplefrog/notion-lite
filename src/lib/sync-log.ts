import { planBlockPatch, summarizeBlockPatch } from "../../shared/block-diff";
import type { BlockDiffSummary, OfflineMutation, PageDetailResponse } from "../../shared/types";

export interface SyncLogEvent extends BlockDiffSummary {
  id: number;
  kind: OfflineMutation["kind"];
  pageId: string;
  title?: string;
  timestamp: string;
  durationMs: number;
  error?: string;
}

export type MutationResult<T> = { data: T; pageId: string; title?: string; diff?: BlockDiffSummary };

const listeners = new Set<() => void>();
const emptyDiff = summarizeBlockPatch(planBlockPatch([], []), []);
let logs: readonly SyncLogEvent[] = [];
let nextId = 0;

export function subscribeSyncLog(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export const getSyncLogs = () => logs;

export function clearSyncLog() {
  logs = [];
  for (const listener of listeners) listener();
}

export function createdPageDiff(page: PageDetailResponse) {
  return summarizeBlockPatch(planBlockPatch([], page.blocks), []);
}

export async function logMutation<T>(
  kind: SyncLogEvent["kind"],
  fallback: Pick<SyncLogEvent, "pageId" | "title">,
  run: () => Promise<MutationResult<T>>,
  isCurrent = () => true,
): Promise<T> {
  const started = performance.now();
  function publish(event: Pick<SyncLogEvent, "pageId" | "title" | "error">, diff = emptyDiff) {
    if (!isCurrent()) return;
    logs = [{
      ...diff, ...event, id: ++nextId, kind,
      timestamp: new Date().toISOString(), durationMs: Math.round(performance.now() - started),
    }, ...logs.slice(0, 29)];
    for (const listener of listeners) listener();
  }
  try {
    const { data, pageId, title, diff } = await run();
    publish({ pageId, title }, diff);
    return data;
  } catch (error) {
    publish({ ...fallback, error: error instanceof Error ? error.message : "Sync failed." });
    throw error;
  }
}
