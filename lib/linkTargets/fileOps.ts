// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// File primitives for the registry writers (t/1620): one lock file, atomic writes, and a JSON
// read that refuses a file it could not write back byte for byte.

import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { ActionableError } from '../debate/errors.js';
import { readText, writeText } from './linkFiles.js';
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
  // The nonce identifies THIS holder: only the holder's own lock is released, and a takeover can tell whose lock it removed.
  const mine = `${process.pid} ${randomBytes(8).toString('hex')} ${new Date().toISOString()}\n`;
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  while (!tryCreateLock(lockFile, mine)) {
    const retryNow = takeOverIfStale(lockFile, staleMs);
    // Checked on every pass, so no state of the lock path can keep the loop going past the wait (t/3331).
    if (Date.now() >= deadline) {
      throw new ActionableError({
        goal: 'Add a glossary entry to a registry',
        problem: `Another write holds the registry lock (${lockFile}) and did not release it within ${waitMs} ms`,
        location: 'lib/linkTargets/fileOps.ts withLock',
        nextSteps: ['Try the save again in a moment', 'If no other save is running, delete the stale lock file'],
      });
    }
    if (!retryNow) await sleep(25);
  }
  try {
    return await fn();
  } finally {
    releaseIfMine(lockFile, mine);
  }
}

/** A file system without hard links answers with one of these (exFAT on Windows says EISDIR). */
const NO_HARD_LINKS = ['EPERM', 'ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EISDIR'];

const errorCode = (e: unknown): string => (e as NodeJS.ErrnoException).code ?? '';

/**
 * True when this call made the lock. A hard link is made only where nothing is there and never follows what is in the way:
 * writing the path directly would, on Windows, create the file a dead junction points at (t/3331).
 */
function tryCreateLock(lockFile: string, mine: string): boolean {
  const fresh = `${lockFile}.new.${process.pid}.${randomBytes(4).toString('hex')}`;
  fs.writeFileSync(fresh, mine, { flag: 'wx' });
  try {
    fs.linkSync(fresh, lockFile);
    return true;
  } catch (e) {
    if (errorCode(e) === 'EEXIST') return false;
    if (!NO_HARD_LINKS.includes(errorCode(e))) throw e;
    console.warn(`[linkTargets] WARN no hard link for the registry lock (${errorCode(e)}); writing it directly: ${lockFile}`);
    return tryWriteLock(lockFile, mine);
  } finally {
    try { fs.unlinkSync(fresh); } catch { /* nothing to clean */ }
  }
}

/** The fallback where there are no hard links. */
function tryWriteLock(lockFile: string, mine: string): boolean {
  try {
    fs.writeFileSync(lockFile, mine, { flag: 'wx' });
    return true;
  } catch (e) {
    // EISDIR: a folder in the lock's place.
    if (errorCode(e) === 'EEXIST' || errorCode(e) === 'EISDIR') return false;
    throw e;
  }
}

type LockRead = { released: false; text: string; ageMs: number } | { released: true };

function readLock(lockFile: string): LockRead {
  try {
    return { released: false, text: fs.readFileSync(lockFile, 'utf-8'), ageMs: Date.now() - fs.statSync(lockFile).mtimeMs };
  } catch {
    // Released only when nothing is there: a folder, or a link to nothing, named like the lock counts as held (t/3331).
    return lockPathIsEmpty(lockFile) ? { released: true } : { released: false, text: '', ageMs: 0 };
  }
}

/** True when nothing is at the path. A link to nothing is something. */
function lockPathIsEmpty(lockFile: string): boolean {
  try {
    return fs.lstatSync(lockFile, { throwIfNoEntry: false }) === undefined;
  } catch {
    return false; // cannot tell, so wait out the deadline
  }
}

/** Unlink the lock only when it is still ours: after a takeover it may belong to someone else. */
function releaseIfMine(lockFile: string, mine: string): void {
  const now = readLock(lockFile);
  if (!now.released && now.text === mine) {
    try { fs.unlinkSync(lockFile); } catch { /* already gone */ }
  }
}

/**
 * Remove a lock older than `staleMs`. Returns true when the caller should retry at once (the lock was released, or was
 * taken over). The lock is moved aside with a rename, which only ONE waiter can win (the source disappears); the moved file is
 * then checked to be the stale lock this waiter judged, and if it is not (a live lock replaced it in between), it is put back.
 */
function takeOverIfStale(lockFile: string, staleMs: number): boolean {
  const seen = readLock(lockFile);
  if (seen.released) return true;
  if (seen.ageMs <= staleMs) return false;
  const aside = `${lockFile}.stale.${process.pid}.${randomBytes(4).toString('hex')}`;
  try {
    fs.renameSync(lockFile, aside);
  } catch {
    return true; // another waiter took it over first
  }
  let moved: string | undefined;
  try { moved = fs.readFileSync(aside, 'utf-8'); } catch { moved = undefined; }
  if (moved === seen.text) {
    console.warn(`[linkTargets] WARN taking over a stale lock (${Math.round(seen.ageMs / 1000)} s old): ${lockFile}`);
    getGlobalRecorder()?.record({ type: 'system.error', component: 'linkTargets', level: 'warn', message: `stale lock taken over: ${lockFile}` });
  } else {
    try { fs.linkSync(aside, lockFile); } catch { /* a newer lock already exists; the live holder keeps writing and releases only its own */ }
  }
  try { fs.unlinkSync(aside); } catch { /* nothing to clean */ }
  return true;
}

/** The target file changed after it was read: another writer got in (the extraction CLIs write registry files without our lock). */
export const FILE_CHANGED_CODE = 'FILE_CHANGED';

/** (ActionableError resets its prototype, so a subclass would lose instanceof: callers test `code` through {@link isFileChanged}.) */
export function fileChangedError(file: string): ActionableError {
  return new ActionableError({
    goal: 'Write a registry file',
    problem: `${file} changed after this write read it, so it was not overwritten`,
    location: 'lib/linkTargets/fileOps.ts atomicWrite',
    nextSteps: ['Try the save again: it re-reads the file', 'If an extraction run is writing registry files, wait for it to finish'],
    code: FILE_CHANGED_CODE,
  });
}

export const isFileChanged = (e: unknown): boolean => e instanceof ActionableError && e.code === FILE_CHANGED_CODE;

/**
 * Write `text` to `file` through a temp file in the same directory and a rename, so a reader never sees a partial file.
 * With `expectedHash` the current file is re-hashed AFTER the temp file is written and BEFORE the rename, and a mismatch
 * throws a {@link fileChangedError} (the extraction CLIs write the registry files without our lock). The window between that
 * check and the rename remains: the OS gives no compare-and-swap for a rename, so this narrows the race, it does not close it.
 */
export function atomicWrite(file: string, text: string, opts: { expectedHash?: string; root?: string } = {}): void {
  writeText(file, text, opts.root, (from, to) => {
    if (opts.expectedHash !== undefined && sha256Hex(fs.readFileSync(to)) !== opts.expectedHash) throw fileChangedError(file);
    fs.renameSync(from, to);
  });
}

/** A parsed JSON file plus what is needed to write it back unchanged apart from the edit. */
export interface JsonFile<T> {
  data: T;
  /** The bytes as read (the file's own layout): what a rollback writes back. */
  text: string;
  /** sha256 of the bytes as read: the optimistic-concurrency token. */
  version: string;
  serialize(data: T): string;
}

/**
 * Read a JSON registry file. THROWS when serialising the parsed value with the file's own indent,
 * line ending and final newline would not reproduce the bytes: rewriting it would then change
 * records we never touched.
 */
export function readJsonFile<T>(file: string, root?: string): JsonFile<T> {
  const text = readText(file, root);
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
  return { data, text, version: sha256Hex(text), serialize };
}
