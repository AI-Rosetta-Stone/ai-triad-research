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
