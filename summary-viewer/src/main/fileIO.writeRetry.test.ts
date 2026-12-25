// @vitest-environment node

// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3218: the write retry the migration preserves. The old writeJsonFileAtomic renamed via
// renameSyncWithRetry (lib/debate/persistence.ts): EPERM/EACCES — the Windows transient locks a rename can
// hit while another process holds the file — were retried; anything else failed fast. Security's condition on
// #8631 tightens the policy: retry only on EPERM/EACCES/EBUSY, about 1 s in total (7 retries at a fixed
// 100 ms), synchronous. The seam's write does a plain synchronous rename, so fileIO wraps it in the retry.
// These tests pin the contract through the seam's writePackFileSync, which is mocked here: transient errors
// are retried, other errors are not.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { guardedFs } from '../../../lib/electron-shared/__tests__/tempRootGuard';
import { BUILTIN_AI_CONTEXT } from '../../../lib/topic/index.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => os.tmpdir(), getAppPath: () => process.cwd() },
}));

// The seam's write is the one call under test: it succeeds by default, and each test queues the failure(s)
// it wants the retry loop to meet. fileIO.ts imports the same module, so this mock is what fileIO writes through.
vi.mock('../../../lib/topic/packFiles.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/topic/packFiles.js')>();
  return { ...actual, writePackFileSync: vi.fn() };
});

import { writePackFileSync } from '../../../lib/topic/packFiles.js';

const topic = BUILTIN_AI_CONTEXT;
const writeMock = vi.mocked(writePackFileSync);

const errno = (code: string, message: string): Error => Object.assign(new Error(message), { code });

let dataRoot: string;
let tfs: ReturnType<typeof guardedFs>;
let savedDataRoot: string | undefined;
let io: typeof import('./fileIO.js');

beforeAll(async () => {
  savedDataRoot = process.env.AI_TRIAD_DATA_ROOT;
  dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-retry-'));
  tfs = guardedFs(dataRoot);
  // Set the env before the import: fileIO resolves its data root at module scope, and the env var beats the
  // .aitriad.json data_root (lib/electron-shared/dataRootResolver.ts).
  process.env.AI_TRIAD_DATA_ROOT = dataRoot;
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  io = await import('./fileIO.js');
  // The taxonomy file addTaxonomyNode writes to must exist: the old code checked for it with fs.existsSync,
  // the migrated code asks the seam, and both answer "not found" for a missing file.
  const fileName = io.taxonomyFileForPov(topic, 'safetyist')!;
  tfs.mkdirSync(path.join(dataRoot, 'taxonomy', 'Origin'), { recursive: true });
  tfs.writeFileSync(path.join(dataRoot, 'taxonomy', 'Origin', fileName), '{"nodes":[]}');
  writeMock.mockImplementation(() => undefined);
});

afterAll(() => {
  tfs.rmSync(dataRoot, { recursive: true, force: true });
  vi.restoreAllMocks();
  if (savedDataRoot === undefined) delete process.env.AI_TRIAD_DATA_ROOT;
  else process.env.AI_TRIAD_DATA_ROOT = savedDataRoot;
});

describe("t/3218: the write retry matches Security's #8631 policy", () => {
  beforeEach(() => {
    // Call counts accumulate for the life of the file; each test counts its own attempts.
    writeMock.mockClear();
  });

  it('retries a transient EPERM and completes the write', () => {
    writeMock.mockImplementationOnce(() => {
      throw errno('EPERM', 'EPERM: another process holds the file');
    });
    const res = io.addTaxonomyNode(topic, { pov: 'safetyist', category: 'Beliefs', label: 'L', description: 'D' });
    expect(res.success).toBe(true);
    // One transient failure, then the retry: the write was attempted twice and the second attempt is the one
    // that "succeeded" (the mock's default implementation).
    expect(writeMock).toHaveBeenCalledTimes(2);
  });

  it('retries a transient EACCES and completes the write', () => {
    writeMock.mockImplementationOnce(() => {
      throw errno('EACCES', 'EACCES: permission denied');
    });
    const res = io.addTaxonomyNode(topic, { pov: 'safetyist', category: 'Beliefs', label: 'L', description: 'D' });
    expect(res.success).toBe(true);
    expect(writeMock).toHaveBeenCalledTimes(2);
  });

  it('retries a transient EBUSY and completes the write', () => {
    writeMock.mockImplementationOnce(() => {
      throw errno('EBUSY', 'EBUSY: resource busy or locked');
    });
    const res = io.addTaxonomyNode(topic, { pov: 'safetyist', category: 'Beliefs', label: 'L', description: 'D' });
    expect(res.success).toBe(true);
    expect(writeMock).toHaveBeenCalledTimes(2);
  });

  it('fails fast on an error that is not a transient Windows lock', () => {
    writeMock.mockImplementationOnce(() => {
      throw errno('ENOTCONN', 'the pack path was refused');
    });
    const res = io.addTaxonomyNode(topic, { pov: 'safetyist', category: 'Beliefs', label: 'L', description: 'D' });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/Write JSON file/);
    // No retry for a non-transient error: exactly one attempt, then the ActionableError surfaces.
    expect(writeMock).toHaveBeenCalledTimes(1);
  });
});
