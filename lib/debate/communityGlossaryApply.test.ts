// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyGlossaries, rollbackApplied, assertDurableDir, loadApplyRecords, type ApplyDeps, type ApplyEntry, type FreshPlanRow, type SetResult } from './communityGlossaryApply.js';

/** In-memory community store with a version per item; set() mimics setCommunityDebateGlossary. */
function makeStore(items: Record<string, Record<string, unknown>>) {
  const files = new Map<string, { raw: string; v: number }>();
  for (const [id, item] of Object.entries(items)) files.set(id, { raw: JSON.stringify(item, null, 2), v: 1 });
  const ver = (id: string): string => `v${files.get(id)!.v}`;
  const calls: { id: string; expectedVersion: string; overwrite: boolean }[] = [];
  const behave: { unverified?: Set<string>; failRestore?: boolean; editAfterWrite?: Set<string> } = {};
  const deps: ApplyDeps = {
    set: async (id, glossary, o): Promise<SetResult> => {
      calls.push({ id, expectedVersion: o.expectedVersion, overwrite: o.overwrite });
      const f = files.get(id);
      if (!f) return { outcome: 'skipped', reason: 'not_found' };
      if (ver(id) !== o.expectedVersion) return { outcome: 'skipped', reason: 'conflict' };
      const priorRaw = f.raw;
      const priorVersion = ver(id);
      const item = JSON.parse(f.raw);
      item.glossary = glossary;
      f.raw = JSON.stringify(item, null, 2); f.v += 1;
      if (behave.editAfterWrite?.has(id)) f.v += 1; // someone else wrote right after
      return { outcome: 'written', priorVersion, newVersion: `v${files.get(id)!.v - (behave.editAfterWrite?.has(id) ? 1 : 0)}`, priorRaw, verified: !behave.unverified?.has(id) };
    },
    read: async id => { const f = files.get(id); return f ? { raw: f.raw, version: ver(id) } : null; },
    restore: async (id, raw, expected) => {
      if (behave.failRestore) throw new Error('storage down');
      const f = files.get(id)!;
      if (ver(id) !== expected) throw new Error('WRITE_CONFLICT');
      f.raw = raw; f.v += 1;
      return { version: ver(id) };
    },
    publicGlossary: async id => { const g = JSON.parse(files.get(id)!.raw).glossary; return g ? { found: true, version: ver(id), generated: g.entries, admin: [] } : { found: true, version: ver(id), generated: [], admin: [] }; },
  };
  return { files, calls, behave, deps, ver };
}

const GL = (id: string) => ({ schema_version: 1, debate_id: id, entries: [{ id: 'g-a', term: 'a' }] });
const entry = (id: string, sha = 'sha-' + id): ApplyEntry => ({ id, transcriptSha: sha, glossary: GL(id), source: 'frozen' });
const row = (id: string, version: string, over: Partial<FreshPlanRow> = {}): FreshPlanRow => ({ id, version, transcriptSha: 'sha-' + id, hasGlossary: false, roundTrips: true, ...over });

describe('applyGlossaries', () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cga-')); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });
  const opts = () => ({ priorDir: dir, allowTempPriorDir: true });

  it('writes with the plan version pinned and overwrite false, saves priorRaw per item, verifies publicly', async () => {
    const s = makeStore({ a: { id: 'a', transcript: [] }, b: { id: 'b', transcript: [] } });
    const before = s.files.get('a')!.raw;
    const rep = await applyGlossaries([entry('a'), entry('b')], [row('a', 'v1'), row('b', 'v1')], s.deps, opts());
    expect(rep.stopped).toBe(false);
    expect(rep.counts).toEqual({ written: 2 });
    expect(s.calls).toEqual([{ id: 'a', expectedVersion: 'v1', overwrite: false }, { id: 'b', expectedVersion: 'v1', overwrite: false }]);
    expect(fs.readFileSync(path.join(dir, 'a.prior.json'), 'utf8')).toBe(before);
    expect(rep.records[0]).toMatchObject({ outcome: 'written', priorVersion: 'v1', newVersion: 'v2', verified: true, publicVerified: true });
  });
  it('skips (never writes) a debate whose plan row is missing, transcript changed, already has a glossary, or does not round-trip', async () => {
    const s = makeStore({ a: {}, b: {}, c: {}, d: {}, e: {} });
    const rep = await applyGlossaries(
      [entry('a'), entry('b'), entry('c'), entry('d'), entry('e')],
      [row('b', 'v1', { transcriptSha: 'other' }), row('c', 'v1', { hasGlossary: true }), row('d', 'v1', { roundTrips: false }), row('e', 'v1')],
      s.deps, opts());
    expect(rep.records.map(r => r.outcome)).toEqual(['skipped_not_in_plan', 'skipped_transcript_changed', 'skipped_has_glossary', 'skipped_not_round_trip', 'written']);
    expect(s.calls.map(c => c.id)).toEqual(['e']);
  });
  it('a plan version that no longer matches the item is skipped BEFORE any write, recorded, and the run goes on', async () => {
    const s = makeStore({ a: {}, b: {} });
    s.files.get('a')!.v = 5;
    const rep = await applyGlossaries([entry('a'), entry('b')], [row('a', 'v1'), row('b', 'v1')], s.deps, opts());
    expect(rep.records[0]).toMatchObject({ outcome: 'skipped_changed_before_write', priorVersion: 'v5' });
    expect(rep.records[1].outcome).toBe('written');
    expect(rep.stopped).toBe(false);
    expect(s.calls.map(c => c.id)).toEqual(['b']);
  });
  it('stops at the first verified:false, restores from priorRaw after a re-read, and writes nothing further', async () => {
    const s = makeStore({ a: { id: 'a' }, b: { id: 'b' }, c: { id: 'c' } });
    s.behave.unverified = new Set(['b']);
    const beforeB = s.files.get('b')!.raw;
    const rep = await applyGlossaries([entry('a'), entry('b'), entry('c')], [row('a', 'v1'), row('b', 'v1'), row('c', 'v1')], s.deps, opts());
    expect(rep.stopped).toBe(true);
    expect(rep.records.map(r => r.outcome)).toEqual(['written', 'stopped_unverified_restored']);
    expect(s.files.get('b')!.raw).toBe(beforeB);
    expect(s.calls.map(c => c.id)).toEqual(['a', 'b']);
    expect(JSON.parse(s.files.get('a')!.raw).glossary).toBeDefined();
  });
  it('does NOT restore over a later edit by someone else: it re-reads first and reports', async () => {
    const s = makeStore({ a: { id: 'a' } });
    s.behave.unverified = new Set(['a']);
    s.behave.editAfterWrite = new Set(['a']);
    const rep = await applyGlossaries([entry('a')], [row('a', 'v1')], s.deps, opts());
    expect(rep.records[0].outcome).toBe('stopped_unverified_changed_by_other');
    expect(JSON.parse(s.files.get('a')!.raw).glossary).toBeDefined(); // untouched
  });
  it('reports a failed restore', async () => {
    const s = makeStore({ a: {} });
    s.behave.unverified = new Set(['a']);
    s.behave.failRestore = true;
    const rep = await applyGlossaries([entry('a')], [row('a', 'v1')], s.deps, opts());
    expect(rep.records[0].outcome).toBe('stopped_restore_failed');
    expect(rep.stopped).toBe(true);
  });
  it('dry run calls nothing and writes no files', async () => {
    const s = makeStore({ a: {} });
    const rep = await applyGlossaries([entry('a')], [row('a', 'v1')], s.deps, { ...opts(), dryRun: true });
    expect(rep.records[0].outcome).toBe('dry_run');
    expect(s.calls).toEqual([]);
    expect(fs.readdirSync(dir)).toEqual([]);
  });
  it('refuses a temp prior-bytes directory unless the test seam is on', async () => {
    const s = makeStore({ a: {} });
    expect(() => assertDurableDir(path.join(os.tmpdir(), 'x'))).toThrow(/temp location/);
    // 'C:/tmp' is a drive path only on Windows; on Linux it resolves under the cwd and is not a temp location.
    if (process.platform === 'win32') expect(() => assertDurableDir('C:/tmp/x')).toThrow(/temp location/);
    await expect(applyGlossaries([entry('a')], [row('a', 'v1')], s.deps, { priorDir: path.join(os.tmpdir(), 'x') })).rejects.toThrow(/temp location/);
    expect(s.calls).toEqual([]);
  });
});

describe('rollbackApplied', () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgr-')); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  it('restores each written item to its exact prior bytes, and leaves an item edited since alone', async () => {
    const s = makeStore({ a: { id: 'a' }, b: { id: 'b' }, c: { id: 'c' } });
    const orig = { a: s.files.get('a')!.raw, b: s.files.get('b')!.raw, c: s.files.get('c')!.raw };
    const rep = await applyGlossaries([entry('a'), entry('b'), entry('c')], [row('a', 'v1'), row('b', 'v1'), row('c', 'v1')], s.deps, { priorDir: dir, allowTempPriorDir: true });
    s.files.get('b')!.v += 1; // edited after the apply
    const out = await rollbackApplied(rep.records, s.deps, dir);
    expect(out.map(o => `${o.id}:${o.outcome}`)).toEqual(['a:restored', 'b:skipped_changed_since', 'c:restored']);
    expect(s.files.get('a')!.raw).toBe(orig.a);
    expect(s.files.get('c')!.raw).toBe(orig.c);
    expect(JSON.parse(s.files.get('b')!.raw).glossary).toBeDefined();
  });
  it('stops at the first failed restore (no retry, later items not attempted), and passes restore only the saved bytes and its own newVersion', async () => {
    const s = makeStore({ a: { id: 'a' }, b: { id: 'b' }, c: { id: 'c' } });
    const rep = await applyGlossaries([entry('a'), entry('b'), entry('c')], [row('a', 'v1'), row('b', 'v1'), row('c', 'v1')], s.deps, { priorDir: dir, allowTempPriorDir: true });
    const seen: { id: string; raw: string; expected: string }[] = [];
    const deps: ApplyDeps = { ...s.deps, restore: async (id, raw, expected) => { seen.push({ id, raw, expected }); if (id === 'b') throw new Error('restore_conflict'); return s.deps.restore(id, raw, expected); } };
    const out = await rollbackApplied(rep.records, deps, dir);
    expect(out.map(o => `${o.id}:${o.outcome}`)).toEqual(['a:restored', 'b:restore_failed', 'c:not_attempted']);
    expect(seen.map(x => x.id)).toEqual(['a', 'b']); // no retry of b, c never touched
    for (const x of seen) {
      expect(x.raw).toBe(fs.readFileSync(path.join(dir, `${x.id}.prior.json`), 'utf8')); // the saved bytes
      expect(x.expected).toBe(rep.records.find(r => r.id === x.id)!.newVersion);        // its own set() result
    }
  });
  it('a restore that does not compare equal on re-read also stops the rollback', async () => {
    const s = makeStore({ a: { id: 'a' }, b: { id: 'b' } });
    const rep = await applyGlossaries([entry('a'), entry('b')], [row('a', 'v1'), row('b', 'v1')], s.deps, { priorDir: dir, allowTempPriorDir: true });
    const deps: ApplyDeps = { ...s.deps, restore: async (id, _raw, expected) => { const f = s.files.get(id)!; f.v += 1; return { version: `v${f.v}` }; } };
    const out = await rollbackApplied(rep.records, deps, dir);
    expect(out.map(o => o.outcome)).toEqual(['restore_failed', 'not_attempted']);
  });
  it('lists an item with no saved prior file instead of guessing', async () => {
    const s = makeStore({ a: {} });
    const out = await rollbackApplied([{ id: 'a', outcome: 'written', newVersion: 'v2' }], s.deps, dir);
    expect(out).toEqual([{ id: 'a', outcome: 'no_prior_file' }]);
  });
});

// ── Quality's survivors on #6365 (p/132#218) ──

describe('apply: failures the loop must stop on', () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgs-')); });
  afterEach(() => { vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }); });
  const o = () => ({ priorDir: dir, allowTempPriorDir: true });

  it('a failing prior-bytes save stops the run, restores the item, and writes nothing further', async () => {
    const s = makeStore({ a: { id: 'a' }, b: { id: 'b' } });
    const before = s.files.get('a')!.raw;
    const real = fs.writeFileSync.bind(fs);
    vi.spyOn(fs, 'writeFileSync').mockImplementation(((p: fs.PathOrFileDescriptor, d: string | NodeJS.ArrayBufferView, op?: fs.WriteFileOptions) => {
      if (String(p).endsWith('a.prior.json')) throw new Error('disk full');
      return real(p, d, op);
    }) as typeof fs.writeFileSync);
    const rep = await applyGlossaries([entry('a'), entry('b')], [row('a', 'v1'), row('b', 'v1')], s.deps, o());
    expect(rep.stopped).toBe(true);
    expect(rep.records[0]).toMatchObject({ id: 'a', outcome: 'stopped_prior_save_failed' });
    expect(s.files.get('a')!.raw).toBe(before);       // restored
    expect(s.calls.map(c => c.id)).toEqual(['a']);    // b never written
  });
  it('a prior file whose read-back differs also stops the run', async () => {
    const s = makeStore({ a: { id: 'a' }, b: { id: 'b' } });
    const real = fs.readFileSync.bind(fs);
    vi.spyOn(fs, 'readFileSync').mockImplementation(((p: fs.PathOrFileDescriptor, op?: unknown) => {
      const out = real(p as never, op as never) as string | Buffer;
      return typeof out === 'string' && String(p).endsWith('a.prior.json') ? `${out} ` : out;
    }) as typeof fs.readFileSync);
    const rep = await applyGlossaries([entry('a'), entry('b')], [row('a', 'v1'), row('b', 'v1')], s.deps, o());
    expect(rep.stopped).toBe(true);
    expect(rep.records[0].outcome).toBe('stopped_prior_save_failed');
    expect(s.calls.map(c => c.id)).toEqual(['a']);
  });
  it('a restore that returns but leaves the wrong bytes is a failed restore, not a success', async () => {
    const s = makeStore({ a: { id: 'a' } });
    s.behave.unverified = new Set(['a']);
    const deps: ApplyDeps = { ...s.deps, restore: async (id) => { const f = s.files.get(id)!; f.v += 1; return { version: `v${f.v}` }; } }; // wrote nothing back
    const rep = await applyGlossaries([entry('a')], [row('a', 'v1')], deps, o());
    expect(rep.records[0].outcome).toBe('stopped_restore_failed');
  });
  it('a throw from deps.set stops the run, is recorded, and the records of items already written survive on disk for rollback', async () => {
    const s = makeStore({ a: { id: 'a' }, b: { id: 'b' }, c: { id: 'c' } });
    const orig = { a: s.files.get('a')!.raw };
    const deps: ApplyDeps = { ...s.deps, set: async (id, g, op) => { if (id === 'b') throw new Error('storage down'); return s.deps.set(id, g, op); } };
    const rep = await applyGlossaries([entry('a'), entry('b'), entry('c')], [row('a', 'v1'), row('b', 'v1'), row('c', 'v1')], deps, o());
    expect(rep.stopped).toBe(true);
    expect(rep.records.map(r => `${r.id}:${r.outcome}`)).toEqual(['a:written', 'b:stopped_set_threw']);
    expect(s.calls.map(c => c.id)).toEqual(['a']);
    const persisted = loadApplyRecords(dir);
    expect(persisted).toEqual(rep.records);
    const back = await rollbackApplied(persisted, s.deps, dir);
    expect(back).toEqual([{ id: 'a', outcome: 'restored' }]);
    expect(s.files.get('a')!.raw).toBe(orig.a);
  });
  it('a throw from deps.read while restoring an unverified write is a failed restore, not a rejection', async () => {
    const s = makeStore({ a: { id: 'a' } });
    s.behave.unverified = new Set(['a']);
    let reads = 0;
    const deps: ApplyDeps = { ...s.deps, read: async id => { reads += 1; if (reads > 1) throw new Error('read failed'); return s.deps.read(id); } }; // the pre-read works, the re-read after the set throws
    const rep = await applyGlossaries([entry('a')], [row('a', 'v1')], deps, o());
    expect(rep.records[0].outcome).toBe('stopped_restore_failed');
  });
});

describe('apply: the public read-back', () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgp-')); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });
  const run = async (publicGlossary?: ApplyDeps['publicGlossary']) => {
    const s = makeStore({ a: { id: 'a' } });
    const deps: ApplyDeps = { ...s.deps, publicGlossary };
    const rep = await applyGlossaries([entry('a')], [row('a', 'v1')], deps, { priorDir: dir, allowTempPriorDir: true });
    return rep.records[0];
  };
  it('publicVerified is true only when every written entry id is in generated', async () => {
    expect((await run(async () => ({ found: true, generated: [{ id: 'g-a' }, { id: 'g-extra' }], admin: [] }))).publicVerified).toBe(true);
    expect((await run(async () => ({ found: true, generated: [{ id: 'g-other' }], admin: [] }))).publicVerified).toBe(false);
    expect((await run(async () => ({ found: true, generated: [], admin: [{ id: 'g-a' }] }))).publicVerified).toBe(false); // the admin layer does not count
    expect((await run(async () => ({ found: false, generated: [{ id: 'g-a' }] }))).publicVerified).toBe(false);
    expect((await run(async () => { throw new Error('GET failed'); })).publicVerified).toBe(false);
  });
  it('is undefined (not checked) when no public read is supplied', async () => {
    expect((await run(undefined)).publicVerified).toBeUndefined();
  });
});

describe('rollbackApplied: which records it acts on', () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgq-')); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  it('acts only on records whose outcome is written, and lists an item that no longer exists', async () => {
    const s = makeStore({ a: { id: 'a' }, b: { id: 'b' } });
    fs.writeFileSync(path.join(dir, 'a.prior.json'), s.files.get('a')!.raw);
    fs.writeFileSync(path.join(dir, 'b.prior.json'), s.files.get('b')!.raw);
    fs.writeFileSync(path.join(dir, 'x.prior.json'), '{}');
    s.files.delete('b');
    const out = await rollbackApplied([
      { id: 'x', outcome: 'skipped_has_glossary', newVersion: 'v9' },   // not written: must be left alone even with a version
      { id: 'a', outcome: 'written', newVersion: 'v1' },
      { id: 'b', outcome: 'written', newVersion: 'v1' },
    ], s.deps, dir);
    expect(out.map(o => `${o.id}:${o.outcome}`)).toEqual(['a:restored', 'b:skipped_missing']);
  });
  it('a throw from deps.read stops the rollback as a failed restore', async () => {
    const s = makeStore({ a: { id: 'a' }, b: { id: 'b' } });
    fs.writeFileSync(path.join(dir, 'a.prior.json'), '{}');
    fs.writeFileSync(path.join(dir, 'b.prior.json'), '{}');
    const deps: ApplyDeps = { ...s.deps, read: async () => { throw new Error('read failed'); } };
    const out = await rollbackApplied([{ id: 'a', outcome: 'written', newVersion: 'v2' }, { id: 'b', outcome: 'written', newVersion: 'v2' }], deps, dir);
    expect(out.map(o => o.outcome)).toEqual(['restore_failed', 'not_attempted']);
  });
});

describe('apply: dry run', () => {
  it('creates no directory and no records file', async () => {
    const s = makeStore({ a: {} });
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'cgd-'));
    const priorDir = path.join(base, 'prior');
    await applyGlossaries([entry('a')], [row('a', 'v1')], s.deps, { priorDir, allowTempPriorDir: true, dryRun: true });
    expect(fs.existsSync(priorDir)).toBe(false);
    fs.rmSync(base, { recursive: true, force: true });
  });
});

describe('apply: a fresh prior-bytes directory', () => {
  it('is created (with its parents) before the first write, and holds the prior file and the records', async () => {
    const s = makeStore({ a: { id: 'a' } });
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'cgf-'));
    const priorDir = path.join(base, 'does', 'not', 'exist');
    expect(fs.existsSync(priorDir)).toBe(false);
    const rep = await applyGlossaries([entry('a')], [row('a', 'v1')], s.deps, { priorDir, allowTempPriorDir: true });
    expect(rep.records[0].outcome).toBe('written');
    expect(fs.existsSync(path.join(priorDir, 'a.prior.json'))).toBe(true);
    expect(loadApplyRecords(priorDir)).toEqual(rep.records);
    fs.rmSync(base, { recursive: true, force: true });
  });
});

describe('apply: the pre-read bytes are saved before each set (TL/PI precondition, t/1607#23)', () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgr2-')); });
  afterEach(() => { vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }); });
  const o = () => ({ priorDir: dir, allowTempPriorDir: true });

  it('the exact bytes of the item are on disk when set() is called', async () => {
    const s = makeStore({ a: { id: 'a' } });
    const before = s.files.get('a')!.raw;
    let onDiskAtSet: string | undefined;
    const deps: ApplyDeps = { ...s.deps, set: async (id, g, op) => { onDiskAtSet = fs.existsSync(path.join(dir, 'a.preread.json')) ? fs.readFileSync(path.join(dir, 'a.preread.json'), 'utf8') : undefined; return s.deps.set(id, g, op); } };
    const rep = await applyGlossaries([entry('a')], [row('a', 'v1')], deps, o());
    expect(rep.records[0].outcome).toBe('written');
    expect(onDiskAtSet).toBe(before);
  });
  it('a failing pre-read save stops the run before any write', async () => {
    const s = makeStore({ a: { id: 'a' }, b: { id: 'b' } });
    const real = fs.writeFileSync.bind(fs);
    vi.spyOn(fs, 'writeFileSync').mockImplementation(((p: fs.PathOrFileDescriptor, d: string | NodeJS.ArrayBufferView, op?: fs.WriteFileOptions) => {
      if (String(p).endsWith('a.preread.json')) throw new Error('disk full');
      return real(p, d, op);
    }) as typeof fs.writeFileSync);
    const rep = await applyGlossaries([entry('a'), entry('b')], [row('a', 'v1'), row('b', 'v1')], s.deps, o());
    expect(rep.stopped).toBe(true);
    expect(rep.records[0].outcome).toBe('stopped_preread_save_failed');
    expect(s.calls).toEqual([]); // no set at all
    expect(JSON.parse(s.files.get('a')!.raw).glossary).toBeUndefined();
  });
  it('a pre-read file that does not read back equal stops the run with no set', async () => {
    const s = makeStore({ a: { id: 'a' }, b: { id: 'b' } });
    const real = fs.readFileSync.bind(fs);
    vi.spyOn(fs, 'readFileSync').mockImplementation(((p: fs.PathOrFileDescriptor, op?: unknown) => {
      const out = real(p as never, op as never) as string | Buffer;
      return typeof out === 'string' && String(p).endsWith('a.preread.json') ? `${out} ` : out;
    }) as typeof fs.readFileSync);
    const rep = await applyGlossaries([entry('a'), entry('b')], [row('a', 'v1'), row('b', 'v1')], s.deps, o());
    expect(rep.stopped).toBe(true);
    expect(rep.records[0].outcome).toBe('stopped_preread_save_failed');
    expect(s.calls).toEqual([]); // no set for a, none for b
    expect(JSON.parse(s.files.get('a')!.raw).glossary).toBeUndefined();
  });
  it('a pre-read that throws stops the run; a missing item is skipped', async () => {
    const s = makeStore({ a: { id: 'a' }, b: { id: 'b' } });
    s.files.delete('a');
    const rep = await applyGlossaries([entry('a'), entry('b')], [row('a', 'v1'), row('b', 'v1')], s.deps, o());
    expect(rep.records.map(r => r.outcome)).toEqual(['skipped_missing_before_write', 'written']);
    const deps: ApplyDeps = { ...s.deps, read: async () => { throw new Error('read failed'); } };
    const rep2 = await applyGlossaries([entry('b')], [row('b', 'v2')], deps, { priorDir: path.join(dir, 'x'), allowTempPriorDir: true });
    expect(rep2.records[0].outcome).toBe('stopped_preread_failed');
    expect(rep2.stopped).toBe(true);
  });
  it('a set whose prior bytes differ from the pre-read is stopped and restored', async () => {
    const s = makeStore({ a: { id: 'a' }, b: { id: 'b' } });
    const orig = s.files.get('a')!.raw;
    const deps: ApplyDeps = { ...s.deps, set: async (id, g, op) => { const r = await s.deps.set(id, g, op); return r.outcome === 'written' ? { ...r, priorRaw: r.priorRaw + ' ' } : r; } };
    const rep = await applyGlossaries([entry('a'), entry('b')], [row('a', 'v1'), row('b', 'v1')], deps, o());
    expect(rep.stopped).toBe(true);
    expect(rep.records[0].outcome).toBe('stopped_preread_mismatch');
    expect(s.files.get('a')!.raw).toBe(orig); // restored from the bytes the loop read and saved, not from the helper's
    expect(s.calls.map(c => c.id)).toEqual(['a']);
  });
});

describe('rollbackApplied dry run', () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgy-')); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  it('reports would_restore, skipped_changed_since, skipped_missing, no_prior_file and read_failed per item, and writes nothing', async () => {
    const s = makeStore({ a: { id: 'a' }, b: { id: 'b' }, c: { id: 'c' }, d: { id: 'd' }, e: { id: 'e' } });
    const rep = await applyGlossaries([entry('a'), entry('b'), entry('c'), entry('d'), entry('e')], ['a', 'b', 'c', 'd', 'e'].map(i => row(i, 'v1')), s.deps, { priorDir: dir, allowTempPriorDir: true });
    s.files.get('b')!.v += 1;                       // edited since
    s.files.delete('c');                            // gone
    fs.rmSync(path.join(dir, 'd.prior.json'));      // prior file lost
    const snapshot = [...s.files.entries()].map(([k, v]) => `${k}:${v.v}:${v.raw}`).join('|');
    const reads: string[] = [];
    let restores = 0;
    const deps: ApplyDeps = {
      ...s.deps,
      read: async id => { reads.push(id); if (id === 'e') throw new Error('read failed'); return s.deps.read(id); },
      restore: async (...a) => { restores += 1; return s.deps.restore(...a); },
    };
    const out = await rollbackApplied(rep.records, deps, dir, { dryRun: true });
    expect(out.map(o => `${o.id}:${o.outcome}`)).toEqual(['a:would_restore', 'b:skipped_changed_since', 'c:skipped_missing', 'd:no_prior_file', 'e:read_failed']);
    expect(restores).toBe(0);
    expect([...s.files.entries()].map(([k, v]) => `${k}:${v.v}:${v.raw}`).join('|')).toBe(snapshot); // nothing written
  });
  it('a read failure in a dry run does not stop the report, and a real run still halts on it', async () => {
    const s = makeStore({ a: { id: 'a' }, b: { id: 'b' } });
    const rep = await applyGlossaries([entry('a'), entry('b')], [row('a', 'v1'), row('b', 'v1')], s.deps, { priorDir: dir, allowTempPriorDir: true });
    const deps: ApplyDeps = { ...s.deps, read: async id => { if (id === 'a') throw new Error('read failed'); return s.deps.read(id); } };
    expect((await rollbackApplied(rep.records, deps, dir, { dryRun: true })).map(o => o.outcome)).toEqual(['read_failed', 'would_restore']);
    expect((await rollbackApplied(rep.records, deps, dir)).map(o => o.outcome)).toEqual(['restore_failed', 'not_attempted']);
  });
});
