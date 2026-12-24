// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2560 (t/2446 follow-up, TL ruling (c) p/374#287): characterization pins for community rename (renameCommunityItem and its
// helpers in community.ts) as they are on main, tests only. They cover what communityRename.test.ts does not read: the input
// errors' fields and the 200-character boundary, the audit record's file and shape, the audit-write failure, every way the CAS
// loop can fail (three conflicts, a non-conflict error, the item gone on retry) with its recorder entry and the follow-up
// 'failed' audit record, the op-ed public-share refresh (never shared, refreshed, re-read fails, write fails), the error
// messages and the success log. Scaffold mirrors communityRename.test.ts's version/baseSha CAS backend.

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
import { ActionableError } from '../../../../lib/debate/errors.js';

class CasMemBackend implements StorageBackend {
  files = new Map<string, string>();
  versions = new Map<string, string>();
  private seq = 0;
  /** Paths whose next N baseSha writes report WRITE_CONFLICT whatever the version. */
  forcedConflicts = new Map<string, number>();
  failWrite: ((p: string) => Error | null) | null = null;
  goneOnVersionedRead: string | null = null;
  norm(p: string) { return p.replace(/\\/g, '/'); }
  async readFile(p: string): Promise<string | null> { return this.files.get(this.norm(p)) ?? null; }
  async readFileWithVersion(p: string): Promise<{ content: string; version: string } | null> {
    const k = this.norm(p);
    const content = this.files.get(k);
    if (content === undefined) return null;
    return { content, version: this.versions.get(k) ?? '' };
  }
  async writeFile(p: string, c: string, opts?: { baseSha?: string }): Promise<{ version: string }> {
    const k = this.norm(p);
    const fail = this.failWrite?.(k);
    if (fail) throw fail;
    const forced = this.forcedConflicts.get(k) ?? 0;
    if (opts?.baseSha !== undefined && (forced > 0 || this.versions.get(k) !== opts.baseSha)) {
      if (forced > 0) {
        this.forcedConflicts.set(k, forced - 1);
        if (this.goneOnVersionedRead === k) { this.files.delete(k); this.versions.delete(k); }
      }
      throw Object.assign(new Error('precondition failed'), { code: 'WRITE_CONFLICT', statusCode: 409 });
    }
    this.files.set(k, c);
    const v = String(++this.seq);
    this.versions.set(k, v);
    return { version: v };
  }
  async listDirectory(dirPath: string): Promise<string[]> {
    const pre = this.norm(dirPath).replace(/\/$/, '') + '/';
    const s = new Set<string>();
    for (const k of this.files.keys()) if (k.startsWith(pre)) s.add(k.slice(pre.length).split('/')[0]);
    return [...s];
  }
  async deleteFile(p: string): Promise<void> { this.files.delete(this.norm(p)); this.versions.delete(this.norm(p)); }
  async fileExists(p: string): Promise<boolean> { return this.files.has(this.norm(p)); }
  async readBinaryFile(): Promise<Buffer | null> { return null; }
  async writeBinaryFile(): Promise<void> { /* stub */ }
  editRecords() { return [...this.files.keys()].filter(k => k.includes('/community/_edits/edit-')).sort(); }
}

type Kind = 'chats' | 'debates' | 'opeds' | 'inquiries';
const adminCtx = { principalName: 'jpsnover', idp: 'github', storageUserId: 'jpsnover', isAnonymous: false };
const DIRS: Record<Kind, [string, string]> = {
  chats: ['community/chats', 'chat-'], debates: ['community/debates', 'debate-'],
  opeds: ['community/opeds', 'oped-'], inquiries: ['community/inquiries', 'inquiry-'],
};
let dataRoot: string;
let mem: CasMemBackend;

const itemPath = (kind: Kind, id: string) => mem.norm(path.join(resolveDataPath(DIRS[kind][0]), `${DIRS[kind][1]}${id}.json`));
const put = (kind: Kind, id: string, body: Record<string, unknown>) => {
  const k = itemPath(kind, id);
  mem.files.set(k, JSON.stringify(body));
  mem.versions.set(k, 'v0');
};
const rename = (kind: Kind, id: string, title: string, opts: { by: string; reason?: string } = { by: 'github:12345' }) =>
  userContext.runWithUser(adminCtx, () => community.renameCommunityItem(kind, id, title, { topicId: 'ai-policy', ...opts }));
const caught = async (p: Promise<unknown>): Promise<ActionableError> => {
  try { await p; } catch (e) { return e as ActionableError; }
  throw new Error('expected a rejection');
};
const edits = () => mem.editRecords().map(k => JSON.parse(mem.files.get(k)!) as Record<string, unknown>);
const recs = (message: string | RegExp) => h.records.filter(r => (typeof message === 'string' ? r.message === message : message.test(String(r.message))));

beforeAll(() => {
  dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'commrn-char-'));
  process.env.AI_TRIAD_DATA_ROOT = dataRoot;
});
afterAll(() => {
  fs.rmSync(dataRoot, { recursive: true, force: true });
  delete process.env.AI_TRIAD_DATA_ROOT;
});
beforeEach(() => {
  h.records.length = 0;
  mem = new CasMemBackend();
  fileIO.setBackend(mem);
});
afterEach(() => { vi.restoreAllMocks(); });

describe('renameCommunityItem: input checks (t/2560 pins)', () => {
  it('a blank actor is refused with the audit-actor ActionableError, and nothing is written', async () => {
    put('debates', 'd1', { title: 'Old' });
    const err = await caught(rename('debates', 'd1', 'New', { by: '   ' }));
    expect(err).toBeInstanceOf(ActionableError);
    expect({ goal: err.goal, problem: err.problem, location: err.location, nextSteps: err.nextSteps }).toEqual({
      goal: 'Rename a community item',
      problem: 'No actor (`by`) was provided — an admin rename must be audited to a stableId',
      location: 'community.ts -> renameCommunityItem',
      nextSteps: ['Pass the authenticated admin\'s stableId (e.g. github:<id>) as `by`'],
    });
    expect(mem.editRecords()).toEqual([]);
  });

  it('a blank title is refused with its length, and nothing is written', async () => {
    put('debates', 'd1', { title: 'Old' });
    const err = await caught(rename('debates', 'd1', '   '));
    expect({ goal: err.goal, problem: err.problem, location: err.location, nextSteps: err.nextSteps }).toEqual({
      goal: 'Rename a community item',
      problem: 'Title must be 1-200 characters after trimming (got 0 characters)',
      location: 'community.ts -> renameCommunityItem',
      nextSteps: ['Provide a non-empty title of at most 200 characters'],
    });
    expect(mem.editRecords()).toEqual([]);
  });

  it('200 characters after trimming is accepted; 201 is refused', async () => {
    put('debates', 'd1', { title: 'Old' });
    await rename('debates', 'd1', `  ${'x'.repeat(200)}  `);
    expect(JSON.parse(mem.files.get(itemPath('debates', 'd1'))!).title).toBe('x'.repeat(200));
    const err = await caught(rename('debates', 'd1', 'y'.repeat(201)));
    expect(err.problem).toBe('Title must be 1-200 characters after trimming (got 201 characters)');
  });

  it('a missing item rejects with "Community item not found" and status 404; an unsafe id names "community id"', async () => {
    await expect(rename('debates', 'nope', 'New')).rejects.toMatchObject({ message: 'Community item not found', statusCode: 404 });
    await expect(rename('debates', '../evil', 'New')).rejects.toThrow(/community id/);
  });
});

describe('renameCommunityItem: the audit record (t/2560 pins)', () => {
  it('is community/_edits/edit-<uuid>.json, pretty-printed, with every field in order', async () => {
    put('debates', 'd2', { title: 'Old title' });
    await rename('debates', 'd2', ' New title ', { by: ' github:7 ', reason: 'typo' });
    const [file] = mem.editRecords();
    expect(file).toMatch(/\/community\/_edits\/edit-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.json$/);
    const text = mem.files.get(file)!;
    const rec = JSON.parse(text);
    expect(text).toBe(JSON.stringify(rec, null, 2));
    expect(Object.keys(rec)).toEqual(['id', 'type', 'by', 'at', 'from', 'to', 'reason']);
    expect(rec).toMatchObject({ id: 'd2', type: 'debates', by: 'github:7', from: 'Old title', to: 'New title', reason: 'typo' });
  });

  it('a field that is not a string is recorded as from: null; no reason is reason: null', async () => {
    put('debates', 'd3', { title: 42 });
    await rename('debates', 'd3', 'New');
    expect(edits()[0]).toMatchObject({ from: null, reason: null });
  });

  it('a failing audit write records an error and refuses the rename, leaving the item unchanged', async () => {
    put('debates', 'd4', { title: 'Old' });
    const before = mem.files.get(itemPath('debates', 'd4'));
    mem.failWrite = (p) => (p.includes('/community/_edits/') ? new TypeError('disk full') : null);
    const err = await caught(rename('debates', 'd4', 'New'));
    expect({ goal: err.goal, problem: err.problem, location: err.location, nextSteps: err.nextSteps }).toEqual({
      goal: 'Rename a community item',
      problem: 'Audit record write failed — refusing to rename without an audit trail: TypeError: disk full',
      location: 'community.ts -> renameCommunityItem',
      nextSteps: ['Retry the rename', 'Check storage backend health'],
    });
    expect(err.innerError).toBeInstanceOf(TypeError);
    expect(mem.files.get(itemPath('debates', 'd4'))).toBe(before);
    const r = recs('Community rename audit record write failed');
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ type: 'system.error', component: 'community', level: 'error', error: { name: 'TypeError', message: 'TypeError: disk full' } });
  });
});

describe('renameCommunityItem: the published-file write (t/2560 pins)', () => {
  it('two conflicts then success: lands on the third attempt with one audit record', async () => {
    put('debates', 'c1', { title: 'Old' });
    mem.forcedConflicts.set(itemPath('debates', 'c1'), 2);
    await rename('debates', 'c1', 'New');
    expect(JSON.parse(mem.files.get(itemPath('debates', 'c1'))!).title).toBe('New');
    expect(edits()).toHaveLength(1);
  });

  it('three conflicts exhaust the retries: the rename fails and a second, failed audit record names the first', async () => {
    put('debates', 'c2', { title: 'Old' });
    mem.forcedConflicts.set(itemPath('debates', 'c2'), 3);
    const err = await caught(rename('debates', 'c2', 'New'));
    expect({ goal: err.goal, problem: err.problem, location: err.location, nextSteps: err.nextSteps }).toEqual({
      goal: 'Rename a community item',
      problem: 'Rename did not land after 3 attempts: Error: CAS retries exhausted after 3 attempts',
      location: 'community.ts -> renameCommunityItem',
      nextSteps: ['Retry the rename', 'If persistent, check for concurrent writers or storage backend health'],
    });
    expect(JSON.parse(mem.files.get(itemPath('debates', 'c2'))!).title).toBe('Old');
    const all = edits();
    expect(all).toHaveLength(2);
    const first = all.find(e => !('outcome' in e))!;
    const failed = all.find(e => e.outcome === 'failed')!;
    const firstFile = mem.editRecords().find(k => JSON.parse(mem.files.get(k)!).outcome === undefined)!;
    expect(failed.relatedEdit).toBe(/edit-(.+)\.json$/.exec(firstFile)![1]);
    expect({ ...failed, outcome: undefined, relatedEdit: undefined }).toEqual({ ...first, outcome: undefined, relatedEdit: undefined });
  });

  it('a non-conflict write error stops at once, records an error, and fails the rename', async () => {
    put('debates', 'c3', { title: 'Old' });
    const target = itemPath('debates', 'c3');
    mem.failWrite = (p) => (p === target ? Object.assign(new RangeError('backend down'), { code: 'EIO' }) : null);
    const err = await caught(rename('debates', 'c3', 'New'));
    expect(err.problem).toBe('Rename did not land after 3 attempts: RangeError: backend down');
    expect(err.innerError).toBeInstanceOf(RangeError);
    const r = recs('Community rename write failed (not a CAS conflict)');
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ type: 'system.error', component: 'community', level: 'error', error: { name: 'RangeError', message: 'RangeError: backend down' } });
    expect(edits().filter(e => e.outcome === 'failed')).toHaveLength(1);
  });

  it('an item gone on the retry read records a WARN and fails the rename with its 404 error', async () => {
    put('debates', 'c4', { title: 'Old' });
    const target = itemPath('debates', 'c4');
    mem.forcedConflicts.set(target, 1);
    mem.goneOnVersionedRead = target;
    const err = await caught(rename('debates', 'c4', 'New'));
    expect(err.problem).toBe('Rename did not land after 3 attempts: Error: Community item disappeared during rename retry');
    expect((err.innerError as Error & { statusCode?: number }).statusCode).toBe(404);
    const r = recs('Community rename retry found the item gone');
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ type: 'system.error', component: 'community', level: 'warn', error: { name: 'Error', message: 'Community item disappeared during rename retry' } });
  });

  it('a successful rename logs "Community item renamed" with id, type and actor', async () => {
    const info = vi.spyOn(log.server, 'info');
    put('inquiries', 'q1', { title: 'Old' });
    await rename('inquiries', 'q1', 'New', { by: 'github:9' });
    expect(info).toHaveBeenCalledWith({ id: 'q1', type: 'inquiries', by: 'github:9' }, 'Community item renamed');
  });
});

describe('renameCommunityItem: the op-ed public share refresh (t/2560 pins)', () => {
  const registry = () => mem.norm(resolveDataPath('community/oped-shares.json'));
  const publicPath = (shareId: string) => mem.norm(path.join(resolveDataPath('public/opeds'), `${shareId}.json`));
  const OPED = { id: 'o1', topic: { final: 'T' }, short_title: 'Old', opeds: [{ pov: 'accelerationist', headline: 'H', body: 'B' }] };

  it('an op-ed that was never shared gets no public copy and no WARN', async () => {
    const warn = vi.spyOn(log.server, 'warn');
    put('opeds', 'o1', OPED);
    await rename('opeds', 'o1', 'New');
    expect([...mem.files.keys()].some(k => k.includes('/public/opeds/'))).toBe(false);
    expect(warn).not.toHaveBeenCalled();
    expect(h.records).toEqual([]);
  });

  it('a shared op-ed has its public copy rewritten in place', async () => {
    put('opeds', 'o1', OPED);
    mem.files.set(registry(), JSON.stringify({ o1: { shareId: 'share-1', submittedBy: 'alice' } }));
    mem.files.set(publicPath('share-1'), 'STALE');
    await rename('opeds', 'o1', 'New');
    expect(mem.files.get(publicPath('share-1'))).not.toBe('STALE');
    expect(h.records).toEqual([]);
  });

  it('a shared op-ed that cannot be re-read WARNs and records it, and the rename still stands', async () => {
    const warn = vi.spyOn(log.server, 'warn');
    put('opeds', 'o2', { id: 'o2', short_title: 'Old' }); // no voices: getCommunityOpEd reports { found: false, reason: 'empty' }
    mem.files.set(registry(), JSON.stringify({ o2: { shareId: 'share-2', submittedBy: 'alice' } }));
    await rename('opeds', 'o2', 'New');
    expect(JSON.parse(mem.files.get(itemPath('opeds', 'o2'))!).short_title).toBe('New');
    expect(warn).toHaveBeenCalledWith({ id: 'o2', reason: 'empty' }, 'Could not re-read a just-renamed community op-ed to refresh its public share (best-effort)');
    expect(h.records).toEqual([{
      type: 'system.error', component: 'community', level: 'warn',
      message: 'Could not re-read community op-ed o2 to refresh its public share after rename — the public copy may show the old topic',
      error: { name: 'Error', message: 'getCommunityOpEd: empty', stack: undefined },
    }]);
  });

  it('a failing public write WARNs and records it, and the rename still stands', async () => {
    const warn = vi.spyOn(log.server, 'warn');
    put('opeds', 'o3', { ...OPED, id: 'o3' });
    mem.files.set(registry(), JSON.stringify({ o3: { shareId: 'share-3', submittedBy: 'alice' } }));
    mem.failWrite = (p) => (p.includes('/public/opeds/') ? new SyntaxError('public write boom') : null);
    await rename('opeds', 'o3', 'New');
    expect(JSON.parse(mem.files.get(itemPath('opeds', 'o3'))!).short_title).toBe('New');
    expect(warn).toHaveBeenCalledWith({ id: 'o3', err: expect.any(SyntaxError) }, 'Failed to refresh the public share for a renamed community op-ed (best-effort)');
    const r = recs(/^Failed to refresh the public share for renamed community op-ed o3/);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({
      type: 'system.error', component: 'community', level: 'warn',
      message: 'Failed to refresh the public share for renamed community op-ed o3 — the public copy may show the old topic until the next refresh',
      error: { name: 'SyntaxError', message: 'SyntaxError: public write boom' },
    });
  });
});
