// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2560 (t/2446 follow-up, TL ruling (c) p/374#287): characterization pins for community removal (removeCommunityItem and its
// helpers in community.ts) as they are on main, tests only. They cover what communityRemoval.test.ts does not read: the
// unparseable-JSON fallback and its recorder entry, every audit-title fallback, the audit type of all four kinds, the metadata
// guard, the listing-index failure, the op-ed share-revoke failure (WARN log and recorder entry), the error messages, the audit
// file name and the success log. Scaffold mirrors communityRemoval.test.ts (an in-memory backend, a temp data root).

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const h = vi.hoisted(() => ({ records: [] as Array<Record<string, unknown>> }));
vi.mock('../../../../lib/flight-recorder/index.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getGlobalRecorder: () => ({ record: (r: Record<string, unknown>) => { h.records.push(r); } }),
}));

import type { StorageBackend } from '../storage/storageBackend.js';
import * as fileIO from '../storage/fileIO.js';
import * as community from '../community/community.js';
import * as userContext from '../security/userContext.js';
import { resolveDataPath } from '../config.js';
import { log } from '../logger.js';

class MemBackend implements StorageBackend {
  files = new Map<string, string>();
  failDelete: ((p: string) => boolean) | null = null;
  failRead: ((p: string) => boolean) | null = null;
  norm(p: string) { return p.replace(/\\/g, '/'); }
  async readFile(p: string): Promise<string | null> {
    if (this.failRead?.(this.norm(p))) throw new Error('read boom');
    return this.files.get(this.norm(p)) ?? null;
  }
  async writeFile(p: string, c: string): Promise<void> { this.files.set(this.norm(p), c); }
  async listDirectory(dirPath: string): Promise<string[]> {
    const pre = this.norm(dirPath).replace(/\/$/, '') + '/';
    const s = new Set<string>();
    for (const k of this.files.keys()) if (k.startsWith(pre)) s.add(k.slice(pre.length).split('/')[0]);
    return [...s];
  }
  async deleteFile(p: string): Promise<void> {
    if (this.failDelete?.(this.norm(p))) throw new TypeError('delete boom');
    this.files.delete(this.norm(p));
  }
  async fileExists(p: string): Promise<boolean> { return this.files.has(this.norm(p)); }
  async readBinaryFile(): Promise<Buffer | null> { return null; }
  async writeBinaryFile(): Promise<void> { /* stub */ }
  removalRecords() { return [...this.files.keys()].filter(k => k.includes('/community/_removals/rem-')); }
}

type Kind = 'chats' | 'debates' | 'opeds' | 'inquiries';
const adminCtx = { principalName: 'jpsnover', idp: 'github', storageUserId: 'jpsnover', isAnonymous: false };
const DIRS: Record<Kind, [string, string]> = {
  chats: ['community/chats', 'chat-'], debates: ['community/debates', 'debate-'],
  opeds: ['community/opeds', 'oped-'], inquiries: ['community/inquiries', 'inquiry-'],
};
let dataRoot: string;
let mem: MemBackend;

const itemPath = (kind: Kind, id: string) => mem.norm(path.join(resolveDataPath(DIRS[kind][0]), `${DIRS[kind][1]}${id}.json`));
const put = (kind: Kind, id: string, body: string | Record<string, unknown>) =>
  mem.files.set(itemPath(kind, id), typeof body === 'string' ? body : JSON.stringify(body));
const remove = (kind: Kind, id: string, reason?: string) =>
  userContext.runWithUser(adminCtx, () => community.removeCommunityItem(kind, id, reason, 'ai-policy'));
const audit = () => {
  const recs = mem.removalRecords();
  expect(recs).toHaveLength(1);
  return JSON.parse(mem.files.get(recs[0])!) as Record<string, unknown>;
};
const recs = (message: string) => h.records.filter(r => r.message === message);

beforeAll(() => {
  dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'commrm-char-'));
  process.env.AI_TRIAD_DATA_ROOT = dataRoot;
});
afterAll(() => {
  fs.rmSync(dataRoot, { recursive: true, force: true });
  delete process.env.AI_TRIAD_DATA_ROOT;
});
beforeEach(() => {
  h.records.length = 0;
  mem = new MemBackend();
  fileIO.setBackend(mem);
});
afterEach(() => { vi.restoreAllMocks(); });

describe('removeCommunityItem: the stored item cannot be parsed (t/2560 pins)', () => {
  it('still removes it, records one WARN, and audits it as Untitled with no submitter', async () => {
    put('chats', 'bad', '{not json');
    await remove('chats', 'bad', 'junk');
    expect(mem.files.has(itemPath('chats', 'bad'))).toBe(false);
    const r = recs('Removing community item with unparseable JSON');
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ type: 'system.error', component: 'community', level: 'warn', error: { name: 'SyntaxError' } });
    expect((r[0].error as Record<string, unknown>).message).toMatch(/^SyntaxError: /);
    expect(audit()).toMatchObject({ id: 'bad', type: 'chat', title: 'Untitled', submitted_by: null, reason: 'junk' });
  });
});

describe('removeCommunityItem: the audit title falls back in order (t/2560 pins)', () => {
  const titleOf = async (body: Record<string, unknown>) => { put('chats', 't', body); await remove('chats', 't'); return audit().title; };

  it('title wins over every other field', async () => {
    expect(await titleOf({ title: 'T', topic: { final: 'F' }, request: { question: 'Q' } })).toBe('T');
  });
  it('then the topic object: final, then original', async () => {
    expect(await titleOf({ topic: { final: 'F', original: 'O' } })).toBe('F');
  });
  it('the topic object with only original', async () => {
    expect(await titleOf({ topic: { original: 'O' } })).toBe('O');
  });
  it('a topic string', async () => {
    expect(await titleOf({ topic: 'A topic string' })).toBe('A topic string');
  });
  it('then the inquiry question', async () => {
    expect(await titleOf({ topic: { }, request: { question: 'Is it safe?' } })).toBe('Is it safe?');
  });
  it('a non-string question, or nothing at all, is Untitled', async () => {
    expect(await titleOf({ request: { question: 42 } })).toBe('Untitled');
  });
  it('an empty object body is Untitled', async () => {
    expect(await titleOf({})).toBe('Untitled');
  });
});

describe('removeCommunityItem: the audit record (t/2560 pins)', () => {
  it.each([['chats', 'chat'], ['debates', 'debate'], ['opeds', 'oped'], ['inquiries', 'inquiry']] as const)(
    '%s audits as type %s',
    async (kind, type) => {
      put(kind, 'k1', { title: 'X' });
      await remove(kind, 'k1');
      expect(audit()).toMatchObject({ id: 'k1', type, title: 'X' });
    },
  );

  it('is written as community/_removals/rem-<uuid>.json, pretty-printed, with every field', async () => {
    put('chats', 'a1', { title: 'A', community_metadata: { submitted_by_display: 'alice' } });
    await remove('chats', 'a1', 'spam');
    const [file] = mem.removalRecords();
    expect(file).toMatch(/\/community\/_removals\/rem-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.json$/);
    const text = mem.files.get(file)!;
    const rec = JSON.parse(text);
    expect(Object.keys(rec)).toEqual(['id', 'type', 'title', 'submitted_by', 'removed_by', 'removed_at', 'reason']);
    expect(text).toBe(JSON.stringify(rec, null, 2));
    expect(Number.isNaN(Date.parse(rec.removed_at))).toBe(false);
  });

  it('community_metadata that is not an object gives no submitter', async () => {
    put('chats', 'm1', { title: 'M', community_metadata: 'alice' });
    await remove('chats', 'm1');
    expect(audit().submitted_by).toBeNull();
  });
});

describe('removeCommunityItem: errors and logs (t/2560 pins)', () => {
  it('a missing item rejects with "Community item not found" and status 404', async () => {
    await expect(remove('chats', 'nope')).rejects.toMatchObject({ message: 'Community item not found', statusCode: 404 });
  });

  it('an unsafe id names "community id" in its error', async () => {
    await expect(remove('chats', '../evil')).rejects.toThrow(/community id/);
  });

  it('logs "Community item removed" with the id, type and remover', async () => {
    const info = vi.spyOn(log.server, 'info');
    put('debates', 'd9', { topic: 'D' });
    await remove('debates', 'd9');
    expect(info).toHaveBeenCalledWith({ id: 'd9', type: 'debates', removedBy: 'jpsnover' }, 'Community item removed');
  });

  it('a failing listing-index delete still completes the removal and records one WARN', async () => {
    put('chats', 'i1', { title: 'I' });
    mem.failDelete = (p) => p.endsWith('/_index.json');
    await remove('chats', 'i1');
    expect(mem.files.has(itemPath('chats', 'i1'))).toBe(false);
    expect(mem.removalRecords()).toHaveLength(1);
    const r = recs('Failed to clear community listing index after removal (self-heals on next list)');
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ type: 'system.error', component: 'community', level: 'warn', error: { name: 'TypeError', message: 'TypeError: delete boom' } });
  });

  it('a failing op-ed share revoke logs the WARN and records it, and the op-ed is still removed', async () => {
    const warn = vi.spyOn(log.server, 'warn');
    put('opeds', 'o9', { topic: 'Flaky' });
    const registry = mem.norm(resolveDataPath('community/oped-shares.json'));
    mem.failRead = (p) => p === registry;
    await remove('opeds', 'o9');
    expect(mem.files.has(itemPath('opeds', 'o9'))).toBe(false);
    expect(warn).toHaveBeenCalledWith(
      { err: expect.any(Error), id: 'o9' },
      'Community op-ed share revoke failed during removal — public link may remain live (t/4894)',
    );
    const r = recs('Community op-ed share revoke failed during removal');
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ type: 'system.error', component: 'community', level: 'warn', error: { name: 'Error', message: 'Error: read boom' } });
  });

  it('a chat removal never touches the op-ed share registry', async () => {
    put('chats', 'c5', { title: 'C' });
    const registry = mem.norm(resolveDataPath('community/oped-shares.json'));
    mem.failRead = (p) => p === registry;
    await remove('chats', 'c5');
    expect(recs('Community op-ed share revoke failed during removal')).toEqual([]);
  });
});
