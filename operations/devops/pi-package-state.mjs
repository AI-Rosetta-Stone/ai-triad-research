// t/3857: the run records of pi-package-install.mjs, read by it and by shared-checkout-ff.mjs, which leaves the folder alone while a run is unfinished.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const STATE_FILE = 'state.json';
export const FINISHED = Object.freeze(['stopped', 'kept', 'back-done']);
export const defaultRecoveryBase = () => path.join(os.homedir(), '.interweave-daemon', 'devops-recovery', 'pi-package-install');

/**
 * The run folders under `base` that did not finish for the code folder `root`. No base, or a run folder without a record (nothing was moved yet),
 * is none. Anything else that can't be read throws: an unreadable record is no proof that a run finished.
 */
export function unfinishedRuns(root, base = defaultRecoveryBase()) {
  const same = (a, b) => (process.platform === 'win32' ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b));
  let names;
  try { names = fs.readdirSync(base, { withFileTypes: true }); } catch (err) { if (err.code === 'ENOENT') return []; throw err; }
  return names.filter((e) => e.isDirectory()).map((e) => path.join(base, e.name)).filter((run) => {
    let text;
    try { text = fs.readFileSync(path.join(run, STATE_FILE), 'utf8'); } catch (err) { if (err.code === 'ENOENT') return false; throw err; }
    const state = JSON.parse(text);
    return same(state.root, root) && !FINISHED.includes(state.phase);
  });
}
