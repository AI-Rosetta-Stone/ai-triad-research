/**
 * Where a debate run's adaptive threshold tuning is written (t/2915). A run must never write a tracked file: `calibration-config.json` is reviewed
 * (Comp-Linguist's register), and an unreviewed run-produced value in it can be committed by accident. The tuning goes to an untracked copy next to it,
 * `calibration-config.local.json` (gitignored), seeded from the tracked file on first use. The engine keeps reading the tracked file, so the threshold in
 * effect stays the reviewed one; promoting a tuned value is a reviewed edit of the tracked file, never a side effect of a run.
 */
import fs from 'node:fs';
import path from 'node:path';

export const LOCAL_ADAPTATION_FILE = 'calibration-config.local.json';

/**
 * The untracked file a run writes its tuning to, seeded from `trackedPath` when absent. Never modifies `trackedPath`. The off switch
 * (`relevance.adaptation_enabled`) is taken from the tracked file on every call (TL and Quality, #8331): a copy seeded earlier must not ignore a later one.
 */
export function localAdaptationPath(trackedPath: string): string {
  const local = path.join(path.dirname(trackedPath), LOCAL_ADAPTATION_FILE);
  if (!fs.existsSync(local)) fs.copyFileSync(trackedPath, local);
  else copyOffSwitch(trackedPath, local);
  return local;
}

interface AdaptationConfig { relevance?: { adaptation_enabled?: boolean; adaptation_history?: Array<{ at: string }> } }

const readConfig = (file: string): AdaptationConfig => JSON.parse(fs.readFileSync(file, 'utf-8')) as AdaptationConfig;

function copyOffSwitch(trackedPath: string, localPath: string): void {
  const flag = readConfig(trackedPath).relevance?.adaptation_enabled;
  const local = readConfig(localPath);
  if (!local.relevance || local.relevance.adaptation_enabled === flag) return;
  local.relevance.adaptation_enabled = flag;
  fs.writeFileSync(localPath, JSON.stringify(local, null, 2) + '\n', 'utf-8');
}

/** The adaptation history of the local tuning file ([] when it has none yet). */
export function localAdaptationHistory(localPath: string): Array<{ at: string }> {
  return readConfig(localPath).relevance?.adaptation_history ?? [];
}
