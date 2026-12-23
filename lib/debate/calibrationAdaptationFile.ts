/**
 * Where a debate run's adaptive threshold tuning is written (t/2915). A run must never write a tracked file: `calibration-config.json` is reviewed
 * (Comp-Linguist's register), and an unreviewed run-produced value in it can be committed by accident. The tuning goes to an untracked copy next to it,
 * `calibration-config.local.json` (gitignored), seeded from the tracked file on first use. The engine keeps reading the tracked file, so the threshold in
 * effect stays the reviewed one; promoting a tuned value is a reviewed edit of the tracked file, never a side effect of a run.
 */
import fs from 'node:fs';
import path from 'node:path';

export const LOCAL_ADAPTATION_FILE = 'calibration-config.local.json';

/** The untracked file a run writes its tuning to, seeded from `trackedPath` when absent. Never modifies `trackedPath`. */
export function localAdaptationPath(trackedPath: string): string {
  const local = path.join(path.dirname(trackedPath), LOCAL_ADAPTATION_FILE);
  if (!fs.existsSync(local)) fs.copyFileSync(trackedPath, local);
  return local;
}

/** The adaptation history of the local tuning file ([] when it has none yet). */
export function localAdaptationHistory(localPath: string): Array<{ at: string }> {
  const raw = JSON.parse(fs.readFileSync(localPath, 'utf-8')) as { relevance?: { adaptation_history?: Array<{ at: string }> } };
  return raw.relevance?.adaptation_history ?? [];
}
