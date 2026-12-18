// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node

/** t/2538: the chat backfill CLI's own parts: the blob store, the draft call, the readable list, the plan files and the apply/rollback path with a fake store. */

import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ActionableError } from '../../../../lib/debate/errors.js';
import type { ContainerClient } from '@azure/storage-blob';
import { chatBlobStore, describeFailure, openStore, reportFatal, makeChatDraft, readableList, writePlanFiles, runApply, runRollback } from '../storage/chatTitleBackfillCli.js';
import { chatDryRun, type ChatPlan } from '../storage/chatTitleBackfill.js';
import { SpendMeter, sha256 } from '../storage/debateTitleBackfill.js';
import { excludeSetHash } from '../storage/debateTitleBackfillGuards.js';

const LONG = 'What requirements should communities place on datacenters that want to connect to the local grid and use its water?';
const chat = (id: string, o: Record<string, unknown> = {}): string => JSON.stringify({ id, title: `${LONG.slice(0, 57)}...`, topic: LONG, mode: 'ask', transcript: [{ speaker: 'user', content: 'hi' }], ...o }, null, 2) + '\n';
async function* files(items: Array<{ key: string; raw: string }>) { for (const i of items) yield i; }
const meter = () => new SpendMeter(1, { inputPer1M: 1, outputPer1M: 1 });

let dirs: string[] = [];
afterEach(() => { vi.restoreAllMocks(); for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); dirs = []; });

function fakeContainer(blobs: Record<string, string>, uploads: Array<{ name: string; ifMatch?: string }> = [], failWith?: number): ContainerClient {
  return {
    async *listBlobsFlat() { for (const name of Object.keys(blobs)) yield { name }; },
    getBlobClient: (name: string) => ({ download: async () => ({ etag: `etag-${name}`, readableStreamBody: (async function* () { yield Buffer.from(blobs[name] as string); })() }) }),
    getBlockBlobClient: (name: string) => ({
      upload: async (_b: Buffer, _n: number, o: { conditions: { ifMatch: string } }) => {
        if (failWith) throw Object.assign(new Error('x'), { statusCode: failWith });
        uploads.push({ name, ifMatch: o.conditions.ifMatch });
      },
    }),
  } as unknown as ContainerClient;
}

describe('chatBlobStore', () => {
  it('lists only community/chats/chat-*.json (not the index or other files) and writes with If-Match', async () => {
    const uploads: Array<{ name: string; ifMatch?: string }> = [];
    const store = chatBlobStore(fakeContainer({ 'community/chats/chat-a.json': chat('a'), 'community/chats/index.json': '[]', 'community/chats/chat-a.json.bak': '{}', 'community/debates/debate-x.json': '{}' }, uploads));
    const keys: string[] = [];
    for await (const f of store.list()) keys.push(f.key);
    expect(keys).toEqual(['community/chats/chat-a.json']);
    expect(await store.write('community/chats/chat-a.json', '', 'next')).toBe(true);
    expect(uploads).toEqual([{ name: 'community/chats/chat-a.json', ifMatch: 'etag-community/chats/chat-a.json' }]);
    expect(await store.write('community/chats/never-read.json', '', 'next')).toBe(false); // no etag read: refuse, never an unconditional write
  });
  it('a 412 is a conflict (false); any other failure is thrown', async () => {
    const blobs = { 'community/chats/chat-a.json': chat('a') };
    const s412 = chatBlobStore(fakeContainer(blobs, [], 412));
    for await (const _ of s412.list()) { /* read the etag */ }
    expect(await s412.write('community/chats/chat-a.json', '', 'n')).toBe(false);
    const s500 = chatBlobStore(fakeContainer(blobs, [], 500));
    for await (const _ of s500.list()) { /* read the etag */ }
    await expect(s500.write('community/chats/chat-a.json', '', 'n')).rejects.toBeTruthy();
  });
});

describe('makeChatDraft', () => {
  it('drafts a chat title (kind chat, cap 48) and passes the served model through; null when nothing is drafted', async () => {
    const prompts: string[] = [];
    const draft = makeChatDraft((async (p: string) => { prompts.push(p); return { text: '{"title":"Datacenter rules for local grids"}', model: 'gemini-2.5-flash-lite' }; }) as never);
    const out = await draft({ chatId: 'c1', topicText: LONG });
    expect(out).toEqual({ title: 'Datacenter rules for local grids', provenance: 'ai-drafted', model: 'gemini-2.5-flash-lite' });
    expect(prompts).toHaveLength(1);
    expect(await draft({ chatId: 'c2', topicText: 'short topic' })).toBeNull();
  });
});

async function plan(): Promise<{ plan: ChatPlan; raws: Record<string, string> }> {
  const raws: Record<string, string> = { ka: chat('a'), kb: chat('b'), kc: chat('c'), kd: chat('d', { title_provenance: 'human-edited' }) };
  const p = await chatDryRun({
    files: files(Object.entries(raws).map(([key, raw]) => ({ key, raw }))), draft: async (t) => ({ title: `T ${t.chatId}`, provenance: 'ai-drafted', model: 'gemini-2.5-flash-lite' }),
    meter: meter(), ticket: 't/2538', store: 'prod', model: 'gemini-2.5-flash-lite',
  });
  return { plan: p, raws };
}

describe('the plan files and the readable list', () => {
  it('writePlanFiles writes the plan, a frozen record with hashes only, and the list with the full topic and the proposed title', async () => {
    const { plan: p } = await plan();
    const dir = fs.mkdtempSync(path.join(os.homedir(), '.t2538-files-')); dirs.push(dir);
    writePlanFiles(dir, 'prod', p, new Map(p.entries.map((e) => [e.keySha256, LONG])));
    const frozen = JSON.parse(fs.readFileSync(path.join(dir, 'frozen-chats.json'), 'utf8')) as { sha256: string; plan_file_sha256: string; targets: string[] };
    expect(frozen.sha256).toBe(p.planSha256);
    expect(frozen.plan_file_sha256).toBe(sha256(fs.readFileSync(path.join(dir, 'plan-chats.json'), 'utf8')));
    expect(JSON.stringify(frozen)).not.toContain(LONG.slice(0, 20)); // the frozen record is hashes only
    const list = fs.readFileSync(path.join(dir, 'list-chats.md'), 'utf8');
    expect(list).toContain(LONG);
    expect(list).toContain('proposed short title');
    expect(list).toContain('T a');
    expect(readableList(p, new Map())).toContain(p.planSha256);
  });
});

describe('runApply and runRollback with a fake store', () => {
  async function setup() {
    const { plan: p, raws } = await plan();
    const dir = fs.mkdtempSync(path.join(os.homedir(), '.t2538-apply-')); dirs.push(dir);
    const planText = JSON.stringify(p, null, 2) + '\n';
    const planFile = path.join(dir, 'plan.json'); const frozenFile = path.join(dir, 'frozen.json');
    fs.writeFileSync(planFile, planText, 'utf8');
    fs.writeFileSync(frozenFile, JSON.stringify({ sha256: p.planSha256, plan_file_sha256: sha256(planText), area: 'chats' }), 'utf8');
    const m = new Map(Object.entries(raws)); const writes: string[] = [];
    const store = {
      list: () => files([...m].map(([key, raw]) => ({ key, raw }))),
      write: async (key: string, expected: string, next: string) => { if (m.get(key) !== expected) return false; m.set(key, next); writes.push(key); return true; },
    };
    const argv = (extra: string[] = [], excl: string[] = []) => ['apply', '--plan', planFile, '--frozen', frozenFile, '--go', 't/2538#test', '--expect-sha256', p.planSha256, '--backup-dir', path.join(dir, 'backups'), '--expect-exclude-sha256', excludeSetHash(excl), ...extra];
    return { p, raws, m, writes, store, argv, dir };
  }

  it('writes exactly the three planned chats, never the human-edited one, and a rollback restores the bytes', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const { raws, m, writes, store, argv, dir } = await setup();
    await runApply(argv(), store);
    expect(writes.sort()).toEqual(['ka', 'kb', 'kc']);
    expect(m.get('kd')).toBe(raws.kd);
    expect(JSON.parse(m.get('ka') as string)).toMatchObject({ short_title: 'T a', title_provenance: 'ai-drafted', title_model: 'gemini-2.5-flash-lite' });
    await runRollback(['rollback', '--go', 't/2538#test', '--backup-dir', path.join(dir, 'backups')], store);
    expect([m.get('ka'), m.get('kb'), m.get('kc')]).toEqual([raws.ka, raws.kb, raws.kc]);
  });
  it('a canary (--only) writes just that entry, and an --exclude key is left alone', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const one = await setup();
    await runApply(one.argv(['--only', sha256('kb')]), one.store);
    expect(one.writes).toEqual(['kb']);
    const two = await setup();
    const x = sha256('kc');
    await runApply(two.argv(['--exclude-key-sha256', x], [x]), two.store);
    expect(two.writes.sort()).toEqual(['ka', 'kb']);
  });
  it('refuses a wrong plan hash before any write', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const { store, argv, writes } = await setup();
    await expect(runApply(argv().map((a) => (/^[0-9a-f]{64}$/.test(a) && a !== excludeSetHash([]) ? 'f'.repeat(64) : a)), store)).rejects.toBeTruthy();
    expect(writes).toEqual([]);
  });
});

describe('describeFailure', () => {
  it('prints an ActionableError message, but only the class and HTTP status of any other error', () => {
    expect(describeFailure(new ActionableError({ goal: 'g', problem: 'our own words', location: 'l', nextSteps: ['n'] }))).toContain('our own words');
    const azure = Object.assign(new Error('GET https://acct.blob.core.windows.net/community?sig=SECRET request-id 123'), { statusCode: 403 });
    const out = describeFailure(azure);
    expect(out).toContain('Error (HTTP 403)');
    expect(out).not.toMatch(/SECRET|blob\.core|request-id/);
    expect(describeFailure('a string')).not.toContain('a string');
  });
});

describe('openStore', () => {
  it('refuses anything but --store prod before it touches Azure', () => {
    expect(() => openStore(['dry-run'])).toThrow(/--store prod is required/);
    expect(() => openStore(['dry-run', '--store', 'desktop'])).toThrow(/--store prod is required/);
  });
});

describe('describeFailure and reportFatal: the gaps Quality named on #7901', () => {
  it('reads the HTTP status from `statusCode` (Azure) or from `status` (a provider), and omits it when it is not a number', () => {
    expect(describeFailure(Object.assign(new Error('x'), { status: 429 }))).toContain('(HTTP 429)');
    expect(describeFailure(Object.assign(new Error('x'), { statusCode: 403, status: 500 }))).toContain('(HTTP 403)'); // statusCode wins
    expect(describeFailure(Object.assign(new Error('x'), { status: '503' }))).not.toContain('HTTP');
    expect(describeFailure(new Error('x'))).not.toContain('HTTP');
  });
  it('prints the error class name (a subclass keeps its own), and the type of a non-error', () => {
    class RestError extends Error {}
    expect(describeFailure(new RestError('secret'))).toMatch(/^RestError:/);
    expect(describeFailure(new TypeError('secret'))).toMatch(/^TypeError:/);
    expect(describeFailure(42)).toMatch(/^number:/);
    expect(describeFailure(null)).toMatch(/^object:/);
  });
  it('the top-level handler prints exactly one line, describeFailure of the error, and exits 1', () => {
    const printed: string[] = []; const codes: number[] = [];
    reportFatal(Object.assign(new Error('GET https://acct.blob.core.windows.net/x?sig=SECRET'), { statusCode: 500 }), (l) => printed.push(l), (c) => codes.push(c));
    expect(printed).toEqual(['Error (HTTP 500): the run stopped on an unexpected error; the details are not printed']);
    expect(codes).toEqual([1]);
  });
});
