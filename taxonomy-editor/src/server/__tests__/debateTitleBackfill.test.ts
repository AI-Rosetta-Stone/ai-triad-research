// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** t/2150 (D-162): the pure core of the debate-title backfill. Fakes only: no network, no storage. */

import { describe, it, expect } from 'vitest';
import {
  classify, applyTitle, onlyTitleFieldsAdded, SpendMeter, dryRun, apply, planHash, sha256, estimateInputTokens,
  type Target, type DraftResult, type Plan, type KnownTitle,
} from '../storage/debateTitleBackfill.js';

const TOPIC_60 = 'x'.repeat(60);
const TOPIC_61 = 'A long typed topic that is certainly longer than sixty characters in total, yes.';

function debate(over: Record<string, unknown> = {}, topicOver: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'd-1', title: 'Top level title', source_type: 'url', source_ref: 'https://example.org/a', source_content: '# Heading\nBody text of the source.',
    topic: { original: 'o', refined: null, final: 'final text', ...topicOver }, transcript: [{ speaker: 'a', text: 'hello' }], ...over,
  };
}
const raw = (d: Record<string, unknown>, nl = true): string => JSON.stringify(d, null, 2) + (nl ? '\n' : '');

async function* files(items: Array<{ key: string; raw: string }>) { for (const i of items) yield i; }
const meter = (cap = 3) => new SpendMeter(cap, { inputPer1M: 0.1, outputPer1M: 0.4 });
const ok = (title: string): DraftResult => ({ title, provenance: 'ai-drafted', model: 'gemini-2.5-flash-lite' });

describe('classify (D-162, D-159)', () => {
  it('a url or document debate without topic.title is a target; with a title it is skipped', () => {
    expect(classify(raw(debate()))).toMatchObject({ kind: 'target', target: { cls: 'url_or_document', sourceType: 'url', debateId: 'd-1' } });
    expect(classify(raw(debate({ source_type: 'document' })))).toMatchObject({ kind: 'target', target: { sourceType: 'document' } });
    expect(classify(raw(debate({}, { title: 'Already' })))).toEqual({ kind: 'skip', reason: 'has_title' });
    expect(classify(raw(debate({}, { title: '   ' })))).toMatchObject({ kind: 'target' }); // blank counts as no title
  });
  it('a typed topic is a target only when topic.final is longer than 60 characters', () => {
    expect(classify(raw(debate({ source_type: 'topic', source_content: undefined }, { final: TOPIC_60 })))).toEqual({ kind: 'skip', reason: 'topic_le_60' });
    expect(classify(raw(debate({ source_type: 'topic' }, { final: TOPIC_61 })))).toMatchObject({ kind: 'target', target: { cls: 'long_topic', topicText: TOPIC_61 } });
    expect(classify(raw(debate({ source_type: 'topic' }, { final: 'x'.repeat(61) })))).toMatchObject({ kind: 'target' });
  });
  it('other source types, empty sources, non-debates and non-JSON are skipped with a reason', () => {
    expect(classify(raw(debate({ source_type: 'situations' })))).toEqual({ kind: 'skip', reason: 'other_source_type' });
    expect(classify(raw(debate({ source_type: undefined })))).toEqual({ kind: 'skip', reason: 'other_source_type' });
    expect(classify(raw(debate({ source_content: '  ' })))).toEqual({ kind: 'skip', reason: 'no_source_text' });
    expect(classify(raw(debate({ id: undefined })))).toEqual({ kind: 'skip', reason: 'not_a_debate' });
    expect(classify('not json')).toEqual({ kind: 'skip', reason: 'unparseable' });
    expect(classify('[1,2]')).toEqual({ kind: 'skip', reason: 'not_a_debate' });
  });
  it('a file the standard serializer would reformat is skipped (never rewritten), a BOM and a missing trailing newline are kept', () => {
    const compact = classify(JSON.stringify(debate()));
    expect(compact).toEqual({ kind: 'skip', reason: 'not_roundtrip' });
    expect(classify('﻿' + raw(debate()))).toMatchObject({ kind: 'target' });
    expect(classify(raw(debate(), false))).toMatchObject({ kind: 'target' });
    expect(classify(raw(debate()).replace(/\n/g, '\r\n'))).toEqual({ kind: 'skip', reason: 'not_roundtrip' });
  });
  it('reads a community copy\'s original_id (private) into the target and nowhere else', () => {
    const c = classify(raw(debate({ source_type: 'topic', community_metadata: { original_id: 'src-9', owner_storage_id: 'u1' } }, { final: TOPIC_61 })));
    expect(c.kind === 'target' && c.target.originalId).toBe('src-9');
  });
});

describe('applyTitle adds exactly three topic fields and nothing else', () => {
  it('adds title, title_provenance and title_model; every other byte of structure is unchanged', () => {
    const before = raw(debate());
    const after = applyTitle(before, { title: 'A good title', provenance: 'ai-drafted', model: 'm' });
    const a = JSON.parse(after) as Record<string, any>; const b = JSON.parse(before) as Record<string, any>;
    expect(a.topic.title).toBe('A good title'); expect(a.topic.title_provenance).toBe('ai-drafted'); expect(a.topic.title_model).toBe('m');
    expect(a.topic.final).toBe(b.topic.final); expect(a.title).toBe(b.title); expect(a.transcript).toEqual(b.transcript);
    expect(onlyTitleFieldsAdded(before, after)).toBe(true);
    expect(after.endsWith('\n')).toBe(true);
    expect(applyTitle(raw(debate(), false), { title: 't', provenance: 'ai-drafted', model: 'm' }).endsWith('\n')).toBe(false);
    expect(applyTitle('﻿' + before, { title: 't', provenance: 'ai-drafted', model: 'm' }).startsWith('﻿')).toBe(true);
  });
  it('never overwrites a non-empty title (an admin edit-on-promote may have set it) and refuses a file that does not round-trip', () => {
    expect(() => applyTitle(raw(debate({}, { title: 'Admin set' })), { title: 'x', provenance: 'ai-drafted', model: 'm' })).toThrow(/already has a title/);
    expect(() => applyTitle(JSON.stringify(debate()), { title: 'x', provenance: 'ai-drafted', model: 'm' })).toThrow(/round-trip/);
  });
  it('onlyTitleFieldsAdded rejects any other change: topic.final, the top-level title, the transcript, an extra field', () => {
    const before = raw(debate());
    const good = JSON.parse(applyTitle(before, { title: 't', provenance: 'ai-drafted', model: 'm' })) as Record<string, any>;
    const text = (o: unknown) => JSON.stringify(o, null, 2) + '\n';
    expect(onlyTitleFieldsAdded(before, text({ ...good, topic: { ...good.topic, final: 'changed' } }))).toBe(false);
    expect(onlyTitleFieldsAdded(before, text({ ...good, title: 'changed' }))).toBe(false);
    expect(onlyTitleFieldsAdded(before, text({ ...good, transcript: [] }))).toBe(false);
    expect(onlyTitleFieldsAdded(before, text({ ...good, extra: 1 }))).toBe(false);
    expect(onlyTitleFieldsAdded(before, text({ ...good, topic: { ...good.topic, other: 1 } }))).toBe(false);
  });
});

describe('SpendMeter stops BEFORE the call that could pass the cap', () => {
  it('permits while the worst case fits, refuses and stays stopped once it would not', () => {
    const m = new SpendMeter(0.001, { inputPer1M: 1, outputPer1M: 1 }); // $0.001 cap = 1,000 tokens in total
    expect(m.permit(300, 300)).toBe(true);
    m.record({ promptTokens: 300, completionTokens: 300 }, 300, 300); // $0.0006
    expect(m.spent).toBeCloseTo(0.0006, 9);
    expect(m.permit(300, 300)).toBe(false); // 0.0006 + 0.0006 > 0.001
    expect(m.isStopped).toBe(true);
    expect(m.permit(1, 1)).toBe(false); // stays stopped
    expect(m.spent).toBeLessThanOrEqual(m.cap);
  });
  it('a call with no usage is charged its worst case; a bad cap is refused', () => {
    const m = meter(3);
    expect(m.record(undefined, 1000, 500)).toBeCloseTo(m.worstCase(1000, 500), 12);
    expect(() => new SpendMeter(0, { inputPer1M: 1, outputPer1M: 1 })).toThrow();
    expect(() => new SpendMeter(Number.NaN, { inputPer1M: 1, outputPer1M: 1 })).toThrow();
  });
  it('estimateInputTokens is conservative (3 chars per token plus the template)', () => {
    expect(estimateInputTokens(3000)).toBe(1000 + 800);
  });
});

describe('SpendMeter pins (Quality p/17#268)', () => {
  it('prices input and output separately: a swapped price gives a different cost', () => {
    const m = new SpendMeter(3, { inputPer1M: 1, outputPer1M: 4 });
    expect(m.worstCase(1000, 500)).toBeCloseTo((1000 * 1 + 500 * 4) / 1e6, 12); // 0.003
    expect(m.record({ promptTokens: 200, completionTokens: 100 }, 1, 1)).toBeCloseTo((200 * 1 + 100 * 4) / 1e6, 12); // 0.0006
    expect(m.spent).toBeCloseTo(0.0006, 12);
  });
  it('permits a call whose worst case lands exactly on the cap, refuses one cent over', () => {
    const exact = new SpendMeter(2, { inputPer1M: 1e6, outputPer1M: 1e6 }); // $1 per token
    exact.record({ promptTokens: 1, completionTokens: 0 }, 1, 0); // spent $1
    expect(exact.permit(1, 0)).toBe(true); // 1 + 1 == cap 2: allowed
    const over = new SpendMeter(2, { inputPer1M: 1e6, outputPer1M: 1e6 });
    over.record({ promptTokens: 1, completionTokens: 0 }, 1, 0);
    expect(over.permit(2, 0)).toBe(false); // 1 + 2 > cap 2
    const cent = new SpendMeter(0.01, { inputPer1M: 1e4, outputPer1M: 1e4 }); // $0.01 per token
    expect(cent.permit(1, 0)).toBe(true); // exactly the cap
    const cent2 = new SpendMeter(0.01, { inputPer1M: 1e4, outputPer1M: 1e4 });
    expect(cent2.permit(1, 1)).toBe(false); // $0.02
  });
});

describe('planHash', () => {
  it('does not depend on the order of the entries', () => {
    const e = (k: string) => ({ keySha256: k, debateId: k, cls: 'long_topic' as const, sha256Before: `b${k}`, sha256After: `a${k}`, title: 't', provenance: 'ai-drafted' as const });
    expect(planHash([e('1'), e('2'), e('3')])).toBe(planHash([e('3'), e('1'), e('2')]));
    expect(planHash([e('1'), e('2')])).not.toBe(planHash([e('1'), e('3')]));
  });
});

describe('dryRun', () => {
  const urlDoc = (id: string, over: Record<string, unknown> = {}) => raw(debate({ id, ...over }));
  const run = (items: Array<{ key: string; raw: string }>, draft: (t: Target) => Promise<DraftResult | null>, m = meter(), sourceTitles?: ReadonlyMap<string, KnownTitle>) =>
    dryRun({ files: files(items), draft, meter: m, ticket: 't/2150', store: 'test', model: 'gemini-2.5-flash-lite', ...(sourceTitles ? { sourceTitles } : {}) });

  it('titles the targets, counts every skip reason, writes nothing, and hashes the plan', async () => {
    const plan = await run([
      { key: 'users/u1/debates/debate-a.json', raw: urlDoc('a') },
      { key: 'users/u1/debates/debate-b.json', raw: raw(debate({ id: 'b', source_type: 'topic' }, { final: TOPIC_61 })) },
      { key: 'users/u1/debates/debate-c.json', raw: raw(debate({ id: 'c' }, { title: 'Has one' })) },
      { key: 'users/u1/debates/debate-d.json', raw: raw(debate({ id: 'd', source_type: 'topic' }, { final: 'short' })) },
    ], async t => ok(`Title for ${t.debateId}`));
    expect(plan.entries.map(e => [e.debateId, e.cls, e.title])).toEqual([['a', 'url_or_document', 'Title for a'], ['b', 'long_topic', 'Title for b']]);
    expect(plan.skipCounts).toEqual({ has_title: 1, topic_le_60: 1 });
    expect(plan.planSha256).toBe(planHash(plan.entries));
    expect(JSON.stringify(plan)).not.toContain('users/u1'); // the plan carries key hashes, never a user id
    expect(plan.entries[0].sha256Before).toBe(sha256(urlDoc('a')));
    expect(plan.entries[0].sha256After).not.toBe(plan.entries[0].sha256Before);
  });
  it('onlyClass long_topic titles only the long typed topics: no call, no plan entry, counted as class_filtered (D-163)', async () => {
    let calls = 0;
    const plan = await dryRun({
      files: files([
        { key: 'k1', raw: urlDoc('a') },
        { key: 'k2', raw: raw(debate({ id: 'b', source_type: 'topic' }, { final: TOPIC_61 })) },
      ]),
      draft: async t => { calls++; return ok(`Title for ${t.debateId}`); }, meter: meter(), ticket: 't/2150', store: 'test', model: 'gemini-2.5-flash-lite', onlyClass: 'long_topic',
    });
    expect(calls).toBe(1);
    expect(plan.entries.map(e => [e.debateId, e.cls])).toEqual([['b', 'long_topic']]);
    expect(plan.skipCounts).toEqual({ class_filtered: 1 });
  });
  it('a fallback or failed draft is skipped and listed, never written (TL p/50#371)', async () => {
    const plan = await run([
      { key: 'k1', raw: urlDoc('a') }, { key: 'k2', raw: urlDoc('b') }, { key: 'k3', raw: urlDoc('c') },
    ], async t => (t.debateId === 'a' ? { title: 'fallback title', provenance: 'fallback' } : t.debateId === 'b' ? null : ok('Fine')));
    expect(plan.entries.map(e => e.debateId)).toEqual(['c']);
    expect(plan.listed.map(l => [l.debateId, l.reason])).toEqual([['a', 'fallback_not_written'], ['b', 'no_draft']]);
  });
  it('an ai-drafted result with no model is listed, never written (Quality p/17#268)', async () => {
    const plan = await run([{ key: 'k1', raw: urlDoc('a') }], async () => ({ title: 'No model recorded', provenance: 'ai-drafted' }));
    expect(plan.entries).toEqual([]);
    expect(plan.listed.map(l => [l.debateId, l.reason])).toEqual([['a', 'fallback_not_written']]);
  });
  it('once the meter has stopped the draft function is not called again (Quality p/17#268)', async () => {
    const m = new SpendMeter(0.0001, { inputPer1M: 1, outputPer1M: 1 });
    let calls = 0;
    const draft = async () => { calls++; m.permit(1e9, 1e9); return null; }; // does not check permit itself: only the run loop can stop later calls
    const plan = await run([{ key: 'k1', raw: urlDoc('a') }, { key: 'k2', raw: urlDoc('b') }, { key: 'k3', raw: urlDoc('c') }], draft, m);
    expect(calls).toBe(1);
    expect(plan.listed.map(l => [l.debateId, l.reason])).toEqual([['a', 'not_attempted_spend_cap'], ['b', 'not_attempted_spend_cap'], ['c', 'not_attempted_spend_cap']]);
  });
  it('a draft that throws is listed as no_draft and the run continues', async () => {
    const plan = await run([{ key: 'k1', raw: urlDoc('a') }, { key: 'k2', raw: urlDoc('b') }], async t => { if (t.debateId === 'a') throw new Error('boom'); return ok('Fine'); });
    expect(plan.entries.map(e => e.debateId)).toEqual(['b']);
    expect(plan.listed).toMatchObject([{ debateId: 'a', reason: 'no_draft' }]);
  });
  it('the spend cap stops the run before the call that would pass it; the rest are listed as not attempted, none is written', async () => {
    const m = new SpendMeter(0.0001, { inputPer1M: 1, outputPer1M: 1 });
    const draft = async (t: Target) => {
      if (!m.permit(40, 20)) return null; // what the CLI's generate wrapper does
      m.record({ promptTokens: 40, completionTokens: 20 }, 40, 20);
      return ok(`T ${t.debateId}`);
    };
    const plan = await run([{ key: 'k1', raw: urlDoc('a') }, { key: 'k2', raw: urlDoc('b') }, { key: 'k3', raw: urlDoc('c') }], draft, m);
    expect(plan.capReached).toBe(true);
    expect(plan.spentUsd).toBeLessThanOrEqual(0.0001);
    expect(plan.entries.map(e => e.debateId)).toEqual(['a']);
    expect(plan.listed.map(l => [l.debateId, l.reason])).toEqual([['b', 'not_attempted_spend_cap'], ['c', 'not_attempted_spend_cap']]);
  });
  it('a community copy reuses its source debate\'s title with NO call; a gone source is titled on its own; original_id never reaches the plan', async () => {
    const community = (id: string, originalId: string) => raw(debate({ id, source_type: 'topic', community_metadata: { original_id: originalId, owner_storage_id: 'owner-1' } }, { final: TOPIC_61 }));
    let calls = 0;
    const sourceTitles = new Map<string, KnownTitle>([['src-1', { title: 'Source title', provenance: 'ai-drafted', model: 'gemini-2.5-flash-lite', topicFinalSha256: sha256(TOPIC_61) }]]);
    const plan = await run([{ key: 'c1', raw: community('c1', 'src-1') }, { key: 'c2', raw: community('c2', 'gone-id') }], async () => { calls++; return ok('Own title'); }, meter(), sourceTitles);
    expect(calls).toBe(1);
    expect(plan.entries.map(e => [e.debateId, e.title, e.reusedFromSource === true])).toEqual([['c1', 'Source title', true], ['c2', 'Own title', false]]);
    expect(JSON.stringify(plan)).not.toMatch(/src-1|gone-id|owner-1/);
  });
  it('a community copy whose topic.final differs from its source\'s (an admin edit) is titled on its own, not from the source (p/79#9)', async () => {
    const community = raw(debate({ id: 'c', source_type: 'topic', community_metadata: { original_id: 'src-1' } }, { final: TOPIC_61 }));
    const sourceTitles = new Map<string, KnownTitle>([['src-1', { title: 'Source title', provenance: 'ai-drafted', model: 'm', topicFinalSha256: sha256('the source had other words') }]]);
    let calls = 0;
    const plan = await run([{ key: 'c', raw: community }], async () => { calls++; return ok('Own title'); }, meter(), sourceTitles);
    expect(calls).toBe(1);
    expect(plan.entries[0]).toMatchObject({ title: 'Own title' });
    expect(plan.entries[0].reusedFromSource).toBeUndefined();
  });
  it('the user-area pass hands the community pass its titles: drafted ones and ones already there', async () => {
    const userPlan = await run([{ key: 'u1', raw: urlDoc('src-a') }, { key: 'u2', raw: raw(debate({ id: 'src-b' }, { title: 'Admin title', final: TOPIC_61 })) }], async () => ok('Drafted'));
    expect(userPlan.titleIndex['src-a']).toMatchObject({ title: 'Drafted', provenance: 'ai-drafted' });
    expect(userPlan.titleIndex['src-b']).toMatchObject({ title: 'Admin title', provenance: 'human-edited' });
    const comm = raw(debate({ id: 'c', source_type: 'topic', community_metadata: { original_id: 'src-b' } }, { final: TOPIC_61 }));
    let calls = 0;
    const plan = await run([{ key: 'c', raw: comm }], async () => { calls++; return ok('x'); }, meter(), new Map(Object.entries(userPlan.titleIndex)));
    expect(calls).toBe(0);
    expect(plan.entries[0]).toMatchObject({ title: 'Admin title', provenance: 'human-edited', reusedFromSource: true });
  });
});

describe('apply writes exactly the signed plan, with no AI call', () => {
  const setup = async () => {
    const a = raw(debate({ id: 'a' })); const b = raw(debate({ id: 'b' }));
    const plan = await dryRun({ files: files([{ key: 'ka', raw: a }, { key: 'kb', raw: b }]), draft: async t => ok(`T ${t.debateId}`), meter: meter(), ticket: 't/2150', store: 's', model: 'm' });
    return { a, b, plan };
  };
  const store = (init: Record<string, string>) => {
    const m = new Map(Object.entries(init)); const writes: string[] = [];
    return { m, writes, files: () => files([...m].map(([key, raw]) => ({ key, raw }))), write: async (key: string, expected: string, next: string) => { if (m.get(key) !== expected) return false; m.set(key, next); writes.push(key); return true; } };
  };

  it('writes each planned file once; a second apply is a no-op (idempotent)', async () => {
    const { a, b, plan } = await setup(); const s = store({ ka: a, kb: b });
    const r1 = await apply({ plan, files: s.files(), write: s.write });
    expect(r1).toMatchObject({ written: 2, alreadyTitled: 0, conflicts: [], missing: [] });
    for (const e of plan.entries) expect(sha256(s.m.get(e.keySha256 === sha256('ka') ? 'ka' : 'kb') as string)).toBe(e.sha256After);
    const r2 = await apply({ plan, files: s.files(), write: s.write });
    expect(r2).toMatchObject({ written: 0, alreadyTitled: 2 });
    expect(s.writes).toHaveLength(2);
  });
  it('a file edited since the dry run is a conflict and is not touched', async () => {
    const { a, b, plan } = await setup(); const edited = raw(debate({ id: 'a', title: 'User edit' }));
    const s = store({ ka: edited, kb: b });
    const r = await apply({ plan, files: s.files(), write: s.write });
    expect(r).toMatchObject({ written: 1, conflicts: ['a'] });
    expect(s.m.get('ka')).toBe(edited);
  });
  it('a write that loses a race (the precondition fails) is a conflict; a planned file that is gone is reported missing', async () => {
    const { a, b, plan } = await setup(); const s = store({ ka: a, kb: b });
    const r = await apply({ plan, files: s.files(), write: async () => false });
    expect(r.conflicts.sort()).toEqual(['a', 'b']); expect(r.written).toBe(0);
    const only = store({ ka: a });
    expect((await apply({ plan, files: only.files(), write: only.write })).missing).toEqual(['b']);
  });
  it('a tampered plan (titles changed after signing) is refused', async () => {
    const { a, b, plan } = await setup(); const s = store({ ka: a, kb: b });
    const tampered: Plan = { ...plan, entries: plan.entries.map(e => ({ ...e, sha256After: sha256('other') })) };
    await expect(apply({ plan: tampered, files: s.files(), write: s.write })).rejects.toThrow(/hash/);
  });
  it('a title swapped inside the plan without its after-hash does not write (the file would not match the signed hash)', async () => {
    const { a, b, plan } = await setup(); const s = store({ ka: a, kb: b });
    const swapped: Plan = { ...plan, entries: plan.entries.map(e => ({ ...e, title: 'Injected title' })) };
    const r = await apply({ plan: swapped, files: s.files(), write: s.write });
    expect(r.written).toBe(0); expect(r.conflicts).toHaveLength(2);
  });
});
