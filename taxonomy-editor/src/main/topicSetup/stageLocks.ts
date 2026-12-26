// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3190: is a paid setup step running in this topic, from the app or from a terminal? RosettaStone holds setup/stage-<n>.lock
// for the run, with "<process id> <start time>" in it (RSSetupFlow.ps1). No Electron import.

import fs from 'fs';
import path from 'path';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';

/** A lock whose text is not readable yet counts for this long, as it does for PowerShell. */
const UNREADABLE_MS = 60_000;

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // Expected when the process has gone (ESRCH): the lock is stale. EPERM is a live process that is not ours.
    getGlobalRecorder()?.record({ type: 'system.error', component: 'stageLocks', level: 'debug', message: `No signal to lock owner ${pid}: ${(err as NodeJS.ErrnoException).code}` });
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * A process id can be reused, and only PowerShell compares start times: the worst case here is one needless question before a
 * restart, so the id alone decides.
 */
export function stageRunning(folder: string): boolean {
  const setup = path.join(folder, 'setup');
  try {
    return fs.readdirSync(setup).filter((name) => /^stage-[1-9]\.lock$/.test(name)).some((name) => {
      const file = path.join(setup, name);
      const owner = /^(\d+) \d+$/.exec(fs.readFileSync(file, 'utf-8'));
      return owner ? alive(Number(owner[1])) : Date.now() - fs.statSync(file).mtimeMs < UNREADABLE_MS;
    });
  } catch (err) {
    // ENOENT: no setup folder, or the run ended between the list and the read. Either way nothing is running.
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'stageLocks', level: (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'debug' : 'warn', message: `${setup} could not be read for a running step`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return false;
  }
}
