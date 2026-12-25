// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3328: a new topic keeps all its conflicts in conflicts/conflicts.json, which the site and the debates read. This changes that file
// under conflicts/conflicts.lock, the lock PowerShell's writer takes (ConflictStore.ps1), so neither loses the other's entries.

import fs from 'fs';
import path from 'path';
import { ActionableError } from '../../../lib/debate/errors.js';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';
import { dataFiles, writeStringAtomic } from './fileIO.js';
import { assertNotLink } from './packDataFiles.js';
import { assertTopicServed } from './servedTopic.js';

export type Conflict = Record<string, unknown>;
interface ConflictStore { conflicts: Conflict[]; [key: string]: unknown }

const WAIT_MS = 10_000;
const POLL_MS = 100;
const UNREADABLE_STALE_MS = 60_000;

/** A lock is left over when the process PowerShell named in it is gone, or, for any other text, when it is a minute old. */
function isLeftOver(lock: string): boolean {
  try {
    const owner = /^(\d+) \d+$/.exec(fs.readFileSync(lock, 'utf-8'));
    if (!owner) return Date.now() - fs.statSync(lock).mtimeMs > UNREADABLE_STALE_MS;
    process.kill(Number(owner[1]), 0); // signal 0 only asks whether the process exists
    return false;
  } catch (err) {
    /* telemetry — silent by design: ESRCH is the answer 'gone'; a lock that vanished or cannot be read is retried */
    return (err as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

async function takeLock(lock: string): Promise<void> {
  const until = Date.now() + WAIT_MS;
  for (;;) {
    try {
      fs.writeFileSync(lock, `electron ${process.pid}`, { flag: 'wx' });
      return;
    } catch (err) {
      /* telemetry — silent by design: EEXIST means held, and the wait below reports it; anything else is thrown */
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
    assertNotLink(lock);
    if (isLeftOver(lock)) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'conflictStore', level: 'warn', message: `Taking over the lock '${lock}' left by a process that is gone` });
      fs.rmSync(lock, { force: true });
      continue;
    }
    if (Date.now() >= until) {
      throw new ActionableError({
        goal: 'Save a conflict', problem: `Another run has held '${lock}' for over ${WAIT_MS / 1000} seconds.`,
        location: 'main/conflictStore.ts', nextSteps: ['Save it again when the other run has finished.'],
      });
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

/** The stored file, or an empty store when there is none. A file that does not parse throws: it is never replaced with an empty list. */
function readStore(file: string): ConflictStore {
  if (!dataFiles.exists(file)) {
    return { _schema_version: '2.0', _doc: 'All conflict entries. Per-entry schema unchanged from conflict.schema.json.', conflicts: [] };
  }
  const text = dataFiles.read(file).toString('utf-8').replace(/^\uFEFF/, '');
  try {
    const store = JSON.parse(text) as ConflictStore;
    if (Array.isArray(store?.conflicts)) return store;
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'conflictStore', level: 'warn', message: `${file} is not JSON`, error: { name: (err as Error).name, message: (err as Error).message } });
  }
  throw new ActionableError({
    goal: 'Read the topic\'s conflicts', problem: `'${file}' is not a conflicts file, so it was not changed.`,
    location: 'main/conflictStore.ts', nextSteps: ['Restore the file from git, then save again.'],
  });
}

/** Runs `write` while holding `<dir>/conflicts.lock`. */
export async function withConflictLock<T>(dir: string, write: () => T): Promise<T> {
  assertTopicServed(); // t/3407: a refused save leaves no empty conflicts folder behind
  if (dataFiles.exists(dir)) dataFiles.realPath(dir); // t/3217: throws rather than lock through a folder that links out
  fs.mkdirSync(dir, { recursive: true });
  const lock = path.join(dir, 'conflicts.lock');
  await takeLock(lock);
  try {
    return write();
  } finally {
    fs.rmSync(lock, { force: true });
  }
}

/** Reads, changes and writes `<dir>/conflicts.json` under its lock. `change` returns false when it changed nothing. */
export function updateConflictStore(dir: string, change: (conflicts: Conflict[]) => boolean): Promise<boolean> {
  return withConflictLock(dir, () => {
    const file = path.join(dir, 'conflicts.json');
    const store = readStore(file);
    if (!change(store.conflicts)) return false;
    const out = { ...store, last_modified: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'), conflict_count: store.conflicts.length };
    writeStringAtomic(file, `${JSON.stringify(out, null, 2)}\n`, 'updateConflictStore');
    return true;
  });
}
