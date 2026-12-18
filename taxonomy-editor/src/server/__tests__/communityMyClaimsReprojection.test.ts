// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BackupDir, rollback } from '../storage/dataMutationCore.js';
import {
  classify, buildSourceIndex, dryRun, apply, applyMyClaims, onlyMyClaimsChanged, summaryLines, assertEntryBindsAdditions, additionsHashOf,
  type SourceIndex, type ClaimAddition,
} from '../storage/communityMyClaimsReprojection.js';

const KEY = (id: string): string => `community/debates/debate-${id}.json`;
const entry = (id: string, speaker: string, extra: object = {}) => ({ id, speaker, content: `text ${id}`, ...extra });
const item = (id: string, original: string | null, transcript: object[]) => ({ id, title: 'T', transcript, community_metadata: { submitted_by_display: 'x', ...(original === null ? {} : { original_id: original }) } });
const text = (o: object): string => JSON.stringify(o, null, 2);
const claims = (...c: string[]) => c.map(claim => ({ claim, targets: ['AN-1'], steelman_of: 'saf', provider_model: 'secret-model' }));
const sub = (originalId: string, transcript: object[], over: object = {}) => text({ type: 'debate', status: 'approved', originalId, data: { id: originalId, transcript }, ...over });

class Store {
  files = new Map<string, string>();
  async *list(): AsyncIterable<{ key: string; raw: string }> { for (const [key, raw] of [...this.files]) yield { key, raw }; }
  write = async (k: string, expected: string, next: string): Promise<boolean> => { if (this.files.get(k) !== expected) return false; this.files.set(k, next); return true; };
}
async function* subs(...raws: string[]): AsyncIterable<{ key: string; raw: string }> { let i = 0; for (const raw of raws) yield { key: `community/_submissions/sub-${i++}.json`, raw }; }
const loader = (...raws: string[]) => (wanted: ReadonlySet<string>): Promise<SourceIndex> => buildSourceIndex(subs(...raws), wanted);

describe('classify', () => {
  it('a round-tripping debate with an original id is a target; the rest are counted skips', () => {
    expect(classify(KEY('d1'), text(item('d1', 'o1', [entry('e1', 'a')]))).kind).toBe('target');
    expect(classify(KEY('d1'), '{nope')).toEqual({ kind: 'skip', reason: 'unparseable' });
    expect(classify(KEY('d1'), JSON.stringify(item('d1', 'o1', [])))).toEqual({ kind: 'skip', reason: 'not_roundtrip' });
    expect(classify(KEY('d1'), text(item('d2', 'o1', [])))).toEqual({ kind: 'skip', reason: 'id_mismatch' });
    expect(classify(KEY('d1'), text(item('d1', null, [])))).toEqual({ kind: 'skip', reason: 'no_original_id' });
    expect(classify('community/debates/other.json', text(item('d1', 'o1', [])))).toEqual({ kind: 'skip', reason: 'not_a_debate' });
  });
});

describe('buildSourceIndex keeps only what the plan needs', () => {
  it('keeps an approved debate submission of a WANTED original; drops pending, other-type, unwanted and unreadable ones, retaining nothing of them', async () => {
    const idx = await buildSourceIndex(subs(
      sub('o1', [entry('e1', 'a', { metadata: { my_claims: claims('one') } })]),
      sub('o2', [entry('e1', 'a', { metadata: { my_claims: claims('two') } })]),
      sub('o1', [entry('e1', 'a')], { status: 'pending' }),
      sub('o1', [entry('e1', 'a')], { type: 'chat' }),
      '{nope',
    ), new Set(['o1']));
    expect([...idx.byOriginal.keys()]).toEqual(['o1']);
    expect(idx.byOriginal.get('o1')).toHaveLength(1);
    expect(idx.scanned).toBe(5);
    expect(idx.unreadable).toBe(1);
    // only the id, the speaker and the projectMyClaims output survive of a private debate
    const e = idx.byOriginal.get('o1')![0]!.entries.get('e1')!;
    expect(Object.keys(e).sort()).toEqual(['claims', 'speaker']);
    expect(e.claims).toEqual([{ claim: 'one' }]);
  });
});

describe('dryRun and the projection', () => {
  const plan = async (store: Store, ...raws: string[]) => dryRun({ files: store.list(), loadSources: loader(...raws), ticket: 't/2615', store: 'prod' });

  it('plans the claims exactly as projectMyClaims returns them: { claim } only, cut at 600, at most 20, never targets / steelman_of / other keys', async () => {
    const s = new Store();
    s.files.set(KEY('d1'), text(item('d1', 'o1', [entry('e1', 'a'), entry('e2', 'b')])));
    const many = Array.from({ length: 25 }, (_, i) => `claim ${i}`);
    const p = await plan(s, sub('o1', [entry('e1', 'a', { metadata: { my_claims: [...claims(...many.slice(0, 1)), { claim: 'x'.repeat(700), extra: 1 }, ...claims(...many.slice(2))] } }), entry('e2', 'b')]));
    expect(p.entries).toHaveLength(1);
    const a = p.entries[0]!.additions;
    expect(a).toHaveLength(1);
    expect(a[0]!.entryId).toBe('e1');
    expect(a[0]!.claims).toHaveLength(20);
    expect(a[0]!.claims.every(c => Object.keys(c).join() === 'claim')).toBe(true);
    expect(a[0]!.claims[1]!.claim).toHaveLength(600);
    expect(JSON.stringify(p)).not.toMatch(/AN-1|steelman|provider_model|secret-model/);
  });

  it('item-level and entry-level skips are counted: no_source, ambiguous_source, entry_not_in_source, speaker_mismatch, no_claims, already_has_claims', async () => {
    const s = new Store();
    s.files.set(KEY('nosrc'), text(item('nosrc', 'oN', [entry('e1', 'a')])));
    s.files.set(KEY('amb'), text(item('amb', 'oA', [entry('e1', 'a')])));
    s.files.set(KEY('mix'), text(item('mix', 'oM', [entry('e1', 'a'), entry('e2', 'a'), entry('e3', 'a'), entry('e4', 'a', { metadata: { my_claims: [{ claim: 'kept' }] } }), entry('e5', 'a')])));
    const p = await plan(s,
      sub('oA', [entry('e1', 'a', { metadata: { my_claims: claims('p') } })]), sub('oA', [entry('e1', 'a', { metadata: { my_claims: claims('q') } })]),
      sub('oM', [entry('e1', 'a', { metadata: { my_claims: claims('ok') } }), entry('e2', 'ZZ', { metadata: { my_claims: claims('wrong speaker') } }), entry('e3', 'a'), entry('e4', 'a', { metadata: { my_claims: claims('ignored') } })]));
    expect(p.skipCounts).toMatchObject({ no_source: 1, ambiguous_source: 1, speaker_mismatch: 1, no_claims: 1, already_has_claims: 1, entry_not_in_source: 1 });
    expect(p.entries.map(e => e.communityId)).toEqual(['mix']);
    expect(p.listed.map(l => l.reason).sort()).toEqual(['ambiguous_source', 'no_source']);
    expect(p.entries[0]!.additions.map(a => a.entryId)).toEqual(['e1']);
  });

  it('the source goes through the submit-time sanitiser first: a secret-prefixed claim never reaches the plan', async () => {
    const s = new Store();
    s.files.set(KEY('d1'), text(item('d1', 'o1', [entry('e1', 'a')])));
    const p = await plan(s, sub('o1', [entry('e1', 'a', { metadata: { my_claims: [{ claim: 'sk-abcdefghijklmnop' }, { claim: 'fine' }] } })]));
    expect(p.entries[0]!.additions[0]!.claims).toEqual([{ claim: 'fine' }]);
    expect(JSON.stringify(p)).not.toContain('sk-abcdefghijklmnop');
  });

  it('two identical sources are not ambiguous', async () => {
    const s = new Store();
    s.files.set(KEY('d1'), text(item('d1', 'o1', [entry('e1', 'a')])));
    const one = sub('o1', [entry('e1', 'a', { metadata: { my_claims: claims('same') } })]);
    expect((await plan(s, one, one)).entries).toHaveLength(1);
  });

  it('the summary holds counts and the plan hash only: no id, claim or text', async () => {
    const s = new Store();
    s.files.set(KEY('d1'), text(item('d1', 'o1', [entry('e1', 'a')])));
    const p = await plan(s, sub('o1', [entry('e1', 'a', { metadata: { my_claims: claims('a private claim') } })]));
    const out = summaryLines(p).join('\n');
    expect(out).toContain(`planSha256 ${p.planSha256}`);
    expect(out).toContain('writes 1');
    expect(out).not.toMatch(/a private claim|d1|o1|e1/);
  });
});

describe('applyMyClaims and onlyMyClaimsChanged', () => {
  const before = text(item('d1', 'o1', [entry('e1', 'a', { metadata: { round: 1 } }), entry('e2', 'b')]));
  const adds: ClaimAddition[] = [{ entryId: 'e1', claims: [{ claim: 'c1' }] }, { entryId: 'e2', claims: [{ claim: 'c2' }] }];

  it('adds my_claims as the last metadata key (creating metadata when absent) and changes nothing else', () => {
    const after = applyMyClaims(before, adds);
    const t = JSON.parse(after).transcript;
    expect(Object.keys(t[0].metadata)).toEqual(['round', 'my_claims']);
    expect(t[1].metadata).toEqual({ my_claims: [{ claim: 'c2' }] });
    expect(onlyMyClaimsChanged(before, after)).toBe(true);
  });
  it('refuses an entry that already has my_claims', () => {
    expect(() => applyMyClaims(applyMyClaims(before, adds), adds)).toThrow(/already has my_claims/);
  });
  it('onlyMyClaimsChanged is false for any other change, for a no-op, and for an entry that had my_claims before', () => {
    const after = applyMyClaims(before, adds);
    expect(onlyMyClaimsChanged(before, before)).toBe(false);
    expect(onlyMyClaimsChanged(before, after.replace('"title": "T"', '"title": "U"'))).toBe(false);
    expect(onlyMyClaimsChanged(before, after.replace('text e2', 'text changed'))).toBe(false);
    expect(onlyMyClaimsChanged(after, applyMyClaims(before, [adds[0]!]))).toBe(false);
  });
});

describe('apply and rollback', () => {
  const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 't2615-'));
  async function planned(): Promise<{ s: Store; p: Awaited<ReturnType<typeof dryRun>> }> {
    const s = new Store();
    for (const i of ['d1', 'd2']) s.files.set(KEY(i), text(item(i, `o-${i}`, [entry('e1', 'a')])));
    const p = await dryRun({
      files: s.list(), ticket: 't/2615', store: 'prod',
      loadSources: loader(sub('o-d1', [entry('e1', 'a', { metadata: { my_claims: claims('one') } })]), sub('o-d2', [entry('e1', 'a', { metadata: { my_claims: claims('two') } })])),
    });
    return { s, p };
  }
  const base = (s: Store, p: Awaited<ReturnType<typeof dryRun>>, dir: string) => ({ plan: p, expectSha256: p.planSha256, frozenSha256: p.planSha256, go: 't/2615#99', files: s.list(), write: s.write, backups: new BackupDir(dir) });

  it('writes exactly the plan, is idempotent, and rollback restores the originals', async () => {
    const { s, p } = await planned();
    const originals = new Map(s.files);
    const dir = tmp();
    expect((await apply(base(s, p, dir))).written).toBe(2);
    expect(JSON.parse(s.files.get(KEY('d1'))!).transcript[0].metadata.my_claims).toEqual([{ claim: 'one' }]);
    expect((await apply(base(s, p, dir))).alreadyDone).toBe(2);
    expect((await rollback({ backups: new BackupDir(dir), files: s.list(), write: s.write })).restored).toBe(2);
    expect(s.files).toEqual(originals);
  });
  it('--only is a canary of one entry', async () => {
    const { s, p } = await planned();
    expect((await apply({ ...base(s, p, tmp()), only: [p.entries[0]!.keySha256] })).written).toBe(1);
  });
  it('a plan whose claims are more than projectMyClaims returns (or edited after signing) is refused before any write', async () => {
    const { s, p } = await planned();
    const raw = s.files.get(KEY('d1'))!;
    const e = p.entries[0]!;
    const fat: ClaimAddition[] = [{ entryId: 'e1', claims: [{ claim: 'x'.repeat(700) }] }];
    expect(() => assertEntryBindsAdditions({ ...e, additions: fat, bindingSha256: additionsHashOf(fat) }, raw)).toThrow(/projectMyClaims returns/);
    const withKey = [{ entryId: 'e1', claims: [{ claim: 'ok', targets: ['AN-1'] } as unknown as { claim: string }] }];
    expect(() => assertEntryBindsAdditions({ ...e, additions: withKey, bindingSha256: additionsHashOf(withKey) }, raw)).toThrow(/projectMyClaims returns/);
    expect(() => assertEntryBindsAdditions({ ...e, additions: [{ entryId: 'e1', claims: [{ claim: 'edited' }] }] }, raw)).toThrow(/signed hash/);
    const other = [{ entryId: 'nope', claims: [{ claim: 'ok' }] }];
    expect(() => assertEntryBindsAdditions({ ...e, additions: other, bindingSha256: additionsHashOf(other) }, raw)).toThrow(/not an entry/);
  });
  it('a changed file is never overwritten', async () => {
    const { s, p } = await planned();
    s.files.set(KEY('d1'), s.files.get(KEY('d1'))!.replace('"title": "T"', '"title": "U"'));
    const r = await apply(base(s, p, tmp()));
    expect(r.written).toBe(1);
    expect(r.changedSincePlan.length + r.conflicts.length).toBe(1);
    expect(JSON.parse(s.files.get(KEY('d1'))!).transcript[0].metadata).toBeUndefined();
  });
});

describe('the one projection', () => {
  it('the tool imports the exported projectMyClaims from the community module and does not copy its limits (Security t/2615#8 rule 5)', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'storage', 'communityMyClaimsReprojection.ts'), 'utf8');
    expect(src).toMatch(/import \{ projectMyClaims \} from '\.\.\/community\/argumentNetworkProjection\.js'/);
    expect(src).not.toMatch(/MY_CLAIM(S)?_MAX|\.slice\(0, ?(20|600)\)|\b600\b/);
  });
});
