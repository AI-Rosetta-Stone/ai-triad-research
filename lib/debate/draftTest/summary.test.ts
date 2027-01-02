// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { TranscriptEntry } from '../types/session.js';
import type { PartTurn } from './listing.js';
import { splitDraft } from './parts.js';
import type { DraftReply } from './reply.js';
import { fromWording, summarizePart, type SummaryDeps } from './summary.js';
import type { DraftNote, DraftTest } from './types.js';

const PART = 'The vendor keeps records. Fines apply.';
const reply = (position: 'objection' | 'none', over: Partial<DraftReply> = {}): DraftReply =>
  ({ position, problems: [], fixes: [], verdicts: [], notes: [], own: [], taxonomy_ids: [], ...over });
const objecting = reply('objection', {
  problems: [{ quote: 'Fines apply.', what: 'No ceiling is set on the fine.' }],
  fixes: [{ problem: 'N1', change: 'Cap the fine at a share of turnover.' }],
  notes: [{ quote: 'keeps records', note: 'No one is named to read them.', kind: 'nobody_named' }, { quote: 'Fines apply.', note: 'Vague.', kind: 'unclear' }],
});

function debated(replies: Record<string, DraftReply | undefined>, fixed = false): { test: DraftTest; transcript: TranscriptEntry[] } {
  const transcript = Object.entries(replies).map(([camp, r], i): TranscriptEntry => ({
    id: `e${i + 1}`, timestamp: 't', type: 'statement', speaker: camp as TranscriptEntry['speaker'], content: '', taxonomy_refs: [],
    metadata: { draft: { part: 'P1', round: 1, camp: camp as PartTurn['camp'], reply: r } satisfies PartTurn },
  }));
  const part = { ...splitDraft(PART)[0], state: 'done' as const, entry_ids: transcript.map(e => e.id), ...(fixed ? { fixed: true as const } : {}) };
  return { test: { parts: [part], agenda: ['P1'] }, transcript };
}

const source = { statement: 'S1', sentence: 'On "Fines apply.": No ceiling is set on the fine.' };
const listed = (over: object = {}): object => ({ draft_words: 'Fines apply.', what_goes_wrong: 'The fine has no upper limit.', sources: [source], critic: '', changes: [], to_find_out: '', ...over });
const answer = (...problems: object[]): string => JSON.stringify({ problems });

function deps(...answers: string[]): { deps: SummaryDeps; prompts: string[] } {
  const prompts: string[] = [];
  return { prompts, deps: { ask: async p => { prompts.push(p); return answers[Math.min(prompts.length, answers.length) - 1]; }, save: async () => {} } };
}

describe('summarizePart', () => {
  beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}); });
  afterEach(() => { vi.restoreAllMocks(); });

  it('lists one problem for the same words', () => {
    const note = (by: string, quote: string, kind: DraftNote['kind'] = 'nobody_named'): DraftNote => ({ by, quote, kind, note: `${by} on ${quote}`, entry_ids: [`e-${by}`] });
    const made = fromWording(
      [note('a', 'keeps'), note('b', 'keeps records', 'impossible'), note('c', 'Fines apply'), note('a', 'at once'), note('c', 'records for a year')],
    );
    // 'keeps' is part of 'keeps records', so it joins it; the rest are other words.
    expect(made.map(p => p.quote)).toEqual(['keeps records', 'Fines apply', 'at once', 'records for a year']);
    expect(made[0]).toMatchObject({ what: 'b on keeps records', raised_by: ['b', 'a'], entry_ids: ['e-b', 'e-a'] });
  });

  it('lists a cited problem and change, and adds the wording notes by code', async () => {
    const { test, transcript } = debated({ skeptic: objecting, safetyist: reply('none') });
    const d = deps(answer(listed({ changes: [{ change: 'Cap the fine.', cost: 'Weaker deterrence.', objections: [{ statement: 'S2', objection: 'A cap invites gaming.' }], statements: ['S1'] }] })));
    const part = (await summarizePart(test, 'P1', transcript, d.deps)).parts[0];
    expect(d.prompts).toHaveLength(1);
    expect(d.prompts[0]).not.toContain('Drafting note');
    expect(part.problems![0]).toMatchObject({ id: 'P1-1', quote: 'Fines apply.', raised_by: ['skeptic'], entry_ids: ['e1'] });
    expect(part.problems![0].fixes[0]).toMatchObject({ id: 'P1-1-F1', text: 'Cap the fine.', ai_drafted: false, entry_ids: ['e1'], cost: { text: 'Weaker deterrence.' }, objection: { by: 'safetyist', entry_ids: ['e2'] } });
    expect(part.problems![1]).toMatchObject({ id: 'P1-2', quote: 'keeps records', from_wording: true, fixes: [] });
    expect(part.problems).toHaveLength(2);
    expect(part.notes).toHaveLength(2);
    expect(part.checked_by).toBeUndefined();
  });

  it('also lists a note on words a debated problem quotes, for the joining call to decide (t/4020)', async () => {
    const noted = reply('objection', { ...objecting, notes: [{ quote: 'Fines apply', note: 'No one is named to set them.', kind: 'nobody_named' }] });
    const { test, transcript } = debated({ skeptic: noted });
    const part = (await summarizePart(test, 'P1', transcript, deps(answer(listed())).deps)).parts[0];
    expect(part.problems!.map(p => [p.quote, p.from_wording === true])).toEqual([['Fines apply.', false], ['Fines apply', true]]);
    expect(part.problems![1].what).toBe('No one is named to set them.');
    expect(part.notes).toHaveLength(1);
  });

  const changeListedAs = async (change: string): Promise<string> => {
    const { test, transcript } = debated({ skeptic: objecting, safetyist: reply('none') });
    const d = deps(answer(listed({ changes: [{ change, statements: ['S1'] }] })));
    return (await summarizePart(test, 'P1', transcript, d.deps)).parts[0].problems![0].fixes[0].text;
  };

  it('cuts the summary\'s note on who else said it from a change (t/3878)', async () => {
    expect(await changeListedAs('Add: "Cap the fine." S1 accepts the part on this condition; S5 and S8 also put this wording forward.')).toBe('Add: "Cap the fine."');
    expect(await changeListedAs('Cap the fine. S5, S6 and S8 also propose this.')).toBe('Cap the fine.');
  });

  it('cuts only the note, keeping what follows it and notes after quoted words', async () => {
    expect(await changeListedAs('Cap the fine. S1 accepts this. Also delete clause 4.')).toBe('Cap the fine. Also delete clause 4.');
    expect(await changeListedAs('Add: "Records are kept. S3 supports exports." S5 also proposes this.')).toBe('Add: "Records are kept. S3 supports exports."');
  });

  it('keeps a sentence that carries a condition or new words, belongs to the change, or sits inside quotes', async () => {
    for (const change of [
      'Cap the fine. S1 accepts this only if a ceiling is added.',
      'Cap the fine. S1 accepts this but wants a ceiling.',
      'Cap the fine. S1 raises the ceiling to 2%.',
      'Cap the fine. S5 also raises the ceiling.',
      'Cap the fine. S5 also proposes a five-year limit.',
      'Cap the fine. S5 also supports deleting clause 4.',
      'Cap the fine. S1 accepts this with a ceiling of 2%.',
      'Cap the fine. S1 proposes this, after a two-year pilot.',
      'Cap the fine. S1 supports exports.',
      'Cap the fine. S1 accepts this; the ceiling is 2%.',
      'Adopt the S1 replacement, adding a ceiling.',
      'Add: "Records are kept. S3 also supports this." Then cap the fine.',
      'Add: “Records are kept. S3 also supports this.”',
      "Add: 'Records are kept. S3 also supports this.'",
      // The note words end mid-quotation, so only the quote protection keeps them.
      'Add: "Records are kept. S3 also supports this. Exports are logged." Audits follow.',
      'Add: “Records are kept. S3 also supports this. Exports are logged.” Audits follow.',
      "Add: 'Records are kept. S3 also supports this. Exports are logged.' Audits follow.",
      "Add: 'The system's log is kept. S3 also supports this. Exports are logged.' Audits follow.",
      'S1 accepts this.',
    ]) {
      expect(await changeListedAs(change)).toBe(change);
    }
  });

  it("matches the summary's quotes over line ends and saves the part's own words (t/3985)", async () => {
    const { test, transcript } = debated({ accelerationist: objecting });
    test.parts[0].text = 'The vendor keeps records. Fines\n    apply.';
    // The summary's statement sentence comes back in other marks and spacing than the statement has.
    const { deps: d } = deps(answer(listed({ sources: [{ statement: 'S1', sentence: 'On “Fines apply.”:  No ceiling is set on the fine.' }] })));
    const out = await summarizePart(test, 'P1', transcript, d);
    expect(out.parts[0].problems!.filter(p => !p.from_wording).map(p => p.quote)).toEqual(['Fines\n    apply.']);
  });

  it('takes no objection to a change from the debater who proposed it', async () => {
    const { test, transcript } = debated({ skeptic: objecting, safetyist: reply('none') });
    const d = deps(answer(listed({ changes: [{ change: 'Cap the fine.', objections: [{ statement: 'S1', objection: 'A cap invites gaming.' }], statements: ['S1'] }] })));
    const fix = (await summarizePart(test, 'P1', transcript, d.deps)).parts[0].problems![0].fixes[0];
    expect(fix.text).toBe('Cap the fine.');
    expect(fix.objection).toBeUndefined();
  });

  it('drops what does not quote the part and a statement word for word, and asks again', async () => {
    const { test, transcript } = debated({ skeptic: objecting });
    const d = deps(answer(listed({ draft_words: 'Fines are large.' }), listed({ sources: [{ statement: 'S1', sentence: 'It said no such thing.' }] }), listed({ sources: [{ ...source, statement: 'S9' }] })));
    // A viewpoint still opposes the part, so an empty list is a failed summary, not 'no problems'.
    expect(await summarizePart(test, 'P1', transcript, d.deps)).toBe(test);
    expect(d.prompts).toHaveLength(2);
  });

  it('takes an empty list as a failed summary only while a viewpoint still opposes the part', async () => {
    const { test, transcript } = debated({ skeptic: objecting });
    expect(await summarizePart(test, 'P1', transcript, deps(answer()).deps)).toBe(test);
    transcript.push({ ...transcript[0], id: 'e2', content: 'Withdrawn.', metadata: { draft: { part: 'P1', round: 2, camp: 'skeptic', reply: reply('none') } satisfies PartTurn } });
    test.parts[0].entry_ids.push('e2');
    const part = (await summarizePart(test, 'P1', transcript, deps(answer()).deps)).parts[0];
    expect(part.problems!.every(p => p.from_wording)).toBe(true);
  });

  it('asks again when an opposing viewpoint is in no problem, and keeps the better answer', async () => {
    const { test, transcript } = debated({ skeptic: objecting, safetyist: objecting });
    const both = listed({ sources: [source, { ...source, statement: 'S2' }] });
    const d = deps(answer(both, listed({ draft_words: 'Fines are large.' })), answer(listed()));
    const part = (await summarizePart(test, 'P1', transcript, d.deps)).parts[0];
    expect(d.prompts).toHaveLength(2);
    expect(part.problems![0].raised_by).toEqual(['skeptic', 'safetyist']);

    const one = deps(answer(listed()), answer(both));
    expect((await summarizePart(test, 'P1', transcript, one.deps)).parts[0].problems![0].raised_by).toEqual(['skeptic', 'safetyist']);
    expect(one.prompts).toHaveLength(2);
  });

  it('keeps what the author put on a problem when the list is rebuilt', async () => {
    const { test, transcript } = debated({ skeptic: objecting });
    const first = await summarizePart(test, 'P1', transcript, deps(answer(listed())).deps);
    first.parts[0].problems![0].answer = { kind: 'kept', reply: 'my reason' };
    const again = await summarizePart(first, 'P1', transcript, deps(answer(listed({ what_goes_wrong: 'Said another way.' }))).deps);
    expect(again.parts[0].problems![0]).toMatchObject({ id: 'P1-1', what: 'Said another way.', answer: { kind: 'kept', reply: 'my reason' } });
    expect(again.parts[0]).not.toHaveProperty('earlier');
  });

  it('clears the stale mark only when a new list is saved', async () => {
    const { test, transcript } = debated({ skeptic: objecting });
    test.parts[0].list_stale = true;
    const failed = await summarizePart(test, 'P1', transcript, deps('not json', 'not json').deps);
    expect(failed.parts[0].list_stale).toBe(true);
    const listedAgain = await summarizePart(test, 'P1', transcript, deps(answer(listed())).deps);
    expect(listedAgain.parts[0]).not.toHaveProperty('list_stale');
  });

  it('saves the viewpoints that still oppose the part but are in no listed problem', async () => {
    const { test, transcript } = debated({ skeptic: objecting, safetyist: objecting, accelerationist: reply('none') });
    const part = (await summarizePart(test, 'P1', transcript, deps(answer(listed())).deps)).parts[0];
    expect(part.unlisted_opposition).toEqual(['safetyist']);
    const all = deps(answer(listed({ sources: [source, { ...source, statement: 'S2' }] })));
    expect((await summarizePart(test, 'P1', transcript, all.deps)).parts[0]).not.toHaveProperty('unlisted_opposition');
  });

  it('never logs a failed call by its message, which can quote the draft', async () => {
    const { test, transcript } = debated({ skeptic: objecting });
    const d = deps('unused');
    d.deps.ask = async () => { throw new Error(`rejected request: ${PART}`); };
    expect(await summarizePart(test, 'P1', transcript, d.deps)).toBe(test);
    const logged = vi.mocked(console.warn).mock.calls.flat().map(String).join(' ');
    expect(logged).toContain('the AI call failed (Error)');
    expect(logged).not.toContain('Fines apply');
  });

  it('never takes a failed summary to mean there is no problem', async () => {
    const { test, transcript } = debated({ skeptic: objecting });
    const d = deps('not json');
    const after = await summarizePart(test, 'P1', transcript, d.deps);
    expect(after).toBe(test);
    expect(after.parts[0].problems).toBeUndefined();
  });

  it('makes no call when nobody opposed the part', async () => {
    const { test, transcript } = debated({ skeptic: reply('none'), safetyist: reply('none') });
    const d = deps('unused');
    expect((await summarizePart(test, 'P1', transcript, d.deps)).parts[0].problems).toEqual([]);
    expect(d.prompts).toHaveLength(0);
  });

  it('lists a reply, and no change, for a part that cannot change', async () => {
    const { test, transcript } = debated({ skeptic: objecting }, true);
    const d = deps(answer(listed({ changes: [{ change: 'Cap it.', statements: ['S1'] }], replies: [{ reply: 'The court sets it.', unanswered: 'No limit.', statements: ['S1'] }] })));
    const problem = (await summarizePart(test, 'P1', transcript, d.deps)).parts[0].problems![0];
    expect(problem.fixes).toEqual([]);
    expect(problem.reply_draft).toEqual({ text: 'The court sets it.', does_not_answer: 'No limit.', entry_ids: ['e1'] });
  });

  it('refuses a part that has not finished its debate', async () => {
    const { test, transcript } = debated({ skeptic: objecting });
    test.parts[0].state = 'stopped';
    await expect(summarizePart(test, 'P1', transcript, deps('x').deps)).rejects.toThrow(/not finished/);
  });
});

describe('summarizePart, later rounds', () => {
  beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}); });
  afterEach(() => { vi.restoreAllMocks(); });

  it('shows a later round its own answer, or the first one marked as such, and expects no withdrawn objection', async () => {
    const { test, transcript } = debated({ skeptic: objecting, safetyist: objecting });
    const later = (id: string, camp: PartTurn['camp'], r: DraftReply): TranscriptEntry => ({ ...transcript[0], id, speaker: camp, content: `${id} says`, metadata: { draft: { part: 'P1', round: 2, camp, reply: r } satisfies PartTurn } });
    transcript.push(later('e3', 'skeptic', reply('none')), later('e4', 'safetyist', { ...reply('none'), position: undefined }));
    test.parts[0].entry_ids.push('e3', 'e4');
    const d = deps(answer(listed({ sources: [{ ...source, statement: 'S2' }] })));
    await summarizePart(test, 'P1', transcript, d.deps);
    expect(d.prompts[0]).toContain('[S3] skeptic, answer: none\n');
    expect(d.prompts[0]).toContain('[S4] safetyist, answer: objection (first-round answer)');
    expect(d.prompts).toHaveLength(1);
  });

  it('has a new list\u2019s changes worded again (t/4030)', async () => {
    const { test, transcript } = debated({ skeptic: objecting });
    test.parts[0].worded_by = 'm';
    const part = (await summarizePart(test, 'P1', transcript, deps(answer(listed())).deps)).parts[0];
    expect(part.problems!.length).toBeGreaterThan(0);
    expect(part.worded_by).toBeUndefined();
  });
});
