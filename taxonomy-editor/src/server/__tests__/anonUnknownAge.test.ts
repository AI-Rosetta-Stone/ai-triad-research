// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node

/** t/3026: anonymous data whose age cannot be known is still kept (t/3008), and the sweeps now say so, with a count. */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const h = vi.hoisted(() => ({ warn: vi.fn(), files: new Map<string, string>() }));
vi.mock('../logger.js', async (orig) => ({ ...(await orig<typeof import('../logger.js')>()), log: { server: { info: vi.fn(), debug: vi.fn(), warn: h.warn, error: vi.fn() } } }));
vi.mock('../storage/fileIO.js', async (orig) => ({
  ...(await orig<typeof import('../storage/fileIO.js')>()),
  getUserContentBackend: () => ({
    listDirectory: async () => ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'],
    readFile: async (p: string) => h.files.get(p.replace(/\\/g, '/').split('anon-oped/')[1]!) ?? null,
    writeFile: async () => {},
    deleteFile: async () => { throw new Error('nothing of unknown age may be deleted'); },
  }),
}));

import { AnonymousSessionStore } from '../storage/anonymousSessionStore.js';
import { sweepExpiredAnonOpedSets, resetAnonOpedSweepCursorForTests } from '../storage/opedStore.js';

const warned = (text: string) => h.warn.mock.calls.filter((c) => String(c[1]).includes(text));

describe('sessions of unknown age (t/3026)', () => {
  let baseDir: string;
  beforeEach(() => { h.warn.mockClear(); baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'anon-age-')); });
  afterEach(() => { fs.rmSync(baseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

  it('keeps a session with a corrupt marker and WARNs the count once, again only when it changes', async () => {
    const store = new AnonymousSessionStore({ baseDir, maxSessions: 10, sessionTtlMs: 1000, maxSessionSizeBytes: 1024, cleanupIntervalMs: 3_600_000 });
    const add = (name: string) => { fs.mkdirSync(path.join(baseDir, name)); fs.writeFileSync(path.join(baseDir, name, '.last-access'), 'garbage'); };
    add('s1');
    await store.cleanup();
    await store.cleanup();
    expect(fs.existsSync(path.join(baseDir, 's1'))).toBe(true);
    expect(warned('unknown age')).toHaveLength(1);
    expect(warned('unknown age')[0]![0]).toEqual({ keptUnknownAge: 1 });
    add('s2');
    await store.cleanup();
    expect(warned('unknown age')).toHaveLength(2);
  });
});

describe('anonymous op-ed sets of unknown age (t/3026)', () => {
  beforeEach(() => { h.warn.mockClear(); h.files.clear(); resetAnonOpedSweepCursorForTests(); });

  it('counts undated entries and a corrupt index, and deletes neither', async () => {
    h.files.set('11111111-1111-4111-8111-111111111111/_index.json', JSON.stringify([{ set_id: 'a' }]));
    h.files.set('22222222-2222-4222-8222-222222222222/_index.json', '{not json');
    await expect(sweepExpiredAnonOpedSets()).resolves.toEqual({ dirsScanned: 2, setsDeleted: 0 });
    expect(warned('unknown age')).toHaveLength(1);
    expect(warned('unknown age')[0]![0]).toEqual({ dirsScanned: 2, undatedSets: 1, corruptIndexes: 1 });
  });

  it('says nothing when every entry is dated', async () => {
    h.files.set('11111111-1111-4111-8111-111111111111/_index.json', JSON.stringify([{ set_id: 'a', created_at: new Date().toISOString() }]));
    await sweepExpiredAnonOpedSets();
    expect(h.warn).not.toHaveBeenCalled();
  });
});
