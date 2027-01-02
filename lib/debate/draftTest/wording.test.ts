// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearGlobalRecorder, setGlobalRecorder } from '../../flight-recorder/index.js';
import type { TranscriptEntry } from '../types/session.js';
import type { DraftFix, DraftProblem, DraftTest } from './types.js';
import { wordingRequest, wordPart } from './wording.js';

const TEXT = 'Agencies shall report annually. Violators pay a fine [as set by rule].';

const said = (id: string, camp: string, changes: string[]): TranscriptEntry => ({
  id, metadata: { draft: { part_id: 'P1', round: 1, camp, reply: { problems: [{ quote: 'Agencies shall report annually.', what: 'x' }], fixes: changes.map(change => ({ problem: 'N1', change })), verdicts: [], notes: [], own: [], taxonomy_ids: [] } } },
} as unknown as TranscriptEntry);

const transcript = [
  said('e1', 'skeptic', ['Require agencies to report quarterly to Congress.']),
  said('e2', 'safetyist', ['Require agencies to report to Congress quarterly, within 30 days.']),
];

const fix = (id: string, text: string, entry_ids: string[]): DraftFix => ({ id, text, ai_drafted: false, entry_ids });
const problem = (id: string, quote: string, fixes: DraftFix[], extra: Partial<DraftProblem> = {}): DraftProblem =>
  ({ id, title: id, quote, what: `wrong with ${id}`, raised_by: ['skeptic'], entry_ids: ['e1'], fixes, ...extra });

const draft = (problems: DraftProblem[]): DraftTest => ({
  agenda: ['P1'],
  parts: [{ id: 'P1', title: 'p', text: TEXT, after: '', state: 'done', entry_ids: ['e1', 'e2'], problems, checked_by: { model: 'm', same_family: true } }],
});

const quarterly = fix('P1-1-F1', 'Require agencies to report quarterly to Congress.', ['e1', 'e2']);
const one = (): DraftTest => draft([problem('P1-1', 'Agencies shall report annually.', [quarterly])]);
const reply = (...rows: object[]): string => JSON.stringify({ changes: rows });

async function worded(test: DraftTest, ...answers: string[]) {
  const prompts: string[] = [];
  const saved: DraftTest[] = [];
  const out = await wordPart(test, 'P1', transcript, {
    model: 'm', save: async t => { saved.push(t); },
    ask: async p => { prompts.push(p); return answers[Math.min(prompts.length, answers.length) - 1]; },
  });
  return { prompts, saved, part: out.parts[0], fix: out.parts[0].problems![0].fixes[0] };
}

describe('the wording of a change (t/4030)', () => {
  beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}); });
  afterEach(() => { vi.restoreAllMocks(); });

  it('shows every proposing critic its own words', async () => {
    const { prompts } = await worded(one(), reply({ n: 1, revised: 'Agencies shall report quarterly.' }));
    expect(prompts[0]).toContain('[1] Proposed by the skeptic and the safetyist.\nMarked words: "Agencies shall report annually."\nWhat goes wrong: wrong with P1-1');
    expect(prompts[0]).toContain('- safetyist: Require agencies to report to Congress quarterly, within 30 days.');
  });

  it('saves the wording with the words it replaces and its blanks', async () => {
    const out = await worded(one(), reply({ n: 1, revised: 'Agencies shall report every [number of months] months.', blanks: [{ blank: '[number of months]', decide: 'how often' }] }));
    expect(out.fix).toMatchObject({ replaces: 'Agencies shall report annually.', revised: 'Agencies shall report every [number of months] months.', blanks: [{ blank: '[number of months]', decide: 'how often' }] });
    expect(out.part.worded_by).toBe('m');
    expect(out.saved).toHaveLength(1);
  });

  it('saves a removal and a reason for no wording', async () => {
    expect((await worded(one(), reply({ n: 1, remove: true }))).fix).toMatchObject({ replaces: 'Agencies shall report annually.', remove: true });
    const none = (await worded(one(), reply({ n: 1, revised: '', no_wording: 'It states only an aim.' }))).fix;
    expect(none.no_wording).toBe('It states only an aim.');
    expect(none).not.toHaveProperty('revised');
  });

  it.each([
    ['a bracket that is not listed', { revised: 'Report every [n] months.' }],
    ['a listed blank with no decision', { revised: 'Report every [n] months.', blanks: [{ blank: '[n]', decide: '' }] }],
    ['the marked words unchanged', { revised: 'Agencies shall report annually.' }],
    ['a label', { revised: 'Report as S1 says.' }],
    ['a blank of six words', { revised: 'Report every [number of months between each report].', blanks: [{ blank: '[number of months between each report]', decide: 'how often' }] }],
    ['the marked words spaced differently', { revised: 'Agencies  shall report\nannually.' }],
    ['removing and rewriting at once', { remove: true, revised: 'Report.' }],
    ['nothing at all', { revised: '' }],
  ])('drops %s, keeping the description', async (_name, row) => {
    const out = await worded(one(), reply({ n: 1, ...row }));
    expect(out.fix).toEqual(quarterly);
    expect(out.part.worded_by).toBe('m');
  });

  it('keeps a bracket that is in the marked words', async () => {
    const test = draft([problem('P1-1', 'Violators pay a fine [as set by rule].', [quarterly])]);
    const out = await worded(test, reply({ n: 1, revised: 'Violators pay a yearly fine [as set by rule].' }));
    expect(out.fix.revised).toBe('Violators pay a yearly fine [as set by rule].');
  });

  it('asks about a joined change with the words it was made for', () => {
    const other = fix('P1-2-F1', 'Require agencies to report quarterly to Congress.', ['e2']);
    const kept = problem('P1-1', 'Violators pay a fine [as set by rule].', [fix('P1-1-F1', 'Cap fines.', ['e1']), other]);
    const member = problem('P1-2', 'Agencies shall report annually.', [other]);
    const joined = { ...kept, joined_from: [problem('P1-1', kept.quote, [kept.fixes[0]]), member] };
    const { changes, leftOut } = wordingRequest(draft([joined]).parts[0], transcript);
    expect(changes.map(c => [c.fixId, c.marked, c.what])).toEqual([['P1-2-F1', 'Agencies shall report annually.', 'wrong with P1-2']]);
    // No statement proposes 'Cap fines.', so there are no own words to hold the wording to.
    expect(leftOut).toEqual(['P1-1-F1']);
  });

  it('asks once more for an unreadable reply, then leaves the part to be tried again', async () => {
    const out = await worded(one(), 'not json');
    expect(out.prompts).toHaveLength(2);
    expect(out.part.worded_by).toBeUndefined();
    expect(out.saved).toHaveLength(0);
  });

  it('does not call twice, and not before the second check', async () => {
    const done = one();
    done.parts[0].worded_by = 'm';
    const unchecked = one();
    delete unchecked.parts[0].checked_by;
    for (const test of [done, unchecked]) {
      const ask = vi.fn();
      await wordPart(test, 'P1', transcript, { model: 'm', save: async () => {}, ask });
      expect(ask).not.toHaveBeenCalled();
    }
  });

  const second = fix('P1-1-F2', 'Require agencies to report quarterly to Congress and publish it.', ['e1', 'e2']);
  const two = (): DraftTest => draft([problem('P1-1', 'Agencies shall report annually.', [quarterly, second])]);

  it('logs none of the words of a reply it cannot read', async () => {
    const record = vi.fn();
    setGlobalRecorder({ record } as unknown as Parameters<typeof setGlobalRecorder>[0]);
    try {
      await worded(one(), '{"changes": ZZDRAFTWORDS and then some trailing text');
      expect(record).toHaveBeenCalled();
      expect(JSON.stringify([record.mock.calls, vi.mocked(console.warn).mock.calls])).not.toContain('ZZ');
    } finally {
      clearGlobalRecorder();
    }
  });

  it('logs the name of a failed call\u2019s error and never its message', async () => {
    await wordPart(one(), 'P1', transcript, { model: 'm', save: async () => {}, ask: async () => { throw new TypeError('ZZDRAFTWORDS'); } });
    const logged = JSON.stringify(vi.mocked(console.warn).mock.calls);
    expect(logged).toContain('TypeError');
    expect(logged).not.toContain('ZZ');
  });

  it('asks once more for a skipped change, and keeps the wording it already has', async () => {
    const out = await worded(two(), reply({ n: 1, revised: 'First answer.' }), reply({ n: 1, revised: 'Second answer.' }, { n: 2, revised: 'Filled in.' }));
    expect(out.prompts).toHaveLength(2);
    expect(out.part.problems![0].fixes.map(f => f.revised)).toEqual(['First answer.', 'Filled in.']);
  });

  it('does not ask about words the passage no longer holds, or about a change the AI drafted', () => {
    const drafted = { ...fix('P1-2-F2', quarterly.text, ['e1']), ai_drafted: true };
    const { changes, leftOut } = wordingRequest(draft([problem('P1-1', 'Words since taken out.', [quarterly]), problem('P1-2', 'Agencies shall report annually.', [drafted])]).parts[0], transcript);
    expect(changes).toEqual([]);
    expect(leftOut).toEqual(['P1-1-F1']);
  });

  it('lends a change no critic from the same change made for other words', () => {
    const here = fix('P1-1-F1', quarterly.text, ['e1']);
    const there = fix('P1-2-F1', quarterly.text, ['e2']);
    const members = [problem('P1-1', 'Agencies shall report annually.', [here]), problem('P1-2', 'Violators pay a fine [as set by rule].', [there])];
    const { changes } = wordingRequest(draft([{ ...members[0], joined_from: members }]).parts[0], transcript);
    expect(changes.map(c => c.critics.map(k => k.camp))).toEqual([['skeptic']]);
  });

  it('makes no second call after a Stop', async () => {
    const stop = new AbortController();
    const ask = vi.fn(async () => { stop.abort(); return 'not json'; });
    await wordPart(one(), 'P1', transcript, { model: 'm', save: async () => {}, ask, signal: stop.signal });
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('quotes the change of a critic\u2019s latest reply that is closest to the listed one', () => {
    const both = [said('e1', 'skeptic', ['Cap the fines.', 'Require agencies to report quarterly.'])];
    const { changes } = wordingRequest(draft([problem('P1-1', 'Agencies shall report annually.', [fix('P1-1-F1', 'Require agencies to report quarterly.', ['e1'])])]).parts[0], both);
    expect(changes[0].critics).toEqual([{ camp: 'skeptic', words: 'Require agencies to report quarterly.' }]);
  });

  /** The wording kept for one change to `marked`. */
  const kept = async (marked: string, row: object): Promise<DraftFix> => {
    const test = draft([problem('P1-1', marked, [quarterly])]);
    test.parts[0].text = marked;
    return (await worded(test, reply({ n: 1, ...row }))).fix;
  };

  it('keeps a label that is already in the marked words', async () => {
    expect((await kept('Report under form S1.', { revised: 'Report yearly under form S1.' })).revised).toBe('Report yearly under form S1.');
  });

  it('drops wording that only redraws the quote marks', async () => {
    expect(await kept('Pay a "civil" fine to the agency\'s fund.', { revised: 'Pay a \u201ccivil\u201d fine to the agency\u2019s fund.' })).toEqual(quarterly);
  });

  it('saves only the listed blanks that are in the wording', async () => {
    const out = await kept('Agencies shall report annually.', { revised: 'Report every [n] months.', blanks: [{ blank: '[n]', decide: 'how often' }, { blank: '[office]', decide: 'to whom' }] });
    expect(out.blanks).toEqual([{ blank: '[n]', decide: 'how often' }]);
  });

  it('accepts a blank of five words', async () => {
    const blank = '[months between one report and]';
    expect((await kept('Agencies shall report annually.', { revised: `Report every ${blank}.`, blanks: [{ blank, decide: 'how often' }] })).revised).toBe(`Report every ${blank}.`);
  });

  it('makes no call for a list waiting for its second check', async () => {
    const test = one();
    test.parts[0].list_stale = true;
    const ask = vi.fn();
    await wordPart(test, 'P1', transcript, { model: 'm', save: async () => {}, ask });
    expect(ask).not.toHaveBeenCalled();
  });
});
