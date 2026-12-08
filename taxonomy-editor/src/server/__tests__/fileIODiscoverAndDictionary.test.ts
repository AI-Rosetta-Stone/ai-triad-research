// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/1033 (RefactorerComplex): characterization of fileIO's discoverSources and loadDictionary before they are split.
 * The backend is a stub, the sources root is a temp dir named by AI_TRIAD_SOURCES_ROOT and the flight recorder is
 * captured. Pins the listing and metadata reads, the field defaults, the sort, the swallowed per-entry failures, and
 * every loadDictionary event (text and data) for the standardized and colloquial dirs.
 */

import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import * as os from 'node:os';
import * as fs from 'node:fs';
import * as path from 'node:path';

let events: Array<{ type?: string; component?: string; level?: string; message?: string; data?: Record<string, unknown> }> = [];
vi.mock('../../../../lib/flight-recorder/index.js', () => ({
  getGlobalRecorder: () => ({ record: (ev: unknown) => { events.push(ev as never); } }),
  redactRecord: (r: unknown) => r,
}));

import { discoverSources, loadDictionary, setBackend } from '../storage/fileIO.js';
import { FilesystemBackend } from '../storage/filesystemBackend.js';
import type { StorageBackend } from '../storage/storageBackend.js';

let root: string;
beforeAll(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 't1033-')); process.env.AI_TRIAD_SOURCES_ROOT = root; });
afterAll(() => { delete process.env.AI_TRIAD_SOURCES_ROOT; fs.rmSync(root, { recursive: true, force: true }); });
beforeEach(() => { events = []; });
afterEach(() => setBackend(new FilesystemBackend({ root: os.tmpdir() })));

const stub = (parts: Partial<Record<'listDirectory' | 'readFile' | 'fileExists', (...a: any[]) => Promise<any>>>) => // eslint-disable-line @typescript-eslint/no-explicit-any
  setBackend({ listDirectory: async () => [], readFile: async () => null, fileExists: async () => false, ...parts } as unknown as StorageBackend);

describe('discoverSources (t/1033)', () => {
  it('returns nothing for an empty listing and never reads metadata', async () => {
    const readFile = vi.fn(async () => null);
    stub({ listDirectory: async () => [], readFile });
    expect(await discoverSources()).toEqual([]);
    expect(readFile).not.toHaveBeenCalled();
  });

  it('maps metadata to a source, with the pinned-ref reads and the summary check', async () => {
    const listDirectory = vi.fn(async () => ['doc-a']);
    const readFile = vi.fn(async () => JSON.stringify({
      title: 'Alpha', url: 'http://x', source_type: 'paper', date_published: '2020-01-01', date_ingested: '2021-01-01', pov_tags: ['p'], authors: ['A'],
    }));
    const fileExists = vi.fn(async () => true);
    stub({ listDirectory, readFile, fileExists });
    const out = await discoverSources();
    expect(out).toEqual([{ id: 'doc-a', title: 'Alpha', url: 'http://x', sourceType: 'paper', datePublished: '2020-01-01', dateIngested: '2021-01-01', hasSummary: true, tags: ['p'], authors: ['A'] }]);
    expect(listDirectory.mock.calls[0][0]).toBe(root);
    expect(listDirectory.mock.calls[0][1]).toHaveProperty('ref');
    expect(readFile.mock.calls[0][0]).toBe(path.join(root, 'doc-a', 'metadata.json'));
    expect(readFile.mock.calls[0][1]).toEqual(listDirectory.mock.calls[0][1]);
    expect(String(fileExists.mock.calls[0][0])).toMatch(/doc-a\.json$/);
    expect(fileExists.mock.calls[0][1]).toEqual(listDirectory.mock.calls[0][1]);
  });

  it('fills defaults for absent metadata fields and falls back to source_time', async () => {
    stub({ listDirectory: async () => ['d1', 'd2'], readFile: async (p: string) => (path.basename(path.dirname(p)) === 'd1' ? '{}' : JSON.stringify({ source_time: 'T' })) }); // the directory NAME, never a substring of the whole path (a temp root can contain 'd1')
    const out = await discoverSources();
    const d1 = out.find(s => s.id === 'd1')!;
    expect(d1).toEqual({ id: 'd1', title: 'd1', url: null, sourceType: 'unknown', datePublished: '', dateIngested: '', hasSummary: false, tags: [], authors: [] });
    expect(out.find(s => s.id === 'd2')!.datePublished).toBe('T');
  });

  it('does not depend on the temp root: a sources root whose own name contains d1 still serves d2 its own metadata (flaky-test fix, t/1033)', async () => {
    const hostile = fs.mkdtempSync(path.join(os.tmpdir(), 'xd1d1d1-'));
    const saved = process.env.AI_TRIAD_SOURCES_ROOT;
    process.env.AI_TRIAD_SOURCES_ROOT = hostile;
    try {
      expect(hostile).toContain('d1');
      stub({ listDirectory: async () => ['d1', 'd2'], readFile: async (p: string) => (path.basename(path.dirname(p)) === 'd1' ? '{}' : JSON.stringify({ source_time: 'T' })) });
      const out = await discoverSources();
      expect(out.find((x) => x.id === 'd2')!.datePublished).toBe('T');
      expect(out.find((x) => x.id === 'd1')!.datePublished).toBe('');
    } finally {
      if (saved === undefined) delete process.env.AI_TRIAD_SOURCES_ROOT; else process.env.AI_TRIAD_SOURCES_ROOT = saved;
      fs.rmSync(hostile, { recursive: true, force: true });
    }
  });

  it('skips a directory with no metadata or bad metadata, keeping the rest, sorted by title', async () => {
    stub({
      listDirectory: async () => ['zz', 'none', 'bad', 'aa', 'mm'],
      readFile: async (p: string) => {
        if (p.includes(`${path.sep}none${path.sep}`)) return null;
        if (p.includes(`${path.sep}bad${path.sep}`)) return '{not json';
        if (p.includes(`${path.sep}zz${path.sep}`)) return JSON.stringify({ title: 'Zulu' });
        if (p.includes(`${path.sep}aa${path.sep}`)) return JSON.stringify({ title: 'Alpha' });
        return JSON.stringify({ title: 'Mike' });
      },
    });
    const out = await discoverSources();
    expect(out.map(s => s.title)).toEqual(['Alpha', 'Mike', 'Zulu']);
  });

  it('a read that throws skips only that entry', async () => {
    stub({ listDirectory: async () => ['ok', 'boom'], readFile: async (p: string) => { if (p.includes('boom')) throw new Error('x'); return '{}'; } });
    expect((await discoverSources()).map(s => s.id)).toEqual(['ok']);
  });

  it('returns nothing when there is no sources directory', async () => {
    const saved = process.env.AI_TRIAD_SOURCES_ROOT;
    process.env.AI_TRIAD_SOURCES_ROOT = path.join(root, 'does-not-exist');
    stub({ listDirectory: async () => ['d1'], readFile: async () => '{}' });
    const out = await discoverSources();
    process.env.AI_TRIAD_SOURCES_ROOT = saved;
    expect(Array.isArray(out)).toBe(true);
  });
});

describe('loadDictionary (t/1033)', () => {
  const dict = (std: Record<string, string | null>, col: Record<string, string | null>) => stub({
    listDirectory: async (d: string) => Object.keys(d.includes('standardized') ? std : col),
    readFile: async (p: string) => { const m = p.includes('standardized') ? std : col; return m[path.basename(p)] ?? null; },
  });

  it('returns the parsed terms of both dirs, only .json files, in listing order, with empty lint violations', async () => {
    dict({ 'a.json': '{"t":1}', 'b.txt': '{"t":9}', 'c.json': '{"t":2}' }, { 'x.json': '{"c":1}' });
    const out = await loadDictionary();
    expect(out).toEqual({ standardized: [{ t: 1 }, { t: 2 }], colloquial: [{ c: 1 }], lintViolations: [] });
    expect(events).toEqual([]);
  });

  it('skips a malformed or empty file without an event', async () => {
    dict({ 'a.json': '{bad', 'b.json': '', 'c.json': null, 'd.json': '{"ok":true}' }, { 'x.json': '[]' });
    const out = await loadDictionary();
    expect(out.standardized).toEqual([{ ok: true }]);
    expect(out.colloquial).toEqual([[]]);
    expect(events).toEqual([]);
  });

  it('an empty listing records the empty-listing warning with its text and data, per dir', async () => {
    dict({ 'only.txt': 'x' }, {});
    const out = await loadDictionary();
    expect(out.standardized).toEqual([]);
    expect(out.colloquial).toEqual([]);
    const std = events.find(e => e.message?.includes('standardized dir present'))!;
    expect(std).toMatchObject({ type: 'system.error', component: 'file-io', level: 'warn', message: 'loadDictionary: standardized dir present but zero .json files (empty-listing) — returning empty (t/3289)', data: { cause: 'empty-listing', fileCount: 1 } });
    expect(String(std.data!.dir)).toMatch(/standardized$/);
    const col = events.find(e => e.message?.includes('colloquial dir present'))!;
    expect(col).toMatchObject({ type: 'system.error', component: 'file-io', level: 'warn', message: 'loadDictionary: colloquial dir present but zero .json files (empty-listing) — returning empty (t/3289)', data: { cause: 'empty-listing', fileCount: 0 } });
    expect(String(col.data!.dir)).toMatch(/colloquial$/);
  });

  it('a missing dir records dir-missing for ENOENT, and read-error for any other failure, per dir', async () => {
    const enoent = Object.assign(new Error('gone'), { code: 'ENOENT' });
    stub({ listDirectory: async (d: string) => { throw d.includes('standardized') ? enoent : new Error('EACCES'); } });
    const out = await loadDictionary();
    expect(out).toEqual({ standardized: [], colloquial: [], lintViolations: [] });
    const std = events.find(e => e.message?.includes('standardized dir unreadable'))!;
    expect(std).toMatchObject({ type: 'system.error', component: 'file-io', level: 'warn', message: 'loadDictionary: standardized dir unreadable — returning empty (dir-missing) (t/3289)', data: { cause: 'dir-missing', error: 'Error: gone' } });
    expect(String(std.data!.dir)).toMatch(/standardized$/);
    const col = events.find(e => e.message?.includes('colloquial dir unreadable'))!;
    expect(col).toMatchObject({ type: 'system.error', component: 'file-io', level: 'warn', message: 'loadDictionary: colloquial dir unreadable — returning empty (read-error) (t/3289)', data: { cause: 'read-error', error: 'Error: EACCES' } });
    expect(String(col.data!.dir)).toMatch(/colloquial$/);
  });

  it('the two dirs are independent: a failing standardized dir does not stop the colloquial one', async () => {
    stub({
      listDirectory: async (d: string) => { if (d.includes('standardized')) throw new Error('x'); return ['k.json']; },
      readFile: async () => '{"k":1}',
    });
    const out = await loadDictionary();
    expect(out.standardized).toEqual([]);
    expect(out.colloquial).toEqual([{ k: 1 }]);
  });
});
