// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3217: the files of a saved-work folder (debates, chats, op-eds), read and written through the safe path. Each folder is
// `<data root>/<name>`, so its parent is the root a link may not leave. No Electron import: unit-testable.

import fs from 'fs';
import path from 'path';
import { renameSyncWithRetry } from '../../../lib/debate/persistence.js';
import { recordLockHolder } from '../../../lib/debate/lockHolder.js';
import { ActionableError } from '../../../lib/debate/errors.js';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';
import { createDataFiles, type DataFiles } from './packDataFiles.js';
import { assertTopicServed, servedTopic } from './servedTopic.js';

export function createDebateFiles(debatesDir: string): DataFiles {
  return createDataFiles({ root: () => path.dirname(debatesDir), isPack: () => servedTopic().kind !== 'ai', assertWritable: assertTopicServed });
}

// The rename runs after the safe path's last link check, so one try retries for under a second (Security, #8631). A debate must
// survive a longer lock (t/1627, t/2546), so the whole write, link checks included, is tried again.
const RENAME_RETRY_MS = 700;
const TRIES = 6;
const TRIES_LARGE = 30;
const LARGE_BYTES = 200 * 1024;

const isHeld = (err: unknown): boolean => ['EPERM', 'EACCES'].includes((err as NodeJS.ErrnoException).code ?? '');

/**
 * Writes a file another process may be holding. When every try finds it held, the text is kept at `<file>.tmp` and an
 * ActionableError names the holder. Any other error is thrown as it is.
 */
export function writeHeldFile(files: DataFiles, file: string, text: string): void {
  const bytes = Buffer.byteLength(text, 'utf-8');
  const tries = bytes > LARGE_BYTES ? TRIES_LARGE : TRIES;
  let holder: string | undefined;
  const rename = (from: string, to: string): void =>
    renameSyncWithRetry(from, to, undefined, RENAME_RETRY_MS, (held) => { holder ??= recordLockHolder(held); });
  let lastError: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      files.write(file, text, rename);
      removeStaleCopy(files, `${file}.tmp`);
      return;
    } catch (err) {
      if (!isHeld(err)) throw err;
      getGlobalRecorder()?.record({ type: 'io.retry', component: 'debateFiles', level: 'warn', message: `${path.basename(file)} is held; write ${i + 1} of ${tries} failed`, data: { file, bytes } });
      lastError = err;
    }
  }
  throwHeld(files, file, text, holder ?? 'an unidentified process (lock holder detection unavailable)', lastError);
}

/** An earlier failed save's copy is out of date once the file itself is written. */
function removeStaleCopy(files: DataFiles, copy: string): void {
  try {
    files.remove(copy);
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'debateFiles', level: 'warn', message: `${path.basename(copy)} could not be removed`, error: { name: (err as Error).name ?? 'Error', message: String(err) } });
  }
}

function throwHeld(files: DataFiles, file: string, text: string, holder: string, inner: unknown): never {
  const copy = `${file}.tmp`;
  files.write(copy, text, fs.renameSync); // a new name nothing holds; if this throws too, its error is the report
  getGlobalRecorder()?.record({ type: 'io.data-loss', component: 'debateFiles', level: 'error', message: `${path.basename(file)} could not be written; the new content is kept at ${path.basename(copy)}`, data: { file, copy, holder } });
  throw new ActionableError({
    goal: `Write ${file}`,
    problem: `The file is held by ${holder} for longer than the retries allow.`,
    location: 'main/debateFiles.ts writeHeldFile',
    nextSteps: [
      `The new content is kept at ${copy}. It is the only copy of this write; do not remove it.`,
      'Save again once the lock clears.',
      /^electron/i.test(holder)
        ? `The holder is this app itself (${holder}): look for overlapping writes or an unclosed read.`
        : 'If saves keep failing, exclude that folder from antivirus and search-indexer scanning.',
    ],
    innerError: inner,
  });
}
