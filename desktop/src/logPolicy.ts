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
