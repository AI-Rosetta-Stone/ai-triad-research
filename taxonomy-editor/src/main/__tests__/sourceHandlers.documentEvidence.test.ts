// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1426 (t/1423): the get-document-evidence handler returns the lib module's result over the local data root,
// refuses a bad doc id before touching the filesystem, and lets a real I/O error reach the caller.

vi.mock('../ipc/trustedHandle.js', () => import('./trustedPassThrough.js'));
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createHash } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { DocumentEvidence } from '../../../../lib/claims/documentEvidenceTypes.js';

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  dataRoot: '',
  sourcesRoot: null as string | null,
  record: vi.fn(),
}));

vi.mock('electron', () => ({
  ipcMain: { handle: (ch: string, fn: (...a: unknown[]) => unknown) => { h.handlers.set(ch, fn); } },
}));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({
  getGlobalRecorder: () => ({ record: h.record }),
}));
vi.mock('../fileIO.js', () => ({
  getDataRootPath: () => h.dataRoot,
  discoverSources: vi.fn(), loadSummary: vi.fn(), loadSnapshot: vi.fn(), resolveSourceDocument: vi.fn(),
  resolveDuplicateOfHop: vi.fn(), loadDataConfig: () => ({ sources_root: h.sourcesRoot ?? undefined }), PROJECT_ROOT: '/unused',
}));

import { registerSourceHandlers } from '../ipc/sourceHandlers.js';
import { getDocumentEvidence, clearEvidenceCache } from '../../../../lib/claims/documentEvidence.js';
import { createLocalEvidenceReader } from '../localEvidenceReader.js';
import { guardedFs } from '../../../../lib/electron-shared/__tests__/tempRootGuard.js';

function call(docId: unknown, opts?: { includeRejected?: boolean }): Promise<unknown> {
  const fn = h.handlers.get('get-document-evidence');
  if (!fn) throw new Error('get-document-evidence not registered');
  return Promise.resolve(fn({}, docId, opts));
}

function put(root: string, relPath: string, text: string): void {
  const file = path.join(root, ...relPath.split('/'));
  const tfs = guardedFs(root);
  tfs.mkdirSync(path.dirname(file), { recursive: true });
  tfs.writeFileSync(file, text);
}

/** A complete v2 run, except that canonical.txt is deliberately absent from the data root. */
function writeV2RunWithoutDataCanonical(docId: string): { runId: string; canonical: string } {
  const runId = 'run-1';
  const canonical = 'Source-only canonical text.';
  const runDir = `claims/v2/${docId}/runs/${runId}`;
  put(h.dataRoot, `claims/v2/${docId}/current.json`, JSON.stringify({ run_id: runId }));
  put(h.dataRoot, `${runDir}/manifest.json`, JSON.stringify({
    run_id: runId,
    canonical_sha256: createHash('sha256').update(canonical, 'utf8').digest('hex'),
    finished_at: '2026-12-21T00:00:00Z',
    aborted: null,
    checks: { passed: true },
    enrich_current: {},
    stance_shipped: false,
  }));
  put(h.dataRoot, `${runDir}/claims.jsonl`, `${JSON.stringify({
    claim_id: `${docId}#1`,
    proposition: 'Source claim',
    status: 'accepted',
    evidence: [{ segment_id: 'seg-1', start: 0, end: 6, text_sha256: 'span-hash' }],
  })}\n`);
  put(h.dataRoot, `summaries/${docId}.json`, JSON.stringify({ factual_claims: [{ claim: 'Legacy fallback' }] }));
  return { runId, canonical };
}

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  h.dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 't1426-handler-'));
  h.sourcesRoot = null;
  h.record.mockClear();
  h.handlers.clear();
  clearEvidenceCache();
  registerSourceHandlers();
});
afterEach(() => {
  fs.rmSync(h.dataRoot, { recursive: true, force: true });
  if (h.sourcesRoot) guardedFs(h.sourcesRoot).rmSync(h.sourcesRoot, { recursive: true, force: true });
  vi.restoreAllMocks();
});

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

  it('reads canonical.txt from the sources root when the data copy is absent (t/2677)', async () => {
    h.sourcesRoot = fs.mkdtempSync(path.join(os.tmpdir(), 't2677-sources-'));
    const { runId, canonical } = writeV2RunWithoutDataCanonical('doc-sources');
    put(h.sourcesRoot, 'doc-sources/derived/run-1/canonical.txt', canonical);

    const actual = await call('doc-sources') as DocumentEvidence;

    expect(actual).toMatchObject({ docId: 'doc-sources', format: 'claims', runId });
    expect(actual.items[0]?.spans[0]?.text).toBe('Source');
    expect(h.record).not.toHaveBeenCalled();
  });

  it('without a sources root, serves legacy and records both fallback WARNs (t/2677)', async () => {
    writeV2RunWithoutDataCanonical('doc-legacy');

    const actual = await call('doc-legacy') as DocumentEvidence;

    expect(actual).toMatchObject({ docId: 'doc-legacy', format: 'legacy', fallback: { reason: 'unreadable_v2' } });
    expect(actual.items.map((item) => item.text)).toEqual(['Legacy fallback']);
    expect(h.record).toHaveBeenCalledWith(expect.objectContaining({
      type: 'system.error', component: 'document-evidence', level: 'warn',
      message: expect.stringMatching(/no sources root configured.*legacy data path/),
    }));
    expect(h.record).toHaveBeenCalledWith(expect.objectContaining({
      type: 'system.error', component: 'document-evidence', level: 'warn',
      message: expect.stringMatching(/v2 not used \(unreadable_v2\).*serving the old format/),
    }));
  });
});
