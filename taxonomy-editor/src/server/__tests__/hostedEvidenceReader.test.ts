// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/1428: the hosted reader for the document-evidence read layer (EvidenceReader.readText from t/1423#4):
 * null when absent, a throw on an I/O error, base-branch pinned, current.json read strictly, path-confined.
 * Storage fakes only, plus one run over the real FilesystemBackend in an mkdtemp data root.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { StorageBackend } from '../storage/storageBackend.js';
import { createHostedEvidenceReader } from '../storage/hostedEvidenceReader.js';
import { createPointerCache } from '../storage/pointerCache.js';
import { configureSourcesReader, getSourcesReader } from '../storage/hostedEvidenceReader.js';
import { log } from '../logger.js';
import type { SourcesRepoReader } from '../storage/sourcesRepoReader.js';
import { createHash } from 'crypto';
import { getDocumentEvidence } from '../../../../lib/claims/documentEvidence.js';

vi.mock('../logger.js', async (orig) => {
  const real = await orig<typeof import('../logger.js')>();
  return { ...real, log: { ...real.log, server: { ...real.log.server, warn: vi.fn() } } };
});

type Fake = StorageBackend & { readFile: ReturnType<typeof vi.fn>; fileExists: ReturnType<typeof vi.fn>; readFileStrict?: ReturnType<typeof vi.fn> };

function fakeBackend(files: Record<string, string>, opts: { strict?: boolean; hide?: Set<string>; failRead?: Error } = {}): Fake {
  const key = (p: string) => p.split('\\').join('/').replace(/^.*?(claims\/v2\/|summaries\/)/, '$1');
  const b: Partial<Fake> = {
    readFile: vi.fn(async (p: string) => {
      if (opts.failRead) throw opts.failRead;
      return opts.hide?.has(key(p)) ? null : (files[key(p)] ?? null);
    }),
    fileExists: vi.fn(async (p: string) => key(p) in files),
  };
  if (opts.strict) b.readFileStrict = vi.fn(async (p: string) => files[key(p)] ?? null);
  return b as Fake;
}

const reader = (b: StorageBackend) => createHostedEvidenceReader(() => b, { pointerCache: createPointerCache() }); // a private cache per reader: no state shared between tests

describe('hostedEvidenceReader.readText (t/1428)', () => {
  it('returns the text of a present file, pinned to the base branch (not a session branch)', async () => {
    const b = fakeBackend({ 'claims/v2/doc-1/runs/r1/manifest.json': '{"a":1}' });
    expect(await reader(b).readText('claims/v2/doc-1/runs/r1/manifest.json')).toBe('{"a":1}');
    expect(b.readFile).toHaveBeenCalledWith(expect.stringContaining('claims'), expect.objectContaining({ ref: 'main' }));
  });

  it('returns null for a file that does not exist (no v2 store for the document)', async () => {
    const b = fakeBackend({});
    expect(await reader(b).readText('claims/v2/doc-1/runs/r1/manifest.json')).toBeNull();
    expect(await reader(b).readText('summaries/doc-1.json')).toBeNull();
  });

  it('a backend I/O error is thrown, not turned into null', async () => {
    const b = fakeBackend({}, { failRead: new Error('socket hang up') });
    await expect(reader(b).readText('claims/v2/doc-1/runs/r1/claims.jsonl')).rejects.toThrow('socket hang up');
  });

  it('a read that returns null for a file the backend lists is a transient failure, not an absence (the silent legacy fallback)', async () => {
    const b = fakeBackend({ 'summaries/doc-1.json': '{}' }, { hide: new Set(['summaries/doc-1.json']) });
    const err = await reader(b).readText('summaries/doc-1.json').catch(e => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).toMatchObject({ kind: 'transient' });
  });

  it('current.json uses readFileStrict when the backend has it: absent is null, a transient throw propagates', async () => {
    const b = fakeBackend({ 'claims/v2/doc-1/current.json': '{"run_id":"r1"}' }, { strict: true });
    expect(await reader(b).readText('claims/v2/doc-1/current.json')).toBe('{"run_id":"r1"}');
    expect(await reader(b).readText('claims/v2/doc-2/current.json')).toBeNull();
    expect(b.readFileStrict).toHaveBeenCalledTimes(2);
    expect(b.readFile).not.toHaveBeenCalled(); // never the lossy read for the pointer
    b.readFileStrict!.mockRejectedValueOnce(Object.assign(new Error('circuit open'), { kind: 'transient' }));
    await expect(reader(b).readText('claims/v2/doc-1/current.json')).rejects.toMatchObject({ kind: 'transient' });
  });

  it('only a pointer file takes the strict path; other claims files use the cached read', async () => {
    const b = fakeBackend({ 'claims/v2/doc-1/runs/r1/claims.jsonl': 'x' }, { strict: true });
    expect(await reader(b).readText('claims/v2/doc-1/runs/r1/claims.jsonl')).toBe('x');
    expect(b.readFileStrict).not.toHaveBeenCalled();
  });

  it.each([
    '', '/etc/passwd', 'claims/v2/../../secrets', 'claims/v2/doc/../x', 'claims\v2\doc\current.json', 'claims/v2//current.json',
    'users/alice/debates/x.json', 'taxonomy/Origin/x.json', 'claims/v2x/doc/current.json', 'claims/v2/doc/cur rent.json',
  ])('refuses %j without touching the backend', async (p) => {
    const b = fakeBackend({});
    await expect(reader(b).readText(p)).rejects.toThrow();
    expect(b.readFile).not.toHaveBeenCalled();
    expect(b.fileExists).not.toHaveBeenCalled();
  });
});

describe('hostedEvidenceReader over the real FilesystemBackend (t/1428)', () => {
  let dataRoot: string;
  beforeEach(() => {
    dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 't1428-evidence-'));
    fs.mkdirSync(path.join(dataRoot, 'claims', 'v2', 'doc-1'), { recursive: true });
    fs.writeFileSync(path.join(dataRoot, 'claims', 'v2', 'doc-1', 'current.json'), '{"run_id":"r1"}');
    process.env.AI_TRIAD_DATA_ROOT = dataRoot;
  });
  afterEach(() => { fs.rmSync(dataRoot, { recursive: true, force: true }); delete process.env.AI_TRIAD_DATA_ROOT; });

  it('reads a present file and returns null for an absent one', async () => {
    const r = createHostedEvidenceReader(undefined, { pointerCache: createPointerCache() });
    expect(await r.readText('claims/v2/doc-1/current.json')).toBe('{"run_id":"r1"}');
    expect(await r.readText('claims/v2/doc-9/current.json')).toBeNull();
  });
});

describe('hostedEvidenceReader pointer cache (t/1774)', () => {
  const PTR = 'claims/v2/doc-1/current.json';
  let dataRoot: string;
  beforeEach(() => { dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 't1774-')); process.env.AI_TRIAD_DATA_ROOT = dataRoot; });
  afterEach(() => { fs.rmSync(dataRoot, { recursive: true, force: true }); delete process.env.AI_TRIAD_DATA_ROOT; });

  it('a second current.json read within the TTL does not touch the backend; other files are unaffected', async () => {
    const b = fakeBackend({ [PTR]: '{"run_id":"r1"}' }, { strict: true });
    const r = createHostedEvidenceReader(() => b, { pointerCache: createPointerCache() });
    expect(await r.readText(PTR)).toBe('{"run_id":"r1"}');
    expect(await r.readText(PTR)).toBe('{"run_id":"r1"}');
    expect(b.readFileStrict).toHaveBeenCalledTimes(1);
  });

  it('is shared by readers built separately when they share the cache (the route builds a reader per request)', async () => {
    const b = fakeBackend({ [PTR]: '{"run_id":"r1"}' }, { strict: true });
    const cache = createPointerCache();
    await createHostedEvidenceReader(() => b, { pointerCache: cache }).readText(PTR);
    await createHostedEvidenceReader(() => b, { pointerCache: cache }).readText(PTR);
    expect(b.readFileStrict).toHaveBeenCalledTimes(1);
  });

  it('an absent pointer and a transient failure are not cached', async () => {
    const files: Record<string, string> = {};
    const b = fakeBackend(files, { strict: true });
    const r = createHostedEvidenceReader(() => b, { pointerCache: createPointerCache() });
    expect(await r.readText(PTR)).toBeNull();
    files[PTR] = '{"run_id":"r2"}';
    expect(await r.readText(PTR)).toBe('{"run_id":"r2"}'); // the null was not remembered
    b.readFileStrict!.mockRejectedValueOnce(Object.assign(new Error('503'), { kind: 'transient' }));
    const r2 = createHostedEvidenceReader(() => b, { pointerCache: createPointerCache() });
    await expect(r2.readText(PTR)).rejects.toMatchObject({ kind: 'transient' });
    expect(await r2.readText(PTR)).toBe('{"run_id":"r2"}');
  });
});

describe('hostedEvidenceReader canonical.txt from the sources repo (t/2042)', () => {
  const CANON = 'claims/v2/doc-1/runs/run-1/canonical.txt';
  let dataRoot: string;
  beforeEach(() => { dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 't2042-')); process.env.AI_TRIAD_DATA_ROOT = dataRoot; });
  afterEach(() => { fs.rmSync(dataRoot, { recursive: true, force: true }); delete process.env.AI_TRIAD_DATA_ROOT; });

  const fakeSources = (readCanonical: (d: string, r: string) => Promise<string | null>): SourcesRepoReader & { fallbacks: string[] } => {
    const fallbacks: string[] = [];
    return {
      readCanonical: vi.fn(readCanonical), recordFallback: (d: string) => { fallbacks.push(d); }, fallbacks,
      stats: () => ({ configured: true, reads: 0, cacheHits: 0, fallbacksToLegacy: fallbacks.length, failures: 0, circuitOpen: false, rateLimitRemaining: null }),
    };
  };
  const mk = (b: StorageBackend, sources: SourcesRepoReader | null) => createHostedEvidenceReader(() => b, { pointerCache: createPointerCache(), sources });

  it('boot: configureSourcesReader(null) WARNs that SOURCES_* is unset and keeps the legacy-only path; a reader does not WARN', () => {
    const warn = log.server.warn as unknown as ReturnType<typeof vi.fn>;
    warn.mockClear();
    configureSourcesReader(null);
    expect(getSourcesReader()).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][1])).toContain('SOURCES_* is not configured');
    warn.mockClear();
    const s = fakeSources(async () => 'x');
    configureSourcesReader(s);
    expect(getSourcesReader()).toBe(s);
    expect(warn).not.toHaveBeenCalled();
    configureSourcesReader(null); // leave the module as the other tests expect it
  });

  it('serves canonical.txt from sources when it is there, without touching the data backend for it', async () => {
    const b = fakeBackend({ [CANON]: 'LEGACY' }, { strict: true });
    const s = fakeSources(async () => 'FROM SOURCES');
    expect(await mk(b, s).readText(CANON)).toBe('FROM SOURCES');
    expect(s.readCanonical).toHaveBeenCalledWith('doc-1', 'run-1');
    expect(b.readFile).not.toHaveBeenCalled();
  });

  it('falls back to the legacy data path only on a real null (404), and records the fallback', async () => {
    const b = fakeBackend({ [CANON]: 'LEGACY' }, { strict: true });
    const s = fakeSources(async () => null);
    expect(await mk(b, s).readText(CANON)).toBe('LEGACY');
    expect(s.fallbacks).toEqual(['doc-1']);
  });

  it('an outage in the sources arm is thrown as transient and never becomes a legacy read', async () => {
    const b = fakeBackend({ [CANON]: 'LEGACY' }, { strict: true });
    const s = fakeSources(async () => { throw Object.assign(new Error('403'), { kind: 'transient' }); });
    await expect(mk(b, s).readText(CANON)).rejects.toMatchObject({ kind: 'transient' });
    expect(b.readFile).not.toHaveBeenCalled();
  });

  it('with no sources reader (SOURCES_* unset) the path is exactly the legacy read', async () => {
    const b = fakeBackend({ [CANON]: 'LEGACY' }, { strict: true });
    expect(await mk(b, null).readText(CANON)).toBe('LEGACY');
  });

  it('only canonical.txt goes to sources: manifest, claims and the pointer stay on the data repo', async () => {
    const b = fakeBackend({ 'claims/v2/doc-1/runs/run-1/manifest.json': '{}', 'claims/v2/doc-1/runs/run-1/claims.jsonl': 'c', 'claims/v2/doc-1/current.json': '{"run_id":"run-1"}' }, { strict: true });
    const s = fakeSources(async () => 'X');
    const r = mk(b, s);
    await r.readText('claims/v2/doc-1/runs/run-1/manifest.json');
    await r.readText('claims/v2/doc-1/runs/run-1/claims.jsonl');
    await r.readText('claims/v2/doc-1/current.json');
    expect(s.readCanonical).not.toHaveBeenCalled();
  });

  it('a path that only looks like canonical.txt (extra segments, other name) is not routed to sources', async () => {
    const b = fakeBackend({ 'claims/v2/doc-1/runs/run-1/enrich/canonical.txt': 'e', 'claims/v2/doc-1/runs/run-1/canonical.txt.bak': 'b' }, { strict: true });
    const s = fakeSources(async () => 'X');
    const r = mk(b, s);
    expect(await r.readText('claims/v2/doc-1/runs/run-1/enrich/canonical.txt')).toBe('e');
    expect(await r.readText('claims/v2/doc-1/runs/run-1/canonical.txt.bak')).toBe('b');
    expect(s.readCanonical).not.toHaveBeenCalled();
  });

  it('a tampered text from sources still fails documentEvidence\'s sha256 check (canonical_mismatch)', async () => {
    const good = 'the real canonical text';
    const manifest = JSON.stringify({ run_id: 'run-1', finished_at: '2026-12-11T00:00:00Z', checks: { passed: true }, canonical_sha256: createHash('sha256').update(good).digest('hex') });
    const b = fakeBackend({ 'claims/v2/doc-1/current.json': '{"run_id":"run-1"}', 'claims/v2/doc-1/runs/run-1/manifest.json': manifest, 'claims/v2/doc-1/runs/run-1/claims.jsonl': '' }, { strict: true });
    const tampered = fakeSources(async () => 'a swapped text');
    const bad = await getDocumentEvidence('doc-1', mk(b, tampered), {});
    expect(JSON.stringify(bad)).toContain('canonical_mismatch');
    const genuine = fakeSources(async () => good);
    expect(JSON.stringify(await getDocumentEvidence('doc-1', mk(b, genuine), {}))).not.toContain('canonical_mismatch');
  });
});
