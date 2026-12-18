// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import fsp from 'fs/promises';
import os from 'os';
import path from 'path';

vi.mock('../logger.js', () => ({
  log: { server: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() } },
}));

import { AnonymousSessionStore } from '../storage/anonymousSessionStore.js';

describe('AnonymousSessionStore (file-backed, t/683)', () => {
  let store: AnonymousSessionStore;
  let baseDir: string;

  beforeEach(() => {
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'anon-store-'));
    store = new AnonymousSessionStore({
      baseDir,
      maxSessions: 3,
      sessionTtlMs: 1000,
      maxSessionSizeBytes: 1024,
      cleanupIntervalMs: 60_000,
    });
  });

  afterEach(() => {
    store.stop();
    fs.rmSync(baseDir, { recursive: true, force: true });
  });

  /** Backdate a session's .last-access marker so TTL/LRU logic can be tested deterministically. */
  function setAccessTime(sessionId: string, msAgo: number) {
    const marker = path.join(baseDir, sessionId, '.last-access');
    fs.writeFileSync(marker, String(Date.now() - msAgo));
  }

  // ── Chat CRUD ──

  describe('chat CRUD', () => {
    it('returns empty list for unknown session', async () => {
      expect(await store.listChats('unknown')).toEqual([]);
    });

    it('saves and loads a chat', async () => {
      const chat = { id: 'c1', title: 'Test Chat', created_at: '2026-01-01' };
      await store.saveChat('s1', chat);
      expect(await store.loadChat('s1', 'c1')).toEqual(chat);
    });

    it('lists chats with summaries sorted by updated_at desc', async () => {
      await store.saveChat('s1', { id: 'c1', title: 'First', created_at: '2026-01-01', updated_at: '2026-01-02' });
      await store.saveChat('s1', { id: 'c2', title: 'Second', created_at: '2026-01-03', updated_at: '2026-01-04' });
      const list = await store.listChats('s1');
      expect(list).toHaveLength(2);
      expect((list[0] as { id: string }).id).toBe('c2');
    });

    it('a chat summary carries the title fields only when the chat has them (t/2538)', async () => {
      await store.saveChat('s1', { id: 'c1', title: 'Old', created_at: '2026-01-01', updated_at: '2026-01-02' });
      await store.saveChat('s1', { id: 'c2', title: 'A long full topic', short_title: 'Short', title_provenance: 'human-edited', title_model: 'm', created_at: '2026-01-03', updated_at: '2026-01-04' });
      const list = await store.listChats('s1') as Record<string, unknown>[];
      expect(Object.keys(list.find(c => c.id === 'c1')!).sort()).toEqual(['created_at', 'id', 'mode', 'pover', 'title', 'updated_at']);
      expect(list.find(c => c.id === 'c2')).toMatchObject({ short_title: 'Short', title_provenance: 'human-edited', title_model: 'm' });
    });

    it('deletes a chat', async () => {
      await store.saveChat('s1', { id: 'c1', title: 'Test' });
      await store.deleteChat('s1', 'c1');
      expect(await store.loadChat('s1', 'c1')).toBeNull();
    });

    it('returns null for missing chat', async () => {
      expect(await store.loadChat('s1', 'missing')).toBeNull();
    });
  });

  // ── Debate CRUD ──

  describe('debate CRUD', () => {
    it('saves and loads a debate', async () => {
      const debate = { id: 'd1', title: 'Test Debate', created_at: '2026-01-01', phase: 'opening' };
      await store.saveDebate('s1', debate);
      expect(await store.loadDebate('s1', 'd1')).toEqual(debate);
    });

    it('lists debates sorted by updated_at', async () => {
      await store.saveDebate('s1', { id: 'd1', title: 'Old', created_at: '2026-01-01', updated_at: '2026-01-01' });
      await store.saveDebate('s1', { id: 'd2', title: 'New', created_at: '2026-01-02', updated_at: '2026-01-05' });
      const list = await store.listDebates('s1');
      expect((list[0] as { id: string }).id).toBe('d2');
    });

    it('projects model + turn_count into the summary (t/2725 — was empty on web)', async () => {
      await store.saveDebate('s1', {
        id: 'd1', title: 'T', created_at: '2026-01-01', updated_at: '2026-01-01',
        debate_model: 'gemini-3.5-flash-lite',
        transcript: [
          { type: 'opening', speaker: 'acc' },
          { type: 'statement', speaker: 'saf' },
          { type: 'statement', speaker: 'skp' },
          { type: 'system', speaker: 'x' }, // not a turn — excluded from the count
        ],
      });
      const [row] = (await store.listDebates('s1')) as { model?: string; turn_count?: number }[];
      expect(row.model).toBe('gemini-3.5-flash-lite');
      expect(row.turn_count).toBe(3); // opening + 2 statements; 'system' excluded
    });

    it('deletes debate and its comments', async () => {
      await store.saveDebate('s1', { id: 'd1', title: 'Test' });
      await store.saveDebateComments('s1', 'd1', { comments: ['a'] });
      await store.deleteDebate('s1', 'd1');
      expect(await store.loadDebate('s1', 'd1')).toBeNull();
      expect(await store.loadDebateComments('s1', 'd1')).toBeNull();
    });
  });

  // ── Debate comments ──

  describe('debate comments', () => {
    it('saves and loads comments', async () => {
      const comments = { debateId: 'd1', comments: [{ text: 'hello' }] };
      await store.saveDebateComments('s1', 'd1', comments);
      expect(await store.loadDebateComments('s1', 'd1')).toEqual(comments);
    });

    it('returns null for missing comments', async () => {
      expect(await store.loadDebateComments('s1', 'missing')).toBeNull();
    });
  });

  // ── Cross-"replica" durability (a second store over the same dir) ──

  it('a second store instance over the same baseDir sees the data (replica-independent)', async () => {
    await store.saveDebate('s1', { id: 'd1', title: 'Shared' });
    const other = new AnonymousSessionStore({ baseDir, cleanupIntervalMs: 60_000 });
    try {
      expect(await other.loadDebate('s1', 'd1')).toEqual({ id: 'd1', title: 'Shared' });
    } finally {
      other.stop();
    }
  });

  // ── Size limits (byte-accurate) ──

  describe('size limits', () => {
    it('throws 429 when session size exceeds limit', async () => {
      await store.saveChat('s1', { id: 'c1', data: 'x'.repeat(600) });
      await expect(store.saveChat('s1', { id: 'c2', data: 'x'.repeat(600) }))
        .rejects.toThrow(/storage limit exceeded/i);
    });

    it('allows update that replaces existing item within limit', async () => {
      await store.saveChat('s1', { id: 'c1', data: 'x'.repeat(600) });
      await expect(store.saveChat('s1', { id: 'c1', data: 'y'.repeat(600) })).resolves.toBeUndefined();
    });
  });

  // ── New session initialization (t/1060) ──

  describe('new session initialization (t/1060)', () => {
    it('first write on brand-new session succeeds without false 429', async () => {
      const debate = { id: 'd1', title: 'First Debate', created_at: '2026-01-01' };
      await expect(store.saveDebate('brand-new', debate)).resolves.toBeUndefined();
      expect(await store.loadDebate('brand-new', 'd1')).toEqual(debate);
    });

    it('genuine storage limit exceeded returns 429 statusCode', async () => {
      await store.saveChat('s1', { id: 'c1', data: 'x'.repeat(600) });
      try {
        await store.saveChat('s1', { id: 'c2', data: 'x'.repeat(600) });
        expect.fail('Expected storage limit error');
      } catch (err) {
        expect((err as Error).message).toMatch(/storage limit exceeded/i);
        expect((err as { statusCode: number }).statusCode).toBe(429);
      }
    });
  });

  // ── LRU eviction ──

  describe('LRU eviction', () => {
    it('evicts the least-recently-accessed session when max sessions reached', async () => {
      await store.saveChat('s1', { id: 'c1' });
      await store.saveChat('s2', { id: 'c1' });
      await store.saveChat('s3', { id: 'c1' });
      // Make s1 the oldest by access time.
      setAccessTime('s1', 3000);
      setAccessTime('s2', 2000);
      setAccessTime('s3', 1000);

      await store.saveChat('s4', { id: 'c1' }); // 4th session → evict oldest (s1)

      expect(await store.activeSessionCount()).toBe(3);
      expect(await store.loadChat('s1', 'c1')).toBeNull();
      expect(await store.loadChat('s4', 'c1')).toEqual({ id: 'c1' });
    });
  });

  // ── TTL cleanup ──

  describe('TTL cleanup', () => {
    it('evicts expired sessions on cleanup', async () => {
      await store.saveChat('s1', { id: 'c1' });
      setAccessTime('s1', 5000); // older than the 1000ms TTL
      await store.cleanup();
      expect(await store.listChats('s1')).toEqual([]);
      expect(await store.activeSessionCount()).toBe(0);
    });

    it('keeps sessions accessed within the TTL', async () => {
      await store.saveChat('s1', { id: 'c1' });
      await store.cleanup();
      expect(await store.activeSessionCount()).toBe(1);
    });
  });

  // ── Lifecycle ──

  describe('lifecycle', () => {
    it('destroy removes a specific session', async () => {
      await store.saveChat('s1', { id: 'c1' });
      await store.saveChat('s2', { id: 'c1' });
      await store.destroy('s1');
      expect(await store.activeSessionCount()).toBe(1);
      expect(await store.loadChat('s1', 'c1')).toBeNull();
      expect(await store.loadChat('s2', 'c1')).toEqual({ id: 'c1' });
    });

    it('stop clears the cleanup timer', () => {
      store.stop();
      // No assertion needed — just verifying it doesn't throw
    });
  });

  // ── Touch resilience (t/1517) ──

  describe('touch resilience', () => {
    it('saveChat succeeds even when .last-access marker cannot be written', async () => {
      // Create a session, then make the marker path a directory (writeFile will fail)
      await store.saveChat('s-eperm', { id: 'c1', title: 'First' });
      const marker = path.join(baseDir, 's-eperm', '.last-access');
      fs.unlinkSync(marker);
      fs.mkdirSync(marker); // writeFile to a directory path → EISDIR
      // Subsequent save should still succeed (touch failure is graceful)
      await store.saveChat('s-eperm', { id: 'c2', title: 'Resilient' });
      expect(await store.loadChat('s-eperm', 'c2')).toEqual({ id: 'c2', title: 'Resilient' });
      // Cleanup so afterEach rmSync works
      fs.rmdirSync(marker);
    });

    it('cleanup falls back to dir mtime when .last-access marker is absent (legacy session)', async () => {
      await store.saveChat('legacy', { id: 'c1' });
      // Remove the marker to simulate a legacy session
      const marker = path.join(baseDir, 'legacy', '.last-access');
      try { fs.unlinkSync(marker); } catch { /* may not exist */ }
      // Backdate the dir mtime so it exceeds TTL
      const t = new Date(Date.now() - 5000);
      fs.utimesSync(path.join(baseDir, 'legacy'), t, t);
      await store.cleanup();
      expect(await store.activeSessionCount()).toBe(0);
    });
  });

  // ── Path-traversal safety ──

  it('rejects session ids containing path traversal', async () => {
    await expect(store.saveChat('../evil', { id: 'c1' })).rejects.toThrow(/invalid anonymous/i);
    await expect(store.loadChat('s1', '../../etc/passwd')).rejects.toThrow(/invalid anonymous/i);
  });
});

// t/1025: boot sweep and read-time expiry.
describe('AnonymousSessionStore boot sweep and read-time expiry (t/1025)', () => {
  let baseDir: string;
  const stores: AnonymousSessionStore[] = [];

  function make(opts: ConstructorParameters<typeof AnonymousSessionStore>[0] = {}): AnonymousSessionStore {
    const s = new AnonymousSessionStore({
      baseDir, sessionTtlMs: 1000, maxSessionSizeBytes: 4096, cleanupIntervalMs: 3_600_000, ...opts,
    });
    stores.push(s);
    return s;
  }

  function seed(sessionId: string, msAgo: number) {
    const dir = path.join(baseDir, sessionId, 'chats');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'c1.json'), JSON.stringify({ id: 'c1', title: 'old' }));
    fs.mkdirSync(path.join(baseDir, sessionId, 'debates'), { recursive: true });
    fs.writeFileSync(path.join(baseDir, sessionId, 'debates', 'd1.json'), JSON.stringify({ id: 'd1' }));
    fs.mkdirSync(path.join(baseDir, sessionId, 'comments'), { recursive: true });
    fs.writeFileSync(path.join(baseDir, sessionId, 'comments', 'd1.json'), JSON.stringify({ n: 1 }));
    fs.writeFileSync(path.join(baseDir, sessionId, '.last-access'), String(Date.now() - msAgo));
  }

  beforeEach(() => { baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'anon-boot-')); });
  afterEach(() => {
    for (const s of stores.splice(0)) s.stop();
    fs.rmSync(baseDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('a sweep at construction evicts a session older than the TTL and keeps a fresh one', async () => {
    seed('old', 5000);
    seed('fresh', 10);
    make();
    await vi.waitFor(() => expect(fs.existsSync(path.join(baseDir, 'old'))).toBe(false));
    expect(fs.existsSync(path.join(baseDir, 'fresh'))).toBe(true);
  });

  it('a failing boot sweep does not block construction and logs a WARN', async () => {
    const { log } = await import('../logger.js');
    const warn = vi.mocked(log.server.warn);
    warn.mockClear();
    vi.spyOn(AnonymousSessionStore.prototype, 'cleanup').mockRejectedValueOnce(new Error('share unavailable'));
    expect(() => make()).not.toThrow();
    await vi.waitFor(() => expect(warn).toHaveBeenCalled());
    expect(String(warn.mock.calls[0][1])).toMatch(/sweep failed/);
    expect(JSON.stringify(warn.mock.calls[0][0])).toContain('boot');
  });

  it('the timer keeps sweeping after the boot sweep', async () => {
    vi.useFakeTimers();
    try {
      const spy = vi.spyOn(AnonymousSessionStore.prototype, 'cleanup').mockResolvedValue(undefined);
      make({ cleanupIntervalMs: 1000 });
      expect(spy).toHaveBeenCalledTimes(1); // boot
      await vi.advanceTimersByTimeAsync(2100);
      expect(spy.mock.calls.length).toBeGreaterThanOrEqual(3);
    } finally { vi.useRealTimers(); }
  });

  it('refuses every read of an expired session before any sweep runs', async () => {
    vi.spyOn(AnonymousSessionStore.prototype, 'cleanup').mockResolvedValue(undefined); // no sweep
    seed('s1', 5000);
    const store = make();
    expect(await store.loadChat('s1', 'c1')).toBeNull();
    seed('s1', 5000);
    expect(await store.loadDebate('s1', 'd1')).toBeNull();
    seed('s1', 5000);
    expect(await store.loadDebateComments('s1', 'd1')).toBeNull();
    seed('s1', 5000);
    expect(await store.listChats('s1')).toEqual([]);
    seed('s1', 5000);
    expect(await store.listDebates('s1')).toEqual([]);
    expect(fs.existsSync(path.join(baseDir, 's1'))).toBe(false); // removed at read time
  });

  it('still serves a session within the TTL and an unknown session is not an error', async () => {
    vi.spyOn(AnonymousSessionStore.prototype, 'cleanup').mockResolvedValue(undefined);
    seed('live', 10);
    const store = make();
    expect(await store.loadChat('live', 'c1')).toEqual({ id: 'c1', title: 'old' });
    expect(await store.loadChat('nobody', 'c1')).toBeNull();
  });

  it('a write to an expired session starts it afresh and does not revive the old content', async () => {
    vi.spyOn(AnonymousSessionStore.prototype, 'cleanup').mockResolvedValue(undefined);
    seed('s1', 5000);
    const store = make();
    await store.saveChat('s1', { id: 'c2', title: 'new' });
    expect(await store.loadChat('s1', 'c1')).toBeNull();
    expect(await store.loadChat('s1', 'c2')).toEqual({ id: 'c2', title: 'new' });
    expect(await store.loadDebate('s1', 'd1')).toBeNull();
  });
});

// t/1025 (SO condition): a torn .last-access marker must never expire a live session at read time.
describe('AnonymousSessionStore read-time expiry vs a torn marker (t/1025)', () => {
  let baseDir: string;
  let store: AnonymousSessionStore;

  function seed(markerText: string | null) {
    fs.mkdirSync(path.join(baseDir, 's1', 'chats'), { recursive: true });
    fs.writeFileSync(path.join(baseDir, 's1', 'chats', 'c1.json'), JSON.stringify({ id: 'c1' }));
    const marker = path.join(baseDir, 's1', '.last-access');
    if (markerText === null) fs.rmSync(marker, { force: true });
    else fs.writeFileSync(marker, markerText);
  }

  beforeEach(() => {
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'anon-torn-'));
    vi.spyOn(AnonymousSessionStore.prototype, 'cleanup').mockResolvedValue(undefined);
    store = new AnonymousSessionStore({ baseDir, sessionTtlMs: 1000, maxSessionSizeBytes: 4096, cleanupIntervalMs: 3_600_000 });
  });
  afterEach(() => {
    store.stop();
    fs.rmSync(baseDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it.each([
    ['empty', ''],
    ['truncated', '17961'],
    ['not a number', 'abc'],
    ['in the future', String(Date.now() + 3_600_000)],
    ['no marker at all', null],
  ])('a %s marker does not delete the session', async (_name, text) => {
    seed(text);
    expect(await store.loadChat('s1', 'c1')).toEqual({ id: 'c1' });
    expect(fs.existsSync(path.join(baseDir, 's1'))).toBe(true);
  });

  it('an unreadable marker does not delete the session', async () => {
    seed(String(Date.now() - 5000));
    const real = fsp.readFile.bind(fsp) as (...a: unknown[]) => unknown;
    vi.spyOn(fsp, 'readFile').mockImplementation(((p: unknown, ...rest: unknown[]) =>
      String(p).endsWith('.last-access')
        ? Promise.reject(Object.assign(new Error('EIO'), { code: 'EIO' }))
        : real(p, ...rest)) as never);
    expect(await store.loadChat('s1', 'c1')).toEqual({ id: 'c1' });
    expect(fs.existsSync(path.join(baseDir, 's1'))).toBe(true);
  });

  it('a genuinely old marker deletes the session and logs one INFO with a count', async () => {
    const { log } = await import('../logger.js');
    const info = vi.mocked(log.server.info);
    info.mockClear();
    seed(String(Date.now() - 5000));
    expect(await store.loadChat('s1', 'c1')).toBeNull();
    expect(fs.existsSync(path.join(baseDir, 's1'))).toBe(false);
    const call = info.mock.calls.find(c => String(c[1]).includes('removed at read time'));
    expect(call).toBeDefined();
    expect(call![0]).toMatchObject({ removed: 1, trigger: 'read' });
  });

  it('a session renewed between the first read and the delete is kept (re-read once)', async () => {
    seed(String(Date.now() - 5000));
    const marker = path.join(baseDir, 's1', '.last-access');
    const real = fsp.readFile.bind(fsp) as (...a: unknown[]) => unknown;
    let markerReads = 0;
    vi.spyOn(fsp, 'readFile').mockImplementation(((p: unknown, ...rest: unknown[]) => {
      if (String(p) === marker && ++markerReads === 2) return Promise.resolve(String(Date.now()));
      return real(p, ...rest);
    }) as never);
    expect(await store.loadChat('s1', 'c1')).toEqual({ id: 'c1' });
    expect(fs.existsSync(path.join(baseDir, 's1'))).toBe(true);
  });
});
