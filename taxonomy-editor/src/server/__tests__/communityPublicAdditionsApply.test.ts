// @vitest-environment node
// t/1838 step 2: freeze, apply, rollback and recount of the public additions over an in-memory backend. Pins: the go is bound to the
// frozen record's hash and the taxonomy ids; a debate that changed since the freeze is skipped; only the missing keys are added and the
// rest of the blob is untouched; prior bytes are saved first and a rollback restores them exactly; a failed read-back puts the item back
// and stops the run; a dry run writes nothing.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

const files = new Map<string, string>();
const ctl = vi.hoisted(() => ({ writes: 0, corrupt: false }));
const norm = (p: string) => p.replace(/\\/g, '/');
const sha = (s: string) => crypto.createHash('sha1').update(`blob ${Buffer.byteLength(s)}\0${s}`).digest('hex');

vi.mock('../storage/fileIO.js', () => ({
  assertSafeId: (id: string, label: string) => { if (!id || id.includes('..') || id.includes('/')) throw new Error(`Unsafe ${label}: ${id}`); },
  getUserContentBackend: () => ({}),
}));
vi.mock('../config.js', () => ({ resolveDataPath: (p: string) => `/data/${p}` }));
vi.mock('../logger.js', () => ({ log: { server: { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() } } }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

import {
  freezePublicAdditions, applyPublicAdditions, rollbackPublicAdditions, recountPublicAdditions, sha256, RECORDS_FILE, type FrozenRecord,
} from '../community/communityPublicAdditionsApply.js';
import { assertKnownFlags } from '../community/communityPublicAdditionsCliArgs.js';
import type { StorageBackend } from '../storage/storageBackend.js';

const backend = {
  async readFile(p: string) { return files.get(norm(p)) ?? null; },
  async readFileWithVersion(p: string) { const c = files.get(norm(p)); return c === undefined ? null : { content: c, version: sha(c) }; },
  async writeFile(p: string, content: string, opts?: { baseSha?: string }) {
    const cur = files.get(norm(p));
    if (opts?.baseSha !== undefined && cur !== undefined && sha(cur) !== opts.baseSha) throw Object.assign(new Error('conflict'), { code: 'WRITE_CONFLICT' });
    ctl.writes++;
    const tamper = ctl.corrupt && norm(p).includes('/debates/');
    if (tamper) ctl.corrupt = false; // one-shot: the restore after it must land
    const stored = tamper ? content.replace('"title": "T"', '"title": "TAMPERED"') : content;
    files.set(norm(p), stored);
    return { version: sha(stored) };
  },
  async listDirectory(dir: string) { const pre = `${norm(dir)}/`; return [...files.keys()].filter(k => k.startsWith(pre)).map(k => k.slice(pre.length)); },
} as unknown as StorageBackend;

const PUB = new Set(['x-1']);
const deb = (id: string, orig: string, extra: Record<string, unknown> = {}) => files.set(`community/debates/debate-${id}.json`, JSON.stringify({
  id, title: 'T', updated_at: '2026-01-02T00:00:00Z', transcript: [{ id: 'e1', speaker: 'safetyist', content: 'Hi.' }],
  community_metadata: { approved_at: '2026-02-01T00:00:00Z', original_id: orig }, ...extra,
}, null, 2));
const sub = (id: string, orig: string, data: Record<string, unknown>) =>
  files.set(`community/_submissions/sub-${id}.json`, JSON.stringify({ id, type: 'debate', originalId: orig, status: 'approved', data }));
const RICH = { commitments: { safetyist: { asserted: ['a'] } }, exclude_greatest_hits: true, gap_injections: [1, 2] };
const read = (id: string) => files.get(`community/debates/debate-${id}.json`) as string;

let prior: string;
beforeEach(() => {
  files.clear(); ctl.writes = 0; ctl.corrupt = false;
  prior = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-test-'));
  deb('d1', 'o1'); sub('s1', 'o1', RICH);
  deb('d2', 'o2'); sub('s2', 'o2', RICH);
  deb('d3', 'o3'); // no source
  deb('d4', 'o4', { exclude_greatest_hits: true, commitments: { safetyist: { asserted: ['a'] } }, gap_injections_count: 2 }); sub('s4', 'o4', RICH); // already complete
});
afterEach(() => { fs.rmSync(prior, { recursive: true, force: true }); });

async function freeze(): Promise<{ text: string; rec: FrozenRecord; go: string }> {
  const { record } = await freezePublicAdditions(backend, PUB);
  const text = JSON.stringify(record, null, 2);
  return { text, rec: record, go: sha256(text) };
}

describe('freeze', () => {
  it('freezes only the recoverable debates, binds hashes, and excludes the rest with a reason', async () => {
    const { record, excluded } = await freezePublicAdditions(backend, PUB);
    expect(record.items.map(i => i.id)).toEqual(['d1', 'd2']);
    expect(record.items[0].keys).toEqual(['commitments', 'exclude_greatest_hits', 'gap_injections_count']);
    expect(record.items[0].priorSha256).toBe(sha256(read('d1')));
    expect(Object.fromEntries(excluded.map(e => [e.id, e.reason]))).toEqual({ d3: 'no_source', d4: 'already_complete' });
    expect(ctl.writes).toBe(0);
  });
});

describe('freeze filters (the canary, then the rest)', () => {
  it('only freezes just the canary; except freezes the rest; each record is applied on its own hash', async () => {
    const canary = await freezePublicAdditions(backend, PUB, 'src', { only: new Set(['d1']) });
    expect(canary.record.items.map(i => i.id)).toEqual(['d1']);
    expect(canary.excluded.find(e => e.id === 'd2')?.reason).toBe('not_in_this_record');
    const rest = await freezePublicAdditions(backend, PUB, 'src', { except: new Set(['d1']) });
    expect(rest.record.items.map(i => i.id)).toEqual(['d2']);
    const text = JSON.stringify(canary.record, null, 2);
    const s = await applyPublicAdditions(backend, { frozenText: text, goHash: sha256(text), published: PUB, priorDir: prior, dryRun: false });
    expect(s.counts).toEqual({ written: 1 });
    expect(JSON.parse(read('d2')).commitments).toBeUndefined();
  });
  it('refuses an only-id that is not recoverable', async () => {
    await expect(freezePublicAdditions(backend, PUB, 'src', { only: new Set(['d1', 'd3']) })).rejects.toThrow();
  });
});

describe('apply', () => {
  it('writes only the missing keys, saves prior bytes first, and a recount shows all complete', async () => {
    const { text, rec, go } = await freeze();
    const before = JSON.parse(read('d1')) as Record<string, unknown>;
    const beforeRaw = read('d1');
    const s = await applyPublicAdditions(backend, { frozenText: text, goHash: go, published: PUB, priorDir: prior, dryRun: false });
    expect(s.counts).toEqual({ written: 2 });
    const after = JSON.parse(read('d1')) as Record<string, unknown>;
    const { commitments, exclude_greatest_hits, gap_injections_count, ...rest } = after;
    expect(rest).toEqual(before); // nothing else changed (updated_at, community_metadata included)
    expect([commitments !== undefined, exclude_greatest_hits, gap_injections_count]).toEqual([true, true, 2]);
    expect(fs.readFileSync(path.join(prior, 'd1.prior.json'), 'utf8')).toBe(beforeRaw);
    expect(read('d3')).toContain('"id": "d3"'); expect(JSON.parse(read('d3')).commitments).toBeUndefined();
    const recount = await recountPublicAdditions(backend, rec, PUB);
    expect(recount.counts).toEqual({ already_complete: 2 });
  });

  it('a dry run writes nothing and leaves no records file', async () => {
    const { text, go } = await freeze();
    const s = await applyPublicAdditions(backend, { frozenText: text, goHash: go, published: PUB, priorDir: prior, dryRun: true });
    expect(s.counts).toEqual({ would_write: 2 });
    expect(ctl.writes).toBe(0);
    expect(fs.existsSync(path.join(prior, RECORDS_FILE))).toBe(false);
  });

  it('refuses a wrong go hash, other taxonomy ids, and a prior dir that already has records', async () => {
    const { text, go } = await freeze();
    await expect(applyPublicAdditions(backend, { frozenText: text, goHash: 'f'.repeat(64), published: PUB, priorDir: prior, dryRun: false })).rejects.toThrow();
    await expect(applyPublicAdditions(backend, { frozenText: text, goHash: go, published: new Set(['x-1', 'x-2']), priorDir: prior, dryRun: false })).rejects.toThrow();
    fs.writeFileSync(path.join(prior, RECORDS_FILE), '{}');
    await expect(applyPublicAdditions(backend, { frozenText: text, goHash: go, published: PUB, priorDir: prior, dryRun: false })).rejects.toThrow();
    expect(ctl.writes).toBe(0);
  });

  it('skips a debate whose stored bytes changed since the freeze', async () => {
    const { text, go } = await freeze();
    files.set('community/debates/debate-d2.json', JSON.stringify({ ...JSON.parse(read('d2')), title: 'Edited' }, null, 2));
    const s = await applyPublicAdditions(backend, { frozenText: text, goHash: go, published: PUB, priorDir: prior, dryRun: false });
    expect(s.counts).toEqual({ written: 1, skipped_changed_since_freeze: 1 });
    expect(JSON.parse(read('d2')).commitments).toBeUndefined();
  });

  it('puts the item back and stops when the read-back differs', async () => {
    const { text, go } = await freeze();
    const beforeRaw = read('d1');
    ctl.corrupt = true;
    const s = await applyPublicAdditions(backend, { frozenText: text, goHash: go, published: PUB, priorDir: prior, dryRun: false });
    expect(s.stopped).toBe(true);
    expect(Object.keys(s.counts).length).toBe(1);
    expect(s.counts).toEqual({ restored_after_failed_verify: 1 });
    expect(s.records.length).toBe(1); // d2 was never attempted
    expect(read('d1')).toBe(beforeRaw);
  });
});

describe('rollback', () => {
  it('restores the exact prior bytes, and skips an item edited since', async () => {
    const { text, go } = await freeze();
    const raw1 = read('d1');
    const raw2 = read('d2');
    await applyPublicAdditions(backend, { frozenText: text, goHash: go, published: PUB, priorDir: prior, dryRun: false });
    files.set('community/debates/debate-d2.json', `${read('d2')}\n`); // edited after the apply
    const dry = await rollbackPublicAdditions(backend, { priorDir: prior, dryRun: true });
    expect(dry.counts).toEqual({ would_restore: 1, skipped_changed_since: 1 });
    const r = await rollbackPublicAdditions(backend, { priorDir: prior, dryRun: false });
    expect(r.counts).toEqual({ restored: 1, skipped_changed_since: 1 });
    expect(r.failed).toBe(false);
    expect(read('d1')).toBe(raw1);
    expect(read('d2')).not.toBe(raw2);
  });
});

describe('a crash between the intent record and the write', () => {
  it('rollback reports the leftover intent entry for hand checking and fails the run', async () => {
    fs.writeFileSync(path.join(prior, RECORDS_FILE), JSON.stringify({ goHash: 'x', records: [{ id: 'd1', outcome: 'intent', priorVersion: 'v', priorSha256: 'h' }] }));
    const r = await rollbackPublicAdditions(backend, { priorDir: prior, dryRun: false });
    expect(r.counts).toEqual({ intent_unresolved: 1 });
    expect(r.failed).toBe(true);
  });
});

describe('assertKnownFlags', () => {
  it('refuses a misspelled boolean and a value flag with no value', () => {
    const argv = (...a: string[]) => ['node', 'cli', 'apply', ...a];
    expect(() => assertKnownFlags(argv('--dry-run', '--account-url', 'u'), ['account-url'], ['dry-run'])).not.toThrow();
    expect(() => assertKnownFlags(argv('--dryrun'), ['account-url'], ['dry-run'])).toThrow();
    expect(() => assertKnownFlags(argv('--dry-run=true'), ['account-url'], ['dry-run'])).toThrow();
    expect(() => assertKnownFlags(argv('--account-url'), ['account-url'], ['dry-run'])).toThrow();
  });
});
