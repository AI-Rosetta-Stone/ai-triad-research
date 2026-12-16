// @vitest-environment node

/**
 * t/2243 / t/2248 (TL p/32#749, #751): saveDebateSession always carries the stored server-owned fields over; saveServerOwnedFields is the only
 * write that sets them; loadDebateSession's not-found throws carry DEBATE_NOT_FOUND.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { gitBlobSha } from '../storage/gitBlobSha.js';
import type { StorageBackend } from '../storage/storageBackend.js';
import * as fileIO from '../storage/fileIO.js';
import { DEBATE_NOT_FOUND_CODE } from '../storage/debateStore.js';
import * as userContext from '../security/userContext.js';
import { initAnonymousSessionStore } from '../storage/anonymousSessionStore.js';

class Mem implements StorageBackend {
  readonly backendName = 'mem-server-owned';
  files = new Map<string, string>();
  /** One-shot: run this the instant the target path is read (a write landing between the caller's read and write). */
  onRead: ((key: string) => void) | null = null;
  private norm(p: string) { return p.replace(/\\/g, '/'); }
  async readFile(p: string) { return this.files.get(this.norm(p)) ?? null; }
  async readFileWithVersion(p: string) {
    const key = this.norm(p);
    const content = this.files.get(key) ?? null;
    if (this.onRead && content !== null) { const f = this.onRead; this.onRead = null; f(key); }
    return content === null ? null : { content, version: gitBlobSha(content) };
  }
  async writeFile(p: string, c: string, opts?: { baseSha?: string }) {
    const key = this.norm(p);
    if (opts?.baseSha !== undefined) {
      const cur = this.files.get(key) ?? null;
      if ((cur === null ? '' : gitBlobSha(cur)) !== opts.baseSha) throw Object.assign(new Error('WRITE_CONFLICT'), { code: 'WRITE_CONFLICT', httpStatus: 409 });
    }
    this.files.set(key, c);
    return { version: gitBlobSha(c) };
  }
  async listDirectory(d: string) {
    const prefix = this.norm(d) + '/';
    const out = new Set<string>();
    for (const k of this.files.keys()) if (k.startsWith(prefix)) out.add(k.slice(prefix.length).split('/')[0]);
    return [...out];
  }
  async deleteFile(p: string) { this.files.delete(this.norm(p)); }
  async fileExists(p: string) { return this.files.has(this.norm(p)); }
  async readBinaryFile() { return null; }
  async writeBinaryFile() { /* stub */ }
  key(id: string) { return [...this.files.keys()].find(k => k.endsWith(`debate-${id}.json`))!; }
  stored(id: string) { return JSON.parse(this.files.get(this.key(id)) as string); }
}

const ctx = { principalName: 'alice', idp: 'github', storageUserId: 'alice', isAnonymous: false };
const run = <T,>(fn: () => Promise<T>) => userContext.runWithUser(ctx, fn);
const LI = { file: 'x.jpg', license: 'CC0' };
const RT = ['one', 'two'];

let mem: Mem;
let root: string;
describe('server-owned debate fields in the store', () => {
  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 't2243so-'));
    process.env.AI_TRIAD_DATA_ROOT = root;
    process.env.ANON_SESSION_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 't2243so-anon-'));
    initAnonymousSessionStore({ baseDir: process.env.ANON_SESSION_DIR });
  });
  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(process.env.ANON_SESSION_DIR as string, { recursive: true, force: true });
    delete process.env.AI_TRIAD_DATA_ROOT; delete process.env.ANON_SESSION_DIR;
  });
  beforeEach(() => { mem = new Mem(); fileIO.setUserContentBackend(mem); });

  it('DEBATE_NOT_FOUND on both not-found throws of loadDebateSession', async () => {
    await expect(run(() => fileIO.loadDebateSession('nope'))).rejects.toMatchObject({ code: DEBATE_NOT_FOUND_CODE });
    const anon = { principalName: 'anon', idp: 'anonymous', storageUserId: 'anon-1', isAnonymous: true };
    await expect(userContext.runWithUser(anon, () => fileIO.loadDebateSession('nope'))).rejects.toMatchObject({ code: DEBATE_NOT_FOUND_CODE });
    expect(DEBATE_NOT_FOUND_CODE).toBe('DEBATE_NOT_FOUND');
  });

  it('saveDebateSession keeps the stored four fields and drops what the caller sent', async () => {
    await run(() => fileIO.saveDebateSession({ id: 'd1', title: 'A' }, 't', { mustNotExist: true }));
    await run(() => fileIO.saveServerOwnedFields('d1', { lead_image: LI, round_titles: RT }, 1));
    await run(() => fileIO.saveDebateSession({ id: 'd1', title: 'B', lead_image: { file: 'evil' }, round_titles_attempt: 'x' }, 't', { expectedVersion: 2 }));
    const s = mem.stored('d1');
    expect(s.title).toBe('B');
    expect(s.lead_image).toEqual(LI);
    expect(s.round_titles).toEqual(RT);
    expect(s.round_titles_attempt).toBeUndefined();
  });

  it('a body flag or option cannot make saveDebateSession set the fields', async () => {
    await run(() => fileIO.saveDebateSession({ id: 'd2', title: 'A', lead_image: LI, serverOwned: true }, 't', { serverOwned: true } as never));
    expect(mem.stored('d2').lead_image).toBeUndefined();
  });

  it('PUT versus trigger race: a trigger write between the PUT read and write is not erased', async () => {
    await run(() => fileIO.saveDebateSession({ id: 'd3', title: 'A' }, 't', { mustNotExist: true }));
    mem.onRead = () => { // the trigger lands between the PUT's read and its write
      const cur = JSON.parse(mem.files.get(mem.key('d3')) as string);
      mem.files.set(mem.key('d3'), JSON.stringify({ ...cur, lead_image: LI, _saveVersion: 2 }));
    };
    await expect(run(() => fileIO.saveDebateSession({ id: 'd3', title: 'B' }, 't', { expectedVersion: 1 }))).rejects.toMatchObject({ code: 'version_conflict' });
    expect(mem.stored('d3').lead_image).toEqual(LI);
    // the client re-reads and saves again: the field survives
    await run(() => fileIO.saveDebateSession({ id: 'd3', title: 'B' }, 't', { expectedVersion: 2 }));
    expect(mem.stored('d3')).toMatchObject({ title: 'B', lead_image: LI });
  });

  it('saveServerOwnedFields writes only the four fields, bumps the version, ignores other keys', async () => {
    await run(() => fileIO.saveDebateSession({ id: 'd4', title: 'A', transcript: [1] }, 't', { mustNotExist: true }));
    const r = await run(() => fileIO.saveServerOwnedFields('d4', { lead_image: LI, title: 'hijack' } as never, 1));
    expect(r.newVersion).toBe(2);
    expect(mem.stored('d4')).toMatchObject({ title: 'A', transcript: [1], lead_image: LI, _saveVersion: 2 });
  });

  it('saveServerOwnedFields: wrong expected version is a 409; missing debate is DEBATE_NOT_FOUND', async () => {
    await run(() => fileIO.saveDebateSession({ id: 'd5', title: 'A' }, 't', { mustNotExist: true }));
    await expect(run(() => fileIO.saveServerOwnedFields('d5', { lead_image: LI }, 9))).rejects.toMatchObject({ code: 'version_conflict' });
    await expect(run(() => fileIO.saveServerOwnedFields('ghost', { lead_image: LI }, 1))).rejects.toMatchObject({ code: DEBATE_NOT_FOUND_CODE });
  });

  it('saveServerOwnedFields retries once after a lost race and keeps the other writer\'s change', async () => {
    await run(() => fileIO.saveDebateSession({ id: 'd6', title: 'A' }, 't', { mustNotExist: true }));
    mem.onRead = () => {
      const cur = JSON.parse(mem.files.get(mem.key('d6')) as string);
      mem.files.set(mem.key('d6'), JSON.stringify({ ...cur, title: 'Client edit', _saveVersion: 2 }));
    };
    const r = await run(() => fileIO.saveServerOwnedFields('d6', { round_titles: RT }, 1));
    expect(r.newVersion).toBe(3);
    expect(mem.stored('d6')).toMatchObject({ title: 'Client edit', round_titles: RT });
  });

  it('a stored debate that cannot be parsed refuses the save', async () => {
    await run(() => fileIO.saveDebateSession({ id: 'd7', title: 'A' }, 't', { mustNotExist: true }));
    mem.files.set(mem.key('d7'), '{not json');
    await expect(run(() => fileIO.saveDebateSession({ id: 'd7', title: 'B' }, 't', { expectedVersion: 1 }))).rejects.toThrow();
    expect(mem.files.get(mem.key('d7'))).toBe('{not json');
  });
});

describe('import boundary of the trusted write', () => {
  it('no route file (PUT, PATCH or any client-body route) references saveServerOwnedFields', () => {
    const dir = path.join(__dirname, '..', 'routes');
    const hits = fs.readdirSync(dir).filter(f => f.endsWith('.ts') && fs.readFileSync(path.join(dir, f), 'utf8').includes('saveServerOwnedFields'));
    expect(hits).toEqual([]);
  });
});
