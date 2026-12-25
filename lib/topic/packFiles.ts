// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The one safe path for a topic's files on disk (t/3187; Security t/2130#7 and #10, t/3144#17). A pack made by someone else
 * can hold links that point anywhere on the computer, so every read and write of a pack file goes through here. Node only,
 * synchronous and asynchronous (the desktop's main process reads synchronously).
 *
 *   read   the real path stays inside the pack and does not resolve into `.git`
 *   write  no link anywhere on the path from the pack root to the target; a temporary file, then a rename
 *
 * The lexical rule here (`assertSafeRelativePath`) is wider than the manifest's PACK_PATH: a data folder holds files whose names
 * are longer or dotted (claims runs, summaries). A path that comes FROM a manifest is still held to PACK_PATH by its caller.
 * A name from `listPackDir` may start with '-': never pass one alone as a child-process argument.
 * A local process that changes the folder between a check and the file operation is out of scope: it already has write access.
 */

import crypto from 'node:crypto'; // not { randomBytes }: the renderer reaches this file, and a named import stops the dev server's page (t/3370)
import fs from 'node:fs';
import path from 'node:path';
import { ActionableError } from '../debate/errors.js';
import { getGlobalRecorder } from '../flight-recorder/index.js';
import { hasReservedDeviceName } from './schema.js';

export const PACK_PATH_ESCAPES = 'pack_path_escapes';
export const PACK_PATH_FORBIDDEN = 'pack_path_forbidden';

function refuse(code: string, packPath: string, problem: string): never {
  throw new ActionableError({
    goal: 'Read or write a file of a topic',
    // Quoted and escaped: a refused path may hold newlines or other control characters.
    problem: `${JSON.stringify(packPath.slice(0, 200))} ${problem}`,
    location: 'lib/topic/packFiles.ts',
    nextSteps: ['Remove the link from the topic folder, or copy the file into it.', 'Check where the path comes from: it must stay inside the topic folder.'],
    code,
  });
}

/** A segment that is, or on Windows can reach, the repository's control files: `.git`, or its 8.3 short name. */
export const isGitSegment = (segment: string): boolean => /^(\.git|git~\d+)$/i.test(segment);
/** Control characters, and what Windows reads as a separator, a drive, a stream or a wildcard. */
const BAD_CHARACTERS = /[\u0000-\u001f\\:*?"<>|]/;

function badSegment(segment: string): boolean {
  // Windows drops a trailing dot or space, so 'a.' and 'a ' name the file 'a'. '.' and '..' end in a dot too.
  return segment === '' || /[. ]$/.test(segment) || isGitSegment(segment);
}

/** A relative, '/'-separated path that stays inside its folder as written. Returns its segments. */
export function assertSafeRelativePath(packPath: string): string[] {
  if (typeof packPath !== 'string' || packPath === '' || BAD_CHARACTERS.test(packPath)) refuse(PACK_PATH_FORBIDDEN, String(packPath), 'is not a relative file path inside the topic folder');
  const segments = packPath.split('/');
  if (segments.some(badSegment)) refuse(PACK_PATH_FORBIDDEN, packPath, 'has a segment that is empty, a dot segment, ends in a dot or space, or is .git');
  if (hasReservedDeviceName(packPath)) refuse(PACK_PATH_FORBIDDEN, packPath, 'has a Windows device name as a path segment');
  return segments;
}

/** What a file-system call found. "Nothing there" is a result a caller handles, not a failure; every other error is thrown. */
type Found<T> = { exists: true; value: T } | { exists: false };

const isMissing = (err: unknown): boolean => ['ENOENT', 'ENOTDIR'].includes((err as NodeJS.ErrnoException).code ?? '');

function findSync<T>(run: () => T): Found<T> {
  try { return { exists: true, value: run() }; } catch (err) {
    if (isMissing(err)) return { exists: false };
    throw err;
  }
}

async function find<T>(run: () => Promise<T>): Promise<Found<T>> {
  try { return { exists: true, value: await run() }; } catch (err) {
    if (isMissing(err)) return { exists: false };
    throw err;
  }
}

/** Refuses a resolved path outside the resolved root, or one that resolves into `.git`. */
function assertContained(rootReal: string, real: string, packPath: string): string {
  if (real === rootReal) return real;
  const prefix = rootReal.endsWith(path.sep) ? rootReal : rootReal + path.sep;
  if (!real.startsWith(prefix)) refuse(PACK_PATH_ESCAPES, packPath, 'resolves outside the topic folder (a symbolic link or junction)');
  if (real.slice(prefix.length).split(path.sep).some(isGitSegment)) refuse(PACK_PATH_FORBIDDEN, packPath, 'resolves into a .git directory (a symbolic link or junction)');
  return real;
}

// ── Reads ──

/** The real path to read, or null when nothing is there. */
export function packReadPathSync(root: string, packPath: string): string | null {
  const segments = assertSafeRelativePath(packPath);
  const real = findSync(() => fs.realpathSync.native(path.join(root, ...segments)));
  return real.exists ? assertContained(fs.realpathSync.native(root), real.value, packPath) : null;
}

export async function packReadPath(root: string, packPath: string): Promise<string | null> {
  const segments = assertSafeRelativePath(packPath);
  const real = await find(() => fs.promises.realpath(path.join(root, ...segments)));
  return real.exists ? assertContained(await fs.promises.realpath(root), real.value, packPath) : null;
}

export function readPackFileSync(root: string, packPath: string): Buffer | null {
  const file = packReadPathSync(root, packPath);
  return file === null ? null : fs.readFileSync(file);
}

export async function readPackFile(root: string, packPath: string): Promise<Buffer | null> {
  const file = await packReadPath(root, packPath);
  return file === null ? null : fs.promises.readFile(file);
}

const realRootSync = (root: string): string | null => {
  const real = findSync(() => fs.realpathSync.native(root));
  return real.exists ? real.value : null;
};
async function realRoot(root: string): Promise<string | null> {
  const real = await find(() => fs.promises.realpath(root));
  return real.exists ? real.value : null;
}

/** The pack folder itself, which only a listing may name (t/3291). */
const PACK_ROOT = '';

/**
 * The names in a directory of the pack, or null when it does not exist; an empty packPath lists the pack folder itself. Each name
 * is still read through this module (which refuses '.git').
 */
export function listPackDirSync(root: string, packPath: string): string[] | null {
  const dir = packPath === PACK_ROOT ? realRootSync(root) : packReadPathSync(root, packPath);
  return dir === null ? null : fs.readdirSync(dir);
}

export async function listPackDir(root: string, packPath: string): Promise<string[] | null> {
  const dir = packPath === PACK_ROOT ? await realRoot(root) : await packReadPath(root, packPath);
  return dir === null ? null : fs.promises.readdir(dir);
}

// ── Writes ──

/** A scanner or indexer holding the target briefly (Windows). Nothing else is retried (Security, #8631). */
const RETRYABLE_RENAME = new Set(['EPERM', 'EACCES', 'EBUSY']);
const RENAME_ATTEMPTS = 11;
const RENAME_WAIT_MS = 100; // about 1 s in total: the longer a retry waits, the older the link check before it

/**
 * A rename for writePackFileSync's `rename` that retries while the file is held. It blocks the thread for up to about 1 s, so a
 * host asks for it by name; the default stays a plain rename.
 */
export function renameWithRetrySync(from: string, to: string): void {
  for (let attempt = 1; ; attempt++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? '';
      if (!RETRYABLE_RENAME.has(code) || attempt >= RENAME_ATTEMPTS) throw err;
      getGlobalRecorder()?.record({
        type: 'io.retry', component: 'packFiles', level: 'warn',
        message: `rename failed (${code}), attempt ${attempt} of ${RENAME_ATTEMPTS}`, data: { to, code, attempt },
      });
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RENAME_WAIT_MS);
    }
  }
}

/** lstat reports a symbolic link and, on Windows, a junction as a link. */
function assertNotLink(stat: Found<fs.Stats>, packPath: string): void {
  if (stat.exists && stat.value.isSymbolicLink()) refuse(PACK_PATH_ESCAPES, packPath, 'has a link on its path, and nothing is written through a link');
}

const lstatSync = (file: string): Found<fs.Stats> => findSync(() => fs.lstatSync(file));
const lstat = (file: string): Promise<Found<fs.Stats>> => find(() => fs.promises.lstat(file));

/** Another write may make the folder between the check and the mkdir. What is there is then checked like any other. */
function rethrowUnlessThere(err: unknown): void {
  if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
}

/** The target of a write under the resolved root, its missing directories made, with no link anywhere on the way. */
function writeTargetSync(root: string, segments: readonly string[], packPath: string): string {
  let current = fs.realpathSync.native(root);
  segments.forEach((segment, i) => {
    current = path.join(current, segment);
    let stat = lstatSync(current);
    if (!stat.exists && i < segments.length - 1) {
      try { fs.mkdirSync(current); } catch (err) { rethrowUnlessThere(err); }
      stat = lstatSync(current);
    }
    assertNotLink(stat, packPath);
  });
  return current;
}

async function writeTarget(root: string, segments: readonly string[], packPath: string): Promise<string> {
  let current = await fs.promises.realpath(root);
  for (const [i, segment] of segments.entries()) {
    current = path.join(current, segment);
    let stat = await lstat(current);
    if (!stat.exists && i < segments.length - 1) {
      await fs.promises.mkdir(current).catch(rethrowUnlessThere);
      stat = await lstat(current);
    }
    assertNotLink(stat, packPath);
  }
  return current;
}

const temporaryName = (target: string): string => `${target}.${crypto.randomBytes(6).toString('hex')}.tmp`;

function asyncRename(packPath: string, moved: PromiseLike<unknown>): ActionableError {
  moved.then(undefined, () => { /* the move fails once the temporary file is gone; the error below is the report */ });
  return new ActionableError({
    goal: 'Write a file of a topic',
    problem: `writePackFileSync was given an asynchronous rename for ${JSON.stringify(packPath)}, so the file was not written`,
    location: 'lib/topic/packFiles.ts writePackFileSync',
    nextSteps: ['Pass a rename that finishes before it returns', 'Or call writePackFile, which awaits it'],
  });
}

/**
 * Writes through a temporary file and a rename: a reader never sees half a file, and a rename replaces a link instead of following it.
 *
 * `rename` replaces the plain rename, for a host that retries while the file is held. It must move `from` onto `to` or throw.
 * It runs after the last link check, so keep any retrying short: the longer it waits, the older that check is.
 */
export function writePackFileSync(root: string, packPath: string, data: string | Uint8Array, rename: (from: string, to: string) => void = fs.renameSync): void {
  const segments = assertSafeRelativePath(packPath);
  const temporary = temporaryName(writeTargetSync(root, segments, packPath));
  try {
    fs.writeFileSync(temporary, data, { flag: 'wx' });
    // Checked again right before the rename: the path may have changed while the data was written.
    const moved: unknown = rename(temporary, writeTargetSync(root, segments, packPath));
    // An async rename type-checks here, and the finally below would remove the file before it moved: refuse it instead.
    if (typeof (moved as PromiseLike<unknown> | undefined)?.then === 'function') throw asyncRename(packPath, moved as PromiseLike<unknown>);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

/** The asynchronous form of writePackFileSync, with the same `rename` rule. */
export async function writePackFile(root: string, packPath: string, data: string | Uint8Array, rename: (from: string, to: string) => void | Promise<void> = fs.promises.rename): Promise<void> {
  const segments = assertSafeRelativePath(packPath);
  const temporary = temporaryName(await writeTarget(root, segments, packPath));
  try {
    await fs.promises.writeFile(temporary, data, { flag: 'wx' });
    await rename(temporary, await writeTarget(root, segments, packPath));
  } finally {
    await fs.promises.rm(temporary, { force: true });
  }
}

/** Deletes a file of the pack; a file that is not there is not an error. A link on the path is refused, as for a write. */
export function removePackFileSync(root: string, packPath: string): void {
  const segments = assertSafeRelativePath(packPath);
  const rootReal = fs.realpathSync.native(root);
  let current = rootReal;
  for (const segment of segments) {
    current = path.join(current, segment);
    const stat = lstatSync(current);
    if (!stat.exists) return;
    assertNotLink(stat, packPath);
  }
  fs.rmSync(current, { force: true });
}

export async function removePackFile(root: string, packPath: string): Promise<void> {
  const segments = assertSafeRelativePath(packPath);
  let current = await fs.promises.realpath(root);
  for (const segment of segments) {
    current = path.join(current, segment);
    const stat = await lstat(current);
    if (!stat.exists) return;
    assertNotLink(stat, packPath);
  }
  await fs.promises.rm(current, { force: true });
}
