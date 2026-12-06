// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1426 (t/1423): the get-document-evidence handler returns the lib module's result over the local data root,
// refuses a bad doc id before touching the filesystem, and lets a real I/O error reach the caller.

vi.mock('../ipc/trustedHandle.js', () => import('./trustedPassThrough.js'));
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  dataRoot: '',
}));

vi.mock('electron', () => ({
  ipcMain: { handle: (ch: string, fn: (...a: unknown[]) => unknown) => { h.handlers.set(ch, fn); } },
}));
vi.mock('../fileIO.js', () => ({
  getDataRootPath: () => h.dataRoot,
  discoverSources: vi.fn(), loadSummary: vi.fn(), loadSnapshot: vi.fn(), resolveSourceDocument: vi.fn(),
  resolveDuplicateOfHop: vi.fn(), loadDataConfig: vi.fn(), PROJECT_ROOT: '/unused',
}));

import { registerSourceHandlers } from '../ipc/sourceHandlers.js';
import { getDocumentEvidence, clearEvidenceCache } from '../../../../lib/claims/documentEvidence.js';
import { createLocalEvidenceReader } from '../localEvidenceReader.js';

function call(docId: unknown, opts?: { includeRejected?: boolean }): Promise<unknown> {
  const fn = h.handlers.get('get-document-evidence');
  if (!fn) throw new Error('get-document-evidence not registered');
  return Promise.resolve(fn({}, docId, opts));
}

beforeEach(() => {
  h.dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 't1426-handler-'));
  h.handlers.clear();
  clearEvidenceCache();
  registerSourceHandlers();
});
afterEach(() => { fs.rmSync(h.dataRoot, { recursive: true, force: true }); });

describe('get-document-evidence (t/1426)', () => {
  it('returns exactly what the lib read layer returns for the same data root', async () => {
    const expected = await getDocumentEvidence('doc-a', createLocalEvidenceReader(h.dataRoot), { warn: () => undefined });
    const actual = await call('doc-a');
    expect(actual).toEqual(expected);
    expect(actual).toMatchObject({ docId: 'doc-a', format: 'legacy', items: [] });
  });

  it('refuses a bad doc id before any filesystem access', async () => {
    const spy = vi.spyOn(fs.promises, 'readFile');
    const existsSpy = vi.spyOn(fs, 'existsSync');
    for (const bad of ['../etc/passwd', 'a/b', 'a\b', '', '.', '..', 'a b', 42, null, undefined, { x: 1 }]) {
      await expect(call(bad)).rejects.toThrow(/Not a valid document id/);
    }
    expect(spy).not.toHaveBeenCalled();
    expect(existsSpy).not.toHaveBeenCalled();
    spy.mockRestore(); existsSpy.mockRestore();
  });

  it('a real I/O error reaches the caller instead of falling back', async () => {
    // current.json is a directory: existsSync is true, readFile fails with EISDIR (not ENOENT).
    fs.mkdirSync(path.join(h.dataRoot, 'claims', 'v2', 'doc-b', 'current.json'), { recursive: true });
    await expect(call('doc-b')).rejects.toThrow();
  });
});
