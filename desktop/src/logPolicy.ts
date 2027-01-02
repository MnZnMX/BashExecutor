import type { Prefs } from "./preferences";
import { invoke } from "@tauri-apps/api/core";
export type Candidate = {
  id: string;
  start: number;
  bytes: number;
  packed: boolean;
  action: string;
  modified: string;
};
export const policy = ({
  autoArchive,
  autoCleanLogs,
  archiveDays,
  logDays,
  logMiB,
}: Prefs) => ({ autoArchive, autoCleanLogs, archiveDays, logDays, logMiB });
export function manageLogs(
  p: Prefs,
  execute: boolean,
  expected: Candidate[] | null = null,
) {
  return invoke<Candidate[]>("history_policy", {
    policy: policy(p),
    execute,
    expected,
  });
}

// Auto-maintenance scans the full history. Keep only one pending request
// across all panes and re-read the active policy when it actually starts.
let timer: number | undefined;
let running = false;
let latest: { prefs: Prefs; error: (e: unknown) => void } | undefined;
export function scheduleMaintenance(prefs: Prefs, error: (e: unknown) => void) {
  latest = { prefs, error };
  if (!running && timer === undefined) timer = window.setTimeout(flush, 1000);
}
async function flush() {
  timer = undefined;
  const task = latest;
  latest = undefined;
  if (!task || (!task.prefs.autoCleanLogs && !task.prefs.autoArchive)) return;
  running = true;
  try {
    const rows = await manageLogs(task.prefs, true);
    if (rows.length) window.dispatchEvent(new Event("history-updated"));
  } catch (e) {
    task.error(e);
  } finally {
    running = false;
    if (latest) timer = window.setTimeout(flush, 1000);
  }
}
