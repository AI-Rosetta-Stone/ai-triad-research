// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyGlossaries, rollbackApplied, assertDurableDir, type ApplyDeps, type ApplyEntry, type FreshPlanRow, type SetResult } from './communityGlossaryApply.js';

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
  it('a stale plan version is a helper conflict, recorded and the run goes on', async () => {
    const s = makeStore({ a: {}, b: {} });
    s.files.get('a')!.v = 5;
    const rep = await applyGlossaries([entry('a'), entry('b')], [row('a', 'v1'), row('b', 'v1')], s.deps, opts());
    expect(rep.records[0]).toMatchObject({ outcome: 'skipped_by_helper', reason: 'conflict' });
    expect(rep.records[1].outcome).toBe('written');
    expect(rep.stopped).toBe(false);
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
