// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import fs from 'fs/promises';
import path from 'path';
import { getDataRoot, resolveDataPath, STORAGE_MODE } from '../config.js';
import { packReadPath } from '../../../../lib/topic/packFiles.js';
import { log } from '../logger.js';
import { ActionableError } from '../../../../lib/debate/errors.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { getBackend } from './fileIO.js';
import { BASE_BRANCH_REF } from './baseBranchRef.js';

async function readLargeFile(relPath: string, absPath: string): Promise<Buffer> {
  try {
    // Raw fs bypasses the storage backend; 63 MB embeddings.json exceeds the
    // GitHub Contents API 1 MB limit so the backend cannot serve it directly.
    // t/3188: the real path is checked too, so a link in a pack made elsewhere can't lead outside it or into .git.
    const real = await packReadPath(getDataRoot(), path.relative(getDataRoot(), absPath).split(path.sep).join('/'));
    if (real === null) throw Object.assign(new Error(`ENOENT: no such file, ${absPath}`), { code: 'ENOENT' });
    return await fs.readFile(real);
  } catch (err: unknown) {
    const isEnoent = (err as NodeJS.ErrnoException).code === 'ENOENT';
    getGlobalRecorder()?.record({
      type: 'data_read_empty',
      component: 'read-data-file',
      level: 'error',
      message: `readDataFile: ${isEnoent ? 'missing' : 'read error'}: ${relPath}`,
      data: { relPath, absPath, error: String(err) },
    });
    if (err instanceof ActionableError) throw err; // a refused path keeps its own code and next steps
    throw new ActionableError({
      goal: `Read data file: ${relPath}`,
      problem: isEnoent
        ? `File not found: ${absPath}`
        : `Read failed: ${String(err)}`,
      location: `storage/readDataFile → readDataFile(${relPath})`,
      nextSteps: [
        'Verify the file exists in the data root',
        'Check AI_TRIAD_DATA_ROOT points to the correct data directory',
      ],
    });
  }
}

async function readBackedFile(relPath: string, absPath: string, ref: string | undefined): Promise<Buffer> {
  const result = ref ? await getBackend().readBinaryFile(absPath, { ref }) : await getBackend().readBinaryFile(absPath);
  if (result === null) {
    getGlobalRecorder()?.record({
      type: 'data_read_empty',
      component: 'read-data-file',
      level: 'error',
      message: `readDataFile: missing: ${relPath}`,
      data: { relPath, absPath },
    });
    throw new ActionableError({
      goal: `Read data file: ${relPath}`,
      problem: `File not found: ${absPath}`,
      location: `storage/readDataFile → readDataFile(${relPath})`,
      nextSteps: [
        'Verify the file exists in the data root',
        'Check AI_TRIAD_DATA_ROOT points to the correct data directory',
      ],
    });
  }
  return result;
}

/**
 * Sole sanctioned reader for data-root files. Resolves relPath via
 * resolveDataPath() internally — callers pass a relative path, never absolute.
 *
 * Guard: absent or empty files always throw ActionableError and emit a
 * data_read_empty FR event — never silently return empty. opts.validate? runs
 * after the read; a throw from the validator triggers the same loud path.
 * Empty/missing alone would not catch a stale/short file — that was t/3085;
 * callers of size-sensitive data (e.g. embeddings) pass `validate` to assert
 * shape/count.
 */
export async function readDataFile(
  relPath: string,
  opts?: { largeFile?: true; validate?: (buf: Buffer) => void; ref?: string },
): Promise<Buffer> {
  const absPath = resolveDataPath(relPath);
  const buf = opts?.largeFile ? await readLargeFile(relPath, absPath) : await readBackedFile(relPath, absPath, opts?.ref);

  if (buf.length === 0) {
    getGlobalRecorder()?.record({
      type: 'data_read_empty',
      component: 'read-data-file',
      level: 'error',
      message: `readDataFile: empty buffer: ${relPath}`,
      data: { relPath, absPath },
    });
    throw new ActionableError({
      goal: `Read data file: ${relPath}`,
      problem: `File read returned empty buffer: ${absPath}`,
      location: `storage/readDataFile → readDataFile(${relPath})`,
      nextSteps: [
        'Verify the file is non-empty in the data root',
        'Check that the data precomputation step completed successfully',
      ],
    });
  }

  if (opts?.validate) {
    try {
      opts.validate(buf);
    } catch (err: unknown) {
      getGlobalRecorder()?.record({
        type: 'data_read_empty',
        component: 'read-data-file',
        level: 'error',
        message: `readDataFile: validation failed: ${relPath}`,
        data: { relPath, absPath, error: String(err) },
      });
      throw new ActionableError({
        goal: `Read data file: ${relPath}`,
        problem: `File content failed validation: ${String(err)}`,
        location: `storage/readDataFile → readDataFile(${relPath})`,
        nextSteps: [
          'Verify the file was generated by the expected precomputation step',
          'Check for a stale or truncated file (t/3085)',
        ],
      });
    }
  }

  return buf;
}

// ── t/2941: the large data files (embeddings, entity vectors) come from the same store and ref as the taxonomy ──

/** GitHub's raw contents request stops at 100 MB; warn while there is still room. */
const LARGE_FILE_WARN_BYTES = 90 * 1024 * 1024;

export interface LargeDataFile {
  buf: Buffer;
  /** `repo`: the store the taxonomy is served from (in filesystem mode, the data root). `share`: the data root's own copy on a github-api process, after the repo read failed. */
  source: 'repo' | 'share';
  /** Why the repo read failed; set only with `source: 'share'`. */
  cause?: string;
}

/**
 * Read one large data file. On a github-api process it is read through the storage backend at the base branch. If that read fails (null, empty or a throw: the backend
 * returns null for a failed read as well as for a missing file), the data root's copy is served ONLY when `allowShareFallback` is true, with a WARN; otherwise it throws.
 * The caller passes true only for a derived topic list: with an explicit `SITE_TOPICS` the mount may hold another topic's file. In filesystem mode this is today's read.
 */
export async function readLargeDataFile(relPath: string, opts: { allowShareFallback: boolean }): Promise<LargeDataFile> {
  if (STORAGE_MODE !== 'github-api') return { buf: await readDataFile(relPath, { largeFile: true }), source: 'repo' };
  let cause: string;
  try {
    const buf = await getBackend().readBinaryFile(resolveDataPath(relPath), { ref: BASE_BRANCH_REF });
    if (buf !== null && buf.length > 0) {
      warnIfNearLimit(relPath, buf.length);
      return { buf, source: 'repo' };
    }
    cause = buf === null ? 'the backend returned nothing (missing, or the request failed)' : 'the backend returned an empty file';
  } catch (err) {
    /* telemetry — silent by design: the cause is recorded and WARNed once below, with the empty and null answers */
    cause = String(err).slice(0, 300);
  }
  getGlobalRecorder()?.record({
    type: 'data_read_empty', component: 'read-data-file', level: opts.allowShareFallback ? 'warn' : 'error',
    message: `readLargeDataFile: repo read failed: ${relPath}`, data: { relPath, cause, shareFallback: opts.allowShareFallback },
  });
  if (!opts.allowShareFallback) {
    throw new ActionableError({
      goal: `Read data file: ${relPath}`,
      problem: `The repository read failed (${cause}) and the data root's copy is not used with an explicit topic list`,
      location: `storage/readDataFile → readLargeDataFile(${relPath})`,
      nextSteps: ['Check the data repository holds the file on its base branch', 'Check GitHub API status and the app credentials', 'Retry once the repository is readable'],
    });
  }
  const buf = await readDataFile(relPath, { largeFile: true });
  log.storage.warn({ relPath, bytes: buf.length, cause, fallback: 'share' }, 'readLargeDataFile: repo read failed; serving the data root copy, which may be older than the taxonomy (t/2941)');
  return { buf, source: 'share', cause };
}

function warnIfNearLimit(relPath: string, bytes: number): void {
  if (bytes <= LARGE_FILE_WARN_BYTES) return;
  log.storage.warn({ relPath, bytes, limitBytes: 100 * 1024 * 1024 }, 'readLargeDataFile: the file is near the 100 MB limit of the raw contents request');
}
