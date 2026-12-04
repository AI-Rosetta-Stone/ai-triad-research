// @vitest-environment node

/** t/1108: instrumentation for 'PUT acked, then debate not found'. Names and counts only; the session id is hashed. */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

vi.mock('../logger.js', () => ({
  log: { server: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() }, storage: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() } },
}));

import { log } from '../logger.js';
import { saveDebateSession, loadDebateSession } from '../storage/debateStore.js';
import { initAnonymousSessionStore, hashSessionId, type AnonymousSessionStore } from '../storage/anonymousSessionStore.js';
import { runWithUser, type UserContext } from '../security/userContext.js';

const SESSION = '11111111-2222-3333-4444-555555555555';
const anonCtx = (anonymousSessionId?: string): UserContext => ({
  principalName: 'anon', idp: 'anon', storageUserId: `anon-${SESSION}`, isAnonymous: true, anonymousSessionId,
});

const warn = vi.mocked(log.server.warn);
const info = vi.mocked(log.server.info);

describe('anonymous debate trace (t/1108)', () => {
  let dir: string;
  let store: AnonymousSessionStore;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anon-trace-'));
    store = initAnonymousSessionStore({ baseDir: dir, sessionTtlMs: 3_600_000, cleanupIntervalMs: 3_600_000, maxSessionSizeBytes: 1_000_000 });
    warn.mockClear();
    info.mockClear();
  });
  afterEach(() => {
    store.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('a save with no anonymous session id is skipped with a WARN instead of silent success', async () => {
    const res = await runWithUser(anonCtx(undefined), () => saveDebateSession({ id: 'd1', title: 'T' }, 'test'));
    expect(res.newVersion).toBe(1); // behaviour unchanged: still returns success
    const call = warn.mock.calls.find(c => String(c[1]).includes('save skipped'));
    expect(call).toBeDefined();
    expect(call![0]).toMatchObject({ debateId: 'd1', anonymousSessionIdPresent: false, storePresent: true });
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('a save logs the relative path (hashed session), bytes and that the file exists; no raw session id', async () => {
    await runWithUser(anonCtx(SESSION), () => saveDebateSession({ id: 'd1', title: 'T' }, 'test'));
    const call = info.mock.calls.find(c => String(c[1]).includes('Anonymous debate saved'));
    expect(call).toBeDefined();
    const fields = call![0] as { relPath: string; bytes: number; existsAfterWrite: boolean };
    expect(fields.relPath).toBe(`${hashSessionId(SESSION)}/debates/d1.json`);
    expect(fields.bytes).toBeGreaterThan(0);
    expect(fields.existsAfterWrite).toBe(true);
    expect(JSON.stringify(info.mock.calls)).not.toContain(SESSION);
    expect(warn.mock.calls.find(c => String(c[1]).includes('missing right after'))).toBeUndefined();
  });

  it('a load miss logs what the directories look like, hashed, without content', async () => {
    fs.mkdirSync(path.join(dir, SESSION, 'debates'), { recursive: true });
    fs.writeFileSync(path.join(dir, SESSION, 'debates', 'other.json'), JSON.stringify({ id: 'other', secret: 'DO-NOT-LOG' }));
    fs.writeFileSync(path.join(dir, SESSION, '.last-access'), String(Date.now()));
    await expect(runWithUser(anonCtx(SESSION), () => loadDebateSession('d1'))).rejects.toThrow(/not found/i);
    const call = warn.mock.calls.find(c => String(c[1]).includes('debate load miss'));
    expect(call).toBeDefined();
    expect(call![0]).toMatchObject({
      sessionHash: hashSessionId(SESSION), debateId: 'd1', sessionDirExists: true, debatesDirExists: true,
      debatesFileCount: 1, lastAccessMarkerPresent: true, expiredAtRead: false,
    });
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).not.toContain(SESSION);
    expect(logged).not.toContain('DO-NOT-LOG');
  });

  it('a load miss for a session that has no directory says so', async () => {
    await expect(runWithUser(anonCtx(SESSION), () => loadDebateSession('d1'))).rejects.toThrow(/not found/i);
    const call = warn.mock.calls.find(c => String(c[1]).includes('debate load miss'));
    expect(call![0]).toMatchObject({ sessionDirExists: false, debatesDirExists: false, debatesFileCount: 0, lastAccessMarkerPresent: false });
  });

  it('a successful load logs no miss', async () => {
    await runWithUser(anonCtx(SESSION), () => saveDebateSession({ id: 'd1', title: 'T' }, 'test'));
    warn.mockClear();
    await runWithUser(anonCtx(SESSION), () => loadDebateSession('d1'));
    expect(warn.mock.calls.find(c => String(c[1]).includes('debate load miss'))).toBeUndefined();
  });
});
