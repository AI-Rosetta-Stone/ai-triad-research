// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node

/**
 * t/2875 step 8: a default topic that names a repo and is `derived: optional` is ready when the files its manifest names are readable through the process backend,
 * with no AI sentinel. With no argument, or `derived: required`, the check is the AI one: its exact reads are pinned here.
 */

import { describe, it, expect, afterEach, vi } from 'vitest';

vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: () => undefined }), redactRecord: (r: unknown) => r }));

import os from 'node:os';
import path from 'path';
import { validateDataRoot, setBackend, getTaxonomyDir } from '../storage/fileIO.js';
import { resolveDataPath, getDataRoot } from '../config.js';
import { BASE_BRANCH_REF } from '../storage/baseBranchRef.js';
import type { StorageBackend } from '../storage/storageBackend.js';
import { FilesystemBackend } from '../storage/filesystemBackend.js';

process.env.VALIDATE_DATA_ROOT_RETRY_DELAY_MS = '0';
process.env.DATA_ROOT_MOUNT_WAIT_MS = '0';
process.env.DATA_ROOT_MOUNT_RETRY_DELAY_MS = '0';

const calls: string[] = [];
const rel = (p: string): string => path.relative(getDataRoot(), p).split(path.sep).join('/');

function github(present: (file: string) => string | null = () => '{}'): StorageBackend {
  return {
    listDirectory: async () => [],
    listDirectoryStrict: async (dir: string, opts?: { ref?: string }) => { calls.push(`list ${rel(dir)} ${String(opts?.ref === BASE_BRANCH_REF)}`); return ['f.json']; },
    readFileStrict: async (file: string) => { calls.push(`read ${rel(file)}`); return present(rel(file)); },
    readFile: async () => { throw new Error('a github-api sentinel is read through readFileStrict'); },
  } as unknown as StorageBackend;
}

const PACK = { taxonomyDir: 'taxonomy/data', requiredFiles: ['topic.json', 'taxonomy/data/steward-camp.json', 'taxonomy/data/situations.json'], derived: 'optional' as const };

describe('validateDataRoot with a default topic readiness context (t/2875 step 8)', () => {
  afterEach(() => { calls.length = 0; setBackend(new FilesystemBackend({ root: os.tmpdir() })); });

  it('PIN: with no argument and with derived required, the reads are exactly the AI check, in order', async () => {
    const tax = rel(getTaxonomyDir());
    const expected = [
      `list ${rel(resolveDataPath('taxonomy'))} true`, `list ${rel(resolveDataPath('dictionary'))} true`,
      `read ${tax}/entities.json`, `read ${tax}/organizations.json`, `read ${tax}/organization_edges.json`,
    ];
    setBackend(github());
    await validateDataRoot();
    expect(calls).toEqual(expected);
    calls.length = 0;
    await validateDataRoot({ ...PACK, derived: 'required' });
    expect(calls).toEqual(expected);
  });

  it('derived optional: a pack with no AI sentinel is ready, from exactly the files its manifest names', async () => {
    setBackend(github((f) => (PACK.requiredFiles.includes(f) ? '{"a":1}' : null)));
    await expect(validateDataRoot(PACK)).resolves.toBeUndefined();
    expect(calls).toEqual(PACK.requiredFiles.map((f) => `read ${f}`));
  });

  it('derived optional: a missing or blank manifest file fails, naming it', async () => {
    for (const body of [null, '  ']) {
      setBackend(github((f) => (f.endsWith('steward-camp.json') ? body : '{}')));
      await expect(validateDataRoot(PACK)).rejects.toMatchObject({ message: expect.stringMatching(/steward-camp\.json.*manifest.*missing or empty/) });
    }
  });

  it('derived optional: a read error is not-ready-yet, then passes once the read succeeds', async () => {
    process.env.DATA_ROOT_MOUNT_WAIT_MS = '1000';
    let reads = 0;
    try {
      setBackend(github(() => { if (++reads === 1) throw new Error('circuit open'); return '{}'; }));
      await expect(validateDataRoot(PACK)).resolves.toBeUndefined();
    } finally { process.env.DATA_ROOT_MOUNT_WAIT_MS = '0'; }
  });

  it('derived optional: an empty file list or a path that is not plain relative is refused before any read', async () => {
    setBackend(github());
    await expect(validateDataRoot({ ...PACK, requiredFiles: [] })).rejects.toMatchObject({ message: expect.stringContaining('nothing would be checked') });
    await expect(validateDataRoot({ ...PACK, requiredFiles: ['../topic.json'] })).rejects.toMatchObject({ message: expect.stringContaining('plain relative path') });
    expect(calls).toEqual([]);
  });
});
