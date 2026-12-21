// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BackupDir, rollback } from '../storage/dataMutationCore.js';
import { reportFatal } from '../storage/communityMyClaimsReprojectionCli.js';
import {
  buildSourceIndex, digestSource, dryRun, apply, applyLinks, onlyQuestionLinksChanged, summaryLines, assertEntryBindsLinks, additionsHashOf, linksAgainstStored,
  type LinksDigest, type LinkAddition,
} from '../storage/communityQuestionLinksReprojection.js';
import type { SourceIndex } from '../storage/communityMyClaimsReprojection.js';

const KEY = (id: string): string => `community/debates/debate-${id}.json`;
const AREAS = [{ id: 'd1', title: 'one' }, { id: 'd2', title: 'two' }];
const synth = (extra: object = {}) => ({ areas_of_disagreement: AREAS, unresolved_questions: ['q1', 'q2', 'q3'], ...extra });
const entry = (id: string, speaker: string, s: object | null = synth()) => ({ id, speaker, content: `text ${id}`, ...(s === null ? {} : { metadata: { round: 1, synthesis: s } }) });
const item = (id: string, original: string | null, transcript: object[]) => ({ id, title: 'T', transcript, community_metadata: { submitted_by_display: 'x', ...(original === null ? {} : { original_id: original }) } });
const text = (o: object): string => JSON.stringify(o, null, 2);
const sub = (originalId: string, transcript: object[], over: object = {}) => text({ type: 'debate', status: 'approved', originalId, data: { id: originalId, transcript }, ...over });
const withLinks = (ids: unknown) => synth({ unresolved_question_disagreement_ids: ids });

class Store {
  files = new Map<string, string>();
  async *list(): AsyncIterable<{ key: string; raw: string }> { for (const [key, raw] of [...this.files]) yield { key, raw }; }
  write = async (k: string, expected: string, next: string): Promise<boolean> => { if (this.files.get(k) !== expected) return false; this.files.set(k, next); return true; };
}
async function* subs(...raws: string[]): AsyncIterable<{ key: string; raw: string }> { let i = 0; for (const raw of raws) yield { key: `community/_submissions/sub-${i++}.json`, raw }; }
const loader = (...raws: string[]) => (wanted: ReadonlySet<string>): Promise<SourceIndex<LinksDigest>> => buildSourceIndex(subs(...raws), wanted, digestSource);
const plan = async (store: Store, ...raws: string[]) => dryRun({ files: store.list(), loadSources: loader(...raws), ticket: 't/2664', store: 'prod' });

describe('digestSource and linksAgainstStored use the exported projections', () => {
  it('keeps only id, speaker and the projected link ids of each entry; a secret-prefixed string never survives', () => {
    const d = digestSource({ id: 'o1', transcript: [entry('e1', 'a', withLinks(['d1', '', 'd2'])), entry('e2', 'a', null), { id: 'e3', speaker: 'a', metadata: { synthesis: withLinks(['sk-abcdefghijklmnop', 'd1', '']) } }] });
    expect(d.entries.get('e1')).toEqual({ speaker: 'a', ids: ['d1', '', 'd2'] });
    expect(d.entries.get('e2')).toEqual({ speaker: 'a', ids: undefined });
    expect(Object.keys(d.entries.get('e1')!).sort()).toEqual(['ids', 'speaker']);
    expect(d.entries.get('e3')!.ids).toEqual(['', 'd1', '']);
  });
  it('against the STORED synthesis: only published dispute ids, never more than the questions, "" kept for no link, undefined when nothing links', () => {
    expect(linksAgainstStored(['d1', 'd9', 'd2', 'd1'], synth())).toEqual(['d1', '', 'd2']);
    expect(linksAgainstStored(['d9', ''], synth())).toBeUndefined();
    expect(linksAgainstStored(['d1'], { areas_of_disagreement: AREAS, unresolved_questions: [] })).toBeUndefined();
    expect(linksAgainstStored(['d1'], { unresolved_questions: ['q'] })).toBeUndefined();
  });
});

describe('dryRun', () => {
  it('plans the links for an entry whose source gives them, against the stored item; changes nothing else', async () => {
    const s = new Store();
    s.files.set(KEY('d1'), text(item('d1', 'o1', [entry('e1', 'a'), entry('e2', 'b', null)])));
    const p = await plan(s, sub('o1', [entry('e1', 'a', withLinks(['d1', 'd2', 'zz'])), entry('e2', 'b', null)]));
    expect(p.entries).toHaveLength(1);
    expect(p.entries[0]!.additions).toEqual([{ entryId: 'e1', ids: ['d1', 'd2', ''] }]);
    expect(p.entries[0]!.links).toBe(2);
    const after = applyLinks(s.files.get(KEY('d1'))!, p.entries[0]!.additions);
    expect(Object.keys(JSON.parse(after).transcript[0].metadata.synthesis).pop()).toBe('unresolved_question_disagreement_ids');
    expect(onlyQuestionLinksChanged(s.files.get(KEY('d1'))!, after)).toBe(true);
  });

  it('item and entry skips are counted: no_source, ambiguous_source, already_has_links, entry_not_in_source, speaker_mismatch, no_links, no_synthesis, no_additions', async () => {
    const s = new Store();
    s.files.set(KEY('nosrc'), text(item('nosrc', 'oN', [entry('e1', 'a')])));
    s.files.set(KEY('amb'), text(item('amb', 'oA', [entry('e1', 'a')])));
    s.files.set(KEY('none'), text(item('none', 'oZ', [entry('e1', 'a')])));
    s.files.set(KEY('mix'), text(item('mix', 'oM', [entry('e1', 'a'), entry('e2', 'a'), entry('e3', 'a'), entry('e4', 'a', withLinks(['d1', '', ''])), entry('e5', 'a'), entry('e6', 'a', null)])));
    const p = await plan(s,
      sub('oA', [entry('e1', 'a', withLinks(['d1', '', '']))]), sub('oA', [entry('e1', 'a', withLinks(['d2', '', '']))]),
      sub('oZ', [entry('e1', 'a', synth())]),
      sub('oM', [entry('e1', 'a', withLinks(['d1', '', ''])), entry('e2', 'ZZ', withLinks(['d1', '', ''])), entry('e3', 'a', withLinks(['unknown', '', ''])), entry('e4', 'a', withLinks(['d2', '', ''])), entry('e6', 'a', withLinks(['d1', '', '']))]));
    expect(p.skipCounts).toMatchObject({ no_source: 1, ambiguous_source: 1, no_additions: 1, speaker_mismatch: 1, no_links: 2, already_has_links: 1, entry_not_in_source: 1, no_synthesis: 1 });
    expect(p.entries.map(e => e.communityId)).toEqual(['mix']);
    expect(p.entries[0]!.additions.map(a => a.entryId)).toEqual(['e1']);
    expect(p.listed.map(l => l.reason).sort()).toEqual(['ambiguous_source', 'no_additions', 'no_source']);
  });

  it('a link must be public in BOTH places: a dispute the source does not publish, or one the STORED item does not publish, is not linked', async () => {
    const s = new Store();
    const onlyD1 = { areas_of_disagreement: [{ id: 'd1' }], unresolved_questions: ['q1', 'q2', 'q3'] };
    s.files.set(KEY('d1'), text(item('d1', 'o1', [entry('e1', 'a'), entry('e2', 'a', onlyD1)])));
    const p = await plan(s, sub('o1', [
      entry('e1', 'a', { ...onlyD1, unresolved_question_disagreement_ids: ['d1', 'd2', ''] }), // the SOURCE publishes only d1
      entry('e2', 'a', withLinks(['d1', 'd2', ''])), // the source publishes d1 and d2, the STORED item only d1
    ]));
    expect(p.entries[0]!.additions).toEqual([{ entryId: 'e1', ids: ['d1', '', ''] }, { entryId: 'e2', ids: ['d1', '', ''] }]);
  });

  it('the summary holds counts and the hash only; claims and links never print', async () => {
    const s = new Store();
    s.files.set(KEY('d1'), text(item('d1', 'o1', [entry('e1', 'a'), entry('e2', 'a')])));
    const p = await plan(s, sub('o1', [entry('e1', 'a', withLinks(['d1', '', 'd2'])), entry('e2', 'a', withLinks(['', 'd2', '']))]));
    const out = summaryLines(p);
    expect(out).toContain('entries to gain links 2');
    expect(out).toContain('links 3');
    expect(out).toContain('writes 1');
    expect(out).toContain(`planSha256 ${p.planSha256}`);
    expect(out.filter((l) => !l.startsWith('planSha256')).join('\n')).not.toMatch(/d1|d2|o1|e1/); // the hash line is hex and may hold any of those letters
  });
});

describe('applyLinks and onlyQuestionLinksChanged', () => {
  const before = text(item('d1', 'o1', [entry('e1', 'a'), entry('e2', 'a')]));
  const adds: LinkAddition[] = [{ entryId: 'e1', ids: ['d1', '', ''] }];
  const after = applyLinks(before, adds);

  it('true for a clean addition; false for a changed existing value (even while another entry gains), an added or removed entry, another field, a no-op, a non-round-trip file', () => {
    expect(onlyQuestionLinksChanged(before, after)).toBe(true);
    const changed = JSON.parse(after) as { transcript: { metadata: { synthesis: Record<string, unknown> } }[] };
    changed.transcript[0]!.metadata.synthesis.unresolved_question_disagreement_ids = ['d2', '', '']; // e1's existing links change ...
    const both = applyLinks(text(changed), [{ entryId: 'e2', ids: ['d2', '', ''] }]); // ... while e2 gains
    expect(onlyQuestionLinksChanged(after, text(JSON.parse(both)))).toBe(false);
    expect(onlyQuestionLinksChanged(after, both)).toBe(false);
    expect(onlyQuestionLinksChanged(after, applyLinks(after, [{ entryId: 'e2', ids: ['d2', '', ''] }]))).toBe(true); // an existing value kept, another entry gained
    const t = JSON.parse(after); t.transcript.push(entry('e3', 'a'));
    expect(onlyQuestionLinksChanged(before, text(t))).toBe(false);
    const r = JSON.parse(after); r.transcript.pop();
    expect(onlyQuestionLinksChanged(before, text(r))).toBe(false);
    expect(onlyQuestionLinksChanged(before, after.replace('text e2', 'text changed'))).toBe(false);
    expect(onlyQuestionLinksChanged(before, before)).toBe(false);
    expect(onlyQuestionLinksChanged(before, JSON.stringify(JSON.parse(after)))).toBe(false);
    expect(onlyQuestionLinksChanged('{nope', after)).toBe(false);
  });
  it('refuses an entry that already has the links, and one with no synthesis', () => {
    expect(() => applyLinks(after, adds)).toThrow(/already has the question links/);
    expect(() => applyLinks(text(item('d1', 'o1', [entry('e1', 'a', null)])), adds)).toThrow(/no synthesis/);
  });
  it('keeps the item\'s own BOM and trailing newline byte for byte, and adds neither', () => {
    const bom = '﻿' + before + '\n';
    expect(applyLinks(bom, adds)).toBe('﻿' + after + '\n');
    expect(applyLinks(before, adds).endsWith('\n')).toBe(false);
    expect(applyLinks(before + '\n', adds).endsWith('}\n')).toBe(true);
  });
  it('a submission file with a BOM is read', async () => {
    const idx = await buildSourceIndex(subs('﻿' + sub('o1', [entry('e1', 'a', withLinks(['d1', '', '']))])), new Set(['o1']), digestSource);
    expect(idx.byOriginal.get('o1')).toHaveLength(1);
    expect(idx.unreadable).toBe(0);
  });
  it('only an approved debate submission of a wanted original is kept; every other one is counted and dropped', async () => {
    const good = [entry('e1', 'a', withLinks(['d1', '', '']))];
    const idx = await buildSourceIndex(subs(sub('o1', good), sub('o2', good), sub('o1', good, { status: 'pending' }), sub('o1', good, { type: 'chat' }), '{nope'), new Set(['o1']), digestSource);
    expect([...idx.byOriginal.keys()]).toEqual(['o1']);
    expect(idx.byOriginal.get('o1')).toHaveLength(1);
    expect(idx.scanned).toBe(5);
    expect(idx.unreadable).toBe(1);
  });
});

describe('apply and rollback', () => {
  const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 't2664-'));
  async function planned() {
    const s = new Store();
    for (const i of ['d1', 'd2']) s.files.set(KEY(i), text(item(i, `o-${i}`, [entry('e1', 'a')])));
    const p = await plan(s, sub('o-d1', [entry('e1', 'a', withLinks(['d1', '', '']))]), sub('o-d2', [entry('e1', 'a', withLinks(['', 'd2', '']))]));
    return { s, p };
  }
  const base = (s: Store, p: Awaited<ReturnType<typeof dryRun>>, dir: string) => ({ plan: p, expectSha256: p.planSha256, frozenSha256: p.planSha256, go: 't/2664#99', files: s.list(), write: s.write, backups: new BackupDir(dir) });

  it('writes exactly the plan, is idempotent, and rollback restores the originals; --only is a canary of one', async () => {
    const { s, p } = await planned();
    const originals = new Map(s.files);
    const dir = tmp();
    expect((await apply({ ...base(s, p, dir), only: [p.entries[0]!.keySha256] })).written).toBe(1);
    expect((await apply(base(s, p, dir))).written).toBe(1);
    expect(JSON.parse(s.files.get(KEY('d1'))!).transcript[0].metadata.synthesis.unresolved_question_disagreement_ids).toEqual(['d1', '', '']);
    expect((await apply(base(s, p, dir))).alreadyDone).toBe(2);
    expect((await rollback({ backups: new BackupDir(dir), files: s.list(), write: s.write })).restored).toBe(2);
    expect(s.files).toEqual(originals);
  });
  it('a plan that names a dispute the item does not publish, more links than questions, an edited list, or another entry is refused', async () => {
    const { s, p } = await planned();
    const raw = s.files.get(KEY('d1'))!;
    const e = p.entries[0]!;
    const bind = (additions: LinkAddition[]) => ({ ...e, additions, bindingSha256: additionsHashOf(additions) });
    expect(() => assertEntryBindsLinks(bind([{ entryId: 'e1', ids: ['d9', '', ''] }]), raw)).toThrow(/link projection returns/);
    expect(() => assertEntryBindsLinks(bind([{ entryId: 'e1', ids: ['d1', '', '', 'd2'] }]), raw)).toThrow(/link projection returns/);
    expect(() => assertEntryBindsLinks({ ...e, additions: [{ entryId: 'e1', ids: ['d2', '', ''] }] }, raw)).toThrow(/signed hash/);
    expect(() => assertEntryBindsLinks(bind([{ entryId: 'nope', ids: ['d1', '', ''] }]), raw)).toThrow(/not an entry/);
  });
});

describe('the exported projections are the only ones used; the CLI prints through reportFatal', () => {
  it('the tool imports projectSynthesis and projectQuestionDisputeIds and copies none of their limits', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'storage', 'communityQuestionLinksReprojection.ts'), 'utf8');
    expect(src).toMatch(/import \{ projectSynthesis, projectQuestionDisputeIds \} from '\.\.\/community\/argumentNetworkProjection\.js'/);
    expect(src).not.toMatch(/QUESTION_DISPUTE_IDS_MAX|QUESTION_DISPUTE_ID_PATTERN|\.slice\(0, ?200\)|\{1,40\}/);
  });
  it('an Azure-style error prints class and HTTP status only; the CLI main guard calls reportFatal', () => {
    class RestError extends Error { statusCode = 403; }
    const lines: string[] = []; let code = -1;
    reportFatal(new RestError('GET https://acct.blob.core.windows.net/community?sig=SECRET request id 1234'), (l) => lines.push(l), (c) => { code = c; });
    expect(lines.join()).toBe('RestError (HTTP 403): the run stopped on an unexpected error; the details are not printed');
    expect(code).toBe(1);
    const cli = fs.readFileSync(path.join(__dirname, '..', 'storage', 'communityQuestionLinksReprojectionCli.ts'), 'utf8');
    expect(cli).toMatch(/main\(\)\.catch\(\(err: unknown\) => reportFatal\(err\)\)/);
  });
});
