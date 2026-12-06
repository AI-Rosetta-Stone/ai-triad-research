// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/1312 (t/1306 slice 2c): the signed-in web My list (debateStore scan, the saved-debate index row and the
 * cached-index rebuild) and the anonymous list carry `camps` from the shared campsFromTranscript. Absent
 * camps = unknown (a stale row), [] = no camp spoke. Real debateStore over an in-memory StorageBackend.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { StorageBackend } from '../storage/storageBackend.js';
import * as fileIO from '../storage/fileIO.js';
import * as userContext from '../security/userContext.js';
import { isDebateIndexSchemaStale } from '../storage/debateStore.js';
import { AnonymousSessionStore } from '../storage/anonymousSessionStore.js';

/** The index upsert after a save is fire-and-forget; wait until the index file exists. */
async function indexKeyOf(uc: { files: Map<string, string> }): Promise<string> {
  return vi.waitFor(() => { const k = [...uc.files.keys()].find(f => f.endsWith('_index.json')); if (!k) throw new Error('index not written yet'); return k; });
}

class MemoryBackend implements StorageBackend {
  files = new Map<string, string>();
  private norm(p: string) { return p.replace(/\\/g, '/'); }
  async readFile(p: string): Promise<string | null> { return this.files.get(this.norm(p)) ?? null; }
  async writeFile(p: string, c: string): Promise<{ version: string }> { this.files.set(this.norm(p), c); return { version: 'v' }; }
  async listDirectory(d: string): Promise<string[]> {
    const prefix = this.norm(d) + '/';
    const out = new Set<string>();
    for (const k of this.files.keys()) if (k.startsWith(prefix)) out.add(k.slice(prefix.length).split('/')[0]);
    return [...out];
  }
  async deleteFile(p: string): Promise<void> { this.files.delete(this.norm(p)); }
  async fileExists(p: string): Promise<boolean> { return this.files.has(this.norm(p)); }
  async readBinaryFile(): Promise<Buffer | null> { return null; }
  async writeBinaryFile(): Promise<void> { /* stub */ }
}

const USER_CTX = { principalName: 'alice', idp: 'github', storageUserId: 'alice', isAnonymous: false };
type Row = { id: string; turn_count?: number; camps?: string[] };

const session = (id: string, speakers: string[]) => ({
  id, title: id, phase: 'closed', created_at: '2026-01-01', updated_at: '2026-01-02',
  transcript: speakers.map(speaker => ({ type: 'statement', speaker })),
});

describe('signed-in My list carries camps (t/1312)', () => {
  let uc: MemoryBackend;
  beforeEach(() => { uc = new MemoryBackend(); fileIO.setUserContentBackend(uc); });

  it('the full scan projects the camps that spoke, in the fixed order acc, saf, skp', async () => {
    await userContext.runWithUser(USER_CTX, async () => {
      await fileIO.saveDebateSession(session('debate-a', ['skeptic', 'accelerationist']), 'test');
      await fileIO.saveDebateSession(session('debate-b', []), 'test');
      const rows = await fileIO.listDebateSessions() as Row[];
      expect(rows.find(r => r.id === 'debate-a')?.camps).toEqual(['acc', 'skp']);
      expect(rows.find(r => r.id === 'debate-b')?.camps).toEqual([]); // no camp spoke, not unknown
    });
  });

  it('the saved-debate index row (upsert) carries camps too, so the cached list is not a different shape', async () => {
    await userContext.runWithUser(USER_CTX, async () => {
      await fileIO.saveDebateSession(session('debate-c', ['safetyist']), 'test');
      const indexRaw = uc.files.get(await indexKeyOf(uc));
      const rows = JSON.parse(indexRaw as string) as Row[];
      expect(rows.find(r => r.id === 'debate-c')?.camps).toEqual(['saf']);
    });
  });

  it('a cached index from before camps is stale and rebuilt, so old rows gain camps', async () => {
    await userContext.runWithUser(USER_CTX, async () => {
      await fileIO.saveDebateSession(session('debate-d', ['accelerationist', 'safetyist']), 'test');
      const indexKey = await indexKeyOf(uc);
      const old = (JSON.parse(uc.files.get(indexKey) as string) as Row[]).map(({ camps: _drop, ...rest }) => rest); // as written before t/1312
      uc.files.set(indexKey, JSON.stringify(old));
      const rows = await fileIO.listDebateSessionsMeta() as Row[];
      expect(rows.find(r => r.id === 'debate-d')?.camps).toEqual(['acc', 'saf']);
    });
  });
});

describe('isDebateIndexSchemaStale and camps (t/1312)', () => {
  it('a row with turn_count but no camps is stale; with camps (even []) it is fresh', () => {
    expect(isDebateIndexSchemaStale([{ id: 'd', turn_count: 3 }])).toBe(true);
    expect(isDebateIndexSchemaStale([{ id: 'd', turn_count: 3, camps: [] }])).toBe(false);
  });
  it('an Ask a Question row without camps does not make the index stale (a rebuild carries it over as is, so it would loop)', () => {
    expect(isDebateIndexSchemaStale([{ id: 'q', turn_count: 3, origin_mode: 'inquiry' }])).toBe(false);
    expect(isDebateIndexSchemaStale([{ id: 'q', turn_count: 3, origin_mode: 'inquiry' }, { id: 'd', turn_count: 1 }])).toBe(true);
  });
});

describe('anonymous list carries camps (t/1312)', () => {
  it('listDebates projects camps beside turn_count; no debater turn gives []', async () => {
    const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'anon-camps-'));
    const store = new AnonymousSessionStore({ baseDir, maxSessions: 3, sessionTtlMs: 60_000, maxSessionSizeBytes: 1_000_000, cleanupIntervalMs: 60_000 });
    try {
      await store.saveDebate('s1', session('d1', ['safetyist', 'skeptic', 'safetyist']));
      await store.saveDebate('s1', { ...session('d2', []), transcript: [{ type: 'system', speaker: 'x' }] });
      const rows = await store.listDebates('s1') as Row[];
      expect(rows.find(r => r.id === 'd1')).toMatchObject({ turn_count: 3, camps: ['saf', 'skp'] });
      expect(rows.find(r => r.id === 'd2')?.camps).toEqual([]);
    } finally {
      store.stop();
      fs.rmSync(baseDir, { recursive: true, force: true });
    }
  });
});
