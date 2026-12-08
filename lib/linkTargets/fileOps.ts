// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// File primitives for the registry writers (t/1620): one lock file, atomic writes, and a JSON
// read that refuses a file it could not write back byte for byte.

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { ActionableError } from '../debate/errors.js';
import { getGlobalRecorder } from '../flight-recorder/index.js';

export const sha256Hex = (data: string | Uint8Array): string => createHash('sha256').update(data).digest('hex');

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export interface LockOptions {
  /** How long to keep retrying before giving up (default 5 s). */
  waitMs?: number;
  /** A lock file older than this is taken over, with a WARN (default 30 s). */
  staleMs?: number;
}

/**
 * Run `fn` holding the lock file `lockFile` (created with the exclusive flag). One lock covers the
 * duplicate check across every registry and the write, so two adds cannot both pass the check.
 */
export async function withLock<T>(lockFile: string, fn: () => Promise<T> | T, opts: LockOptions = {}): Promise<T> {
  const waitMs = opts.waitMs ?? 5000;
  const staleMs = opts.staleMs ?? 30_000;
  const deadline = Date.now() + waitMs;
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  for (;;) {
    try {
      fs.writeFileSync(lockFile, `${process.pid} ${new Date().toISOString()}\n`, { flag: 'wx' });
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      let ageMs = 0;
      try { ageMs = Date.now() - fs.statSync(lockFile).mtimeMs; } catch { continue; } // released meanwhile: retry at once
      if (ageMs > staleMs) {
        console.warn(`[linkTargets] WARN taking over a stale lock (${Math.round(ageMs / 1000)} s old): ${lockFile}`);
        getGlobalRecorder()?.record({ type: 'system.error', component: 'linkTargets', level: 'warn', message: `stale lock taken over: ${lockFile}` });
        try { fs.unlinkSync(lockFile); } catch { /* another process took it over first */ }
        continue;
      }
      if (Date.now() >= deadline) {
        throw new ActionableError({
          goal: 'Add a glossary entry to a registry',
          problem: `Another write holds the registry lock (${lockFile}) and did not release it within ${waitMs} ms`,
          location: 'lib/linkTargets/fileOps.ts withLock',
          nextSteps: ['Try the save again in a moment', 'If no other save is running, delete the stale lock file'],
        });
      }
      await sleep(25);
    }
  }
  try {
    return await fn();
  } finally {
    try { fs.unlinkSync(lockFile); } catch { /* already gone */ }
  }
}

/** Write `text` to `file` through a temp file in the same directory and a rename, so a reader never sees a partial file. */
export function atomicWrite(file: string, text: string): void {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, text, 'utf-8');
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* nothing to clean */ }
    throw e;
  }
}

/** A parsed JSON file plus what is needed to write it back unchanged apart from the edit. */
export interface JsonFile<T> {
  data: T;
  /** sha256 of the bytes as read: the optimistic-concurrency token. */
  version: string;
  serialize(data: T): string;
}

/**
 * Read a JSON registry file. THROWS when serialising the parsed value with the file's own indent,
 * line ending and final newline would not reproduce the bytes: rewriting it would then change
 * records we never touched.
 */
export function readJsonFile<T>(file: string): JsonFile<T> {
  const text = fs.readFileSync(file, 'utf-8');
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const finalNewline = text.endsWith(eol);
  const indent = /^[{[]\r?\n( +)\S/.exec(text)?.[1].length ?? 2;
  const data = JSON.parse(text) as T;
  const serialize = (d: T): string => JSON.stringify(d, null, indent).replace(/\n/g, eol) + (finalNewline ? eol : '');
  if (serialize(data) !== text) {
    throw new ActionableError({
      goal: 'Add a glossary entry to a registry',
      problem: `${file} is not in the canonical JSON layout, so rewriting it would change records this write does not touch`,
      location: 'lib/linkTargets/fileOps.ts readJsonFile',
      nextSteps: ['Reformat the file in its own change first (same content, canonical layout)', 'Then repeat the save'],
    });
  }
  return { data, version: sha256Hex(text), serialize };
}
