// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node

/** t/2538: the pure core of the Community chat short-title backfill. */

import { describe, it, expect } from 'vitest';
import { classifyChat, applyShortTitle, onlyTitleFieldsAdded, chatDryRun, chatApply, chatPlanHash, CHAT_SHORT_TITLE_MAX_CHARS, type ChatPlan, type ChatDraft } from '../storage/chatTitleBackfill.js';
import { SpendMeter, sha256 } from '../storage/debateTitleBackfill.js';

const LONG = 'What requirements should communities place on datacenters that want to connect to the local grid and use its water?';
const chat = (o: Record<string, unknown> = {}): string => JSON.stringify({ id: 'c1', title: `${LONG.slice(0, 57)}...`, topic: LONG, mode: 'ask', created_at: '2026-01-01', transcript: [{ speaker: 'user', content: 'hi' }], ...o }, null, 2) + '\n';
async function* files(m: Record<string, string>) { for (const [key, raw] of Object.entries(m)) yield { key, raw }; }
const meter = () => new SpendMeter(1, { inputPer1M: 1, outputPer1M: 1 });
const drafts = (title = 'Datacenter rules for local communities', provenance: ChatDraft['provenance'] = 'ai-drafted') => async (): Promise<ChatDraft | null> => ({ title, provenance, model: 'gemini-2.5-flash-lite' });

describe('classifyChat', () => {
  it('targets a chat whose topic is longer than the cap and has no short title', () => {
    expect(classifyChat(chat())).toEqual({ kind: 'target', target: { chatId: 'c1', topicText: LONG } });
  });
  it.each([
    ['has_short_title', chat({ short_title: 'Already there' })],
    ['human_edited', chat({ short_title: 'Admin title', title_provenance: 'human-edited' })],
    ['human_edited', chat({ title_provenance: 'human-edited' })], // human-edited wins even with no short title
    ['title_edited', chat({ title: 'Grid and water rules' })], // an old user rename: a typed title is never shadowed
    ['topic_within_cap', chat({ topic: 'x'.repeat(CHAT_SHORT_TITLE_MAX_CHARS) })],
    ['not_a_chat', chat({ topic: '' })],
    ['not_a_chat', chat({ id: undefined })],
    ['unparseable', '{nope'],
    ['not_roundtrip', JSON.stringify({ id: 'c', topic: LONG })], // compact, not the 2-space form
  ])('skips as %s', (reason, raw) => { expect(classifyChat(raw)).toEqual({ kind: 'skip', reason }); });
});

describe('applyShortTitle', () => {
  it('adds the three top-level fields and changes nothing else (title, topic, transcript byte for byte)', () => {
    const before = chat(); const after = applyShortTitle(before, { shortTitle: 'T', model: 'm' });
    const b = JSON.parse(before) as Record<string, unknown>; const a = JSON.parse(after) as Record<string, unknown>;
    expect(a).toEqual({ ...b, short_title: 'T', title_provenance: 'ai-drafted', title_model: 'm' });
    expect(onlyTitleFieldsAdded(before, after)).toBe(true);
    expect(after.endsWith('\n')).toBe(true);
  });
  it('refuses a human-edited chat and a chat that already has a short title', () => {
    expect(() => applyShortTitle(chat({ title_provenance: 'human-edited' }), { shortTitle: 'T', model: 'm' })).toThrow(/human-edited/);
    expect(() => applyShortTitle(chat({ short_title: 'x' }), { shortTitle: 'T', model: 'm' })).toThrow(/already/);
  });
  it('onlyTitleFieldsAdded is false when another field changes', () => {
    const before = chat();
    const tampered = JSON.stringify({ ...JSON.parse(before), title: 'changed', short_title: 'T', title_provenance: 'ai-drafted', title_model: 'm' }, null, 2) + '\n';
    expect(onlyTitleFieldsAdded(before, tampered)).toBe(false);
  });
});

describe('chatDryRun', () => {
  it('plans a drafted title, skips the rest by reason, and writes nothing', async () => {
    const plan = await chatDryRun({ files: files({ a: chat({ id: 'a' }), b: chat({ id: 'b', short_title: 's' }), c: chat({ id: 'c', title_provenance: 'human-edited' }), d: chat({ id: 'd', topic: 'short' }) }), draft: drafts(), meter: meter(), ticket: 't/2538', store: 'prod', model: 'm' });
    expect(plan.entries).toHaveLength(1);
    expect(plan.entries[0]).toMatchObject({ chatId: 'a', keySha256: sha256('a'), sha256Before: sha256(chat({ id: 'a' })), shortTitle: 'Datacenter rules for local communities' });
    expect(plan.skipCounts).toEqual({ has_short_title: 1, human_edited: 1, topic_within_cap: 1 });
    expect(plan.planSha256).toBe(chatPlanHash(plan.entries));
  });
  it('once the spend cap has stopped the meter, every remaining chat is listed as not attempted and no draft is called', async () => {
    const m = new SpendMeter(0.000001, { inputPer1M: 1000, outputPer1M: 1000 });
    expect(m.permit(1000, 1000)).toBe(false); // the worst case passes the cap: the meter stays stopped
    let called = 0;
    const plan = await chatDryRun({ files: files({ a: chat({ id: 'a' }), b: chat({ id: 'b' }) }), draft: async () => { called++; return null; }, meter: m, ticket: 't', store: 's', model: 'm' });
    expect(called).toBe(0);
    expect(plan.entries).toEqual([]);
    expect(plan.listed.map((l) => l.reason)).toEqual(['not_attempted_spend_cap', 'not_attempted_spend_cap']);
    expect(plan.capReached).toBe(true);
  });
  it('a meter that stops DURING the draft call turns a fallback result into not-attempted, and an ai-drafted result is still planned (the check after the draft)', async () => {
    const stopsDuring = (provenance: ChatDraft['provenance']) => {
      const m = new SpendMeter(0.000001, { inputPer1M: 1000, outputPer1M: 1000 });
      return { m, draft: async (): Promise<ChatDraft | null> => { m.permit(1000, 1000); return { title: 'Datacenter rules for local communities', provenance, model: 'm' }; } };
    };
    const fb = stopsDuring('fallback');
    const planFb = await chatDryRun({ files: files({ a: chat({ id: 'a' }) }), draft: fb.draft, meter: fb.m, ticket: 't', store: 's', model: 'm' });
    expect(planFb.entries).toEqual([]);
    expect(planFb.listed).toMatchObject([{ reason: 'not_attempted_spend_cap' }]); // not 'fallback_not_written': the cap is the reason
    const ok = stopsDuring('ai-drafted');
    const planOk = await chatDryRun({ files: files({ a: chat({ id: 'a' }) }), draft: ok.draft, meter: ok.m, ticket: 't', store: 's', model: 'm' });
    expect(planOk.entries).toHaveLength(1); // a title that WAS drafted is kept even though the meter stopped
    expect(planOk.capReached).toBe(true);
  });
  it('a fallback or failed draft is listed, never written', async () => {
    const fb = await chatDryRun({ files: files({ a: chat() }), draft: drafts('cut text', 'fallback'), meter: meter(), ticket: 't', store: 's', model: 'm' });
    expect(fb.entries).toEqual([]); expect(fb.listed).toMatchObject([{ reason: 'fallback_not_written' }]);
    const bad = await chatDryRun({ files: files({ a: chat() }), draft: async () => { throw new Error('x'); }, meter: meter(), ticket: 't', store: 's', model: 'm' });
    expect(bad.entries).toEqual([]); expect(bad.listed).toMatchObject([{ reason: 'no_draft' }]);
  });
});

async function planFor(m: Record<string, string>): Promise<ChatPlan> {
  return chatDryRun({ files: files(m), draft: drafts(), meter: meter(), ticket: 't/2538', store: 'prod', model: 'm' });
}
const store = (m: Record<string, string>) => ({ m, writes: [] as string[], saves: [] as string[], write: async (k: string, exp: string, next: string) => { if (m[k] !== exp) return false; m[k] = next; store.last = k; return true; } });
store.last = '';

describe('chatApply', () => {
  it('writes exactly the plan, saves the original bytes BEFORE each write, and is idempotent', async () => {
    const m = { a: chat({ id: 'a' }), b: chat({ id: 'b' }) }; const plan = await planFor({ ...m });
    const order: string[] = []; const orig = { ...m };
    const write = async (k: string, exp: string, next: string) => { order.push(`write ${k}`); if (m[k as 'a'] !== exp) return false; m[k as 'a'] = next; return true; };
    const r = await chatApply({ plan, files: files(m), write, backups: { save: (k) => { order.push(`save ${k.slice(0, 4)}`); } } });
    expect(r).toMatchObject({ written: 2, alreadyTitled: 0, conflicts: [], missing: [] });
    expect(order.filter(o => o.startsWith('save')).length).toBe(2);
    expect(order.indexOf(`save ${sha256('a').slice(0, 4)}`)).toBeLessThan(order.indexOf('write a'));
    expect(JSON.parse(m.a)).toMatchObject({ short_title: 'Datacenter rules for local communities', title_provenance: 'ai-drafted', topic: LONG, title: JSON.parse(orig.a).title });
    const again = await chatApply({ plan, files: files(m), write });
    expect(again).toMatchObject({ written: 0, alreadyTitled: 2 });
  });
  it('a chat edited since the plan is a conflict and is never overwritten; a missing chat is listed', async () => {
    const m = { a: chat({ id: 'a' }), b: chat({ id: 'b' }) }; const plan = await planFor({ ...m });
    const edited = chat({ id: 'a', mode: 'debate' }); const live = { a: edited };
    const r = await chatApply({ plan, files: files(live), write: async (k, exp, next) => { if (live[k as 'a'] !== exp) return false; live[k as 'a'] = next; return true; } });
    expect(r.written).toBe(0); expect(r.conflicts).toEqual(['a']); expect(r.missing).toEqual(['b']);
    expect(live.a).toBe(edited);
  });
  it('a chat that became human-edited after the plan is a conflict (the bytes differ), nothing is written', async () => {
    const m = { a: chat({ id: 'a' }) }; const plan = await planFor({ ...m });
    const live = { a: chat({ id: 'a', title_provenance: 'human-edited', short_title: 'Admin' }) }; let writes = 0;
    const r = await chatApply({ plan, files: files(live), write: async () => { writes++; return true; } });
    expect(r.conflicts).toEqual(['a']); expect(writes).toBe(0);
  });
  it('--only (canary) writes just that entry; --exclude leaves one out; a key not in the plan, or both flags on one key, refuses before any write', async () => {
    const m = { a: chat({ id: 'a' }), b: chat({ id: 'b' }), c: chat({ id: 'c' }) }; const plan = await planFor({ ...m });
    let writes: string[] = []; const w = async (k: string) => { writes.push(k); return true; };
    const r1 = await chatApply({ plan, files: files(m), write: w, only: [sha256('b')] });
    expect(r1).toMatchObject({ written: 1, notSelected: 2 }); expect(writes).toEqual(['b']);
    writes = [];
    const r2 = await chatApply({ plan, files: files(m), write: w, exclude: [sha256('c')] });
    expect(r2).toMatchObject({ written: 2, excluded: [sha256('c')] }); expect(writes.sort()).toEqual(['a', 'b']);
    writes = [];
    await expect(chatApply({ plan, files: files(m), write: w, only: [sha256('zzz')] })).rejects.toThrow(/not a full key hash/);
    await expect(chatApply({ plan, files: files(m), write: w, only: [sha256('a')], exclude: [sha256('a')] })).rejects.toThrow(/also excluded/);
    await expect(chatApply({ plan, files: files(m), write: w, only: [] })).rejects.toThrow(/no key hash/);
    expect(writes).toEqual([]);
  });
  it('refuses a plan whose entries no longer match its hash', async () => {
    const plan = await planFor({ a: chat() });
    await expect(chatApply({ plan: { ...plan, entries: [{ ...plan.entries[0]!, sha256After: 'f'.repeat(64) }] }, files: files({}), write: async () => true })).rejects.toThrow(/own hash/);
  });
});
