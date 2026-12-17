// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2527 (t/2525 step B, CL pilot design t/2525#2): `areas_of_agreement[].support`. The prompt gains one paragraph only when the option is on and statements
// are labelled; the check afterwards keeps each item that is verbatim and by that camp, relocates a quote the camp really said under the wrong id, drops
// any other item with a WARN, and NEVER downgrades or removes the point.
import { describe, it, expect, vi } from 'vitest';
import { validateAgreementSupport } from './synthesisAgreementSupport.js';
import type { SharedConditionEntry } from './synthesisSharedCondition.js';
import { synthExtractPrompt, AGREEMENT_SUPPORT_PARAGRAPH } from './prompts/synthesis.js';
import { runSynthesisPhases } from './synthesisPhases.js';
import type { TranscriptEntry } from './types.js';

const entries: SharedConditionEntry[] = [
  { id: 'e1', speaker: 'accelerationist', content: 'Opening words with nothing to quote here.' },
  { id: 'e2', speaker: 'safetyist', content: 'We both want audits   of the\nlargest models before release.' },
  { id: 'e3', speaker: 'accelerationist', content: 'Yes, audits of the largest models before release are fine by me.' },
  { id: 'e4', speaker: 'safetyist', content: 'Again: audits of the largest models before release matter most.' },
  { id: 'e5', speaker: 'skeptic', content: 'Audits of the largest models before release are theatre, honestly.' },
];
const item = (pover: string, entry_id: string, quote: string) => ({ pover, entry_id, quote });
const point = (support: unknown, povers = ['accelerationist', 'safetyist']) => ({ point: 'Audit the largest models before release', povers, support });
const run = (p: unknown, enabled = true) => {
  const warn = vi.fn();
  const agreements = [p];
  const counts = validateAgreementSupport(agreements, entries, enabled, warn);
  return { out: agreements[0] as { point?: string; povers?: string[]; support?: unknown[] }, counts, warn };
};
const QUOTE = 'audits of the largest models before release';

describe('validateAgreementSupport keeps what each camp really said', () => {
  it('keeps an item in the named statement as it is, with the real entry id and no WARN but the summary', () => {
    const { out, counts, warn } = run(point([item('accelerationist', 'S3', QUOTE)]));
    expect(out.support).toEqual([{ pover: 'accelerationist', entry_id: 'e3', quote: QUOTE }]);
    expect(counts).toEqual({ claimed: 1, kept: 1, relocated: 0, dropped: 0 });
    expect(warn.mock.calls.map(c => c[1])).toEqual(['claimed 1, kept 1, relocated 0, dropped 0']);
  });

  it('relocates a quote the camp really said under the wrong id, once, with one WARN naming both ids', () => {
    const { out, counts, warn } = run(point([item('accelerationist', 'S1', QUOTE)]));
    expect(out.support).toEqual([{ pover: 'accelerationist', entry_id: 'e3', quote: QUOTE }]);
    expect(counts).toMatchObject({ claimed: 1, kept: 1, relocated: 1, dropped: 0 });
    const notes = warn.mock.calls.map(c => String(c[1])).filter(m => m.includes('relocated from'));
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain('S1 to S3');
  });

  it('with the quote in two statements by the camp, takes the first in transcript order and says so', () => {
    const { out, warn } = run(point([item('safetyist', 'S1', QUOTE)]));
    expect(out.support).toEqual([{ pover: 'safetyist', entry_id: 'e2', quote: QUOTE }]);
    expect(warn.mock.calls.map(c => String(c[1])).join('\n')).toContain('in 2 statements by safetyist, the first in transcript order was taken');
  });

  it('reads curly and straight quotes alike, and keeps whitespace-normalised text', () => {
    const e: SharedConditionEntry[] = [{ id: 'x1', speaker: 'safetyist', content: 'It’s clear that “audits” of the largest models matter.' }];
    const agreements = [point([item('safetyist', 'S1', `It's clear that "audits" of the largest models`)], ['safetyist'])];
    const counts = validateAgreementSupport(agreements, e, true);
    expect(counts.kept).toBe(1);
  });
});

describe('validateAgreementSupport drops an item, never the point', () => {
  it('drops a quote that only ANOTHER camp said, with one WARN', () => {
    const { out, counts, warn } = run(point([item('accelerationist', 'S5', 'Audits of the largest models before release are theatre')]));
    expect(out.support).toEqual([]);
    expect(counts).toMatchObject({ claimed: 1, kept: 0, dropped: 1 });
    expect(warn.mock.calls.some(c => String(c[1]).includes('the quote is not in the statement it names') || String(c[1]).includes('statement by skeptic'))).toBe(true);
  });

  it('drops a quote that no statement holds', () => {
    const { out, counts } = run(point([item('safetyist', 'S2', 'invented words that nobody wrote anywhere')]));
    expect(out.support).toEqual([]);
    expect(counts.dropped).toBe(1);
  });

  it('drops a camp that is not one of the point\'s povers', () => {
    const { out, counts, warn } = run(point([item('skeptic', 'S5', 'Audits of the largest models before release are theatre')]));
    expect(out.support).toEqual([]);
    expect(counts.dropped).toBe(1);
    expect(warn.mock.calls.some(c => String(c[1]).includes("not one of the point's povers"))).toBe(true);
  });

  it('drops a quote of fewer than five words, an id that is not a statement label, and a malformed item', () => {
    const { out, counts } = run(point([item('safetyist', 'S2', 'audits of the largest'), item('safetyist', 'e2', QUOTE), 'nope', item('safetyist', 'S99', QUOTE)]));
    expect(out.support).toEqual([{ pover: 'safetyist', entry_id: 'e2', quote: QUOTE }]); // S99 names no statement but the camp's own statement holds it: relocated
    expect(counts).toMatchObject({ claimed: 4, kept: 1, dropped: 3, relocated: 1 });
  });

  it('keeps the point and its povers when every item is dropped, and keeps the good item beside a bad one', () => {
    const allBad = run(point([item('safetyist', 'S2', 'invented words that nobody wrote anywhere')]));
    expect(allBad.out).toMatchObject({ point: 'Audit the largest models before release', povers: ['accelerationist', 'safetyist'], support: [] });
    const mixed = run(point([item('accelerationist', 'S3', QUOTE), item('safetyist', 'S2', 'invented words that nobody wrote anywhere')]));
    expect((mixed.out.support as unknown[]).length).toBe(1);
    expect(mixed.counts).toMatchObject({ claimed: 2, kept: 1, dropped: 1 });
  });
});

describe('validateAgreementSupport with the option off or a point without support', () => {
  it('off: removes a support the model sent anyway and counts nothing', () => {
    const { out, counts, warn } = run(point([item('accelerationist', 'S3', QUOTE)]), false);
    expect('support' in out).toBe(false);
    expect(counts).toEqual({ claimed: 0, kept: 0, relocated: 0, dropped: 0 });
    expect(warn).not.toHaveBeenCalled();
  });
  it('on: a point the model left without support gets none added, and a support that is not a list is removed', () => {
    const none = run({ point: 'p', povers: ['safetyist'] });
    expect('support' in none.out).toBe(false);
    expect('support' in run(point('a string')).out).toBe(false);
  });
  it('is a no-op for agreements that are not a list', () => {
    expect(validateAgreementSupport(undefined, entries, true)).toEqual({ claimed: 0, kept: 0, relocated: 0, dropped: 0 });
  });
});

describe('the prompt and runSynthesisPhases with the option', () => {
  const transcript = entries.map((e, i) => ({ id: e.id, speaker: e.speaker, type: 'statement', content: e.content, timestamp: `t${i}`, taxonomy_refs: [] }) as unknown as TranscriptEntry);
  const phase1 = (support: unknown) => JSON.stringify({ areas_of_agreement: [point(support)], areas_of_disagreement: [], cruxes: [], unresolved_questions: [] });
  async function go(agreementSupport: boolean | undefined, support: unknown) {
    const prompts: string[] = [];
    const warn = vi.fn();
    const generate = vi.fn(async (prompt: string, label: string) => {
      if (/Extract/.test(label)) { prompts.push(prompt); return phase1(support); }
      return '{}';
    });
    const { data } = await runSynthesisPhases({ topic: 'Q?', transcript: 't', transcriptEntries: transcript, ...(agreementSupport !== undefined ? { agreementSupport } : {}) }, generate, undefined, warn, undefined, 1);
    return { data, prompts, warn };
  }
  const supportOf = (d: Record<string, unknown>) => (d.areas_of_agreement as { support?: unknown[] }[])[0].support;

  it('on: the prompt carries the paragraph and the schema field, a valid item is kept with the real id', async () => {
    const r = await go(true, [item('accelerationist', 'S3', QUOTE)]);
    expect(r.prompts[0]).toContain(AGREEMENT_SUPPORT_PARAGRAPH);
    expect(r.prompts[0]).toContain('"support": [{"pover"');
    expect(supportOf(r.data)).toEqual([{ pover: 'accelerationist', entry_id: 'e3', quote: QUOTE }]);
  });
  it('off (the default): the prompt is unchanged and a support the model sent anyway is removed', async () => {
    const off = await go(undefined, [item('accelerationist', 'S3', QUOTE)]);
    expect(off.prompts[0]).not.toContain('AGREEMENT SUPPORT');
    expect(off.prompts[0]).not.toContain('"support"');
    expect(supportOf(off.data)).toBeUndefined();
    expect((await go(false, [])).prompts[0]).toBe(off.prompts[0]);
  });
  it('unlabelled transcript: the option has no effect on the prompt', () => {
    expect(synthExtractPrompt('Q?', 't', undefined, undefined, false, '', false, true)).toBe(synthExtractPrompt('Q?', 't'));
    expect(synthExtractPrompt('Q?', 't', undefined, undefined, true, '', false, true)).toContain(AGREEMENT_SUPPORT_PARAGRAPH);
  });
  it('the paragraph is CL\'s text: one item per named debater, copy exactly or leave out, the id of the statement copied from', () => {
    expect(AGREEMENT_SUPPORT_PARAGRAPH).toContain('If you cannot copy a debater\'s words exactly, leave that debater out of "support" (do not paraphrase)');
    expect(AGREEMENT_SUPPORT_PARAGRAPH).toContain('Write the id of the statement the quote is copied from, not of a nearby one.');
    expect(AGREEMENT_SUPPORT_PARAGRAPH).toContain('Never use a statement by another debater.');
  });
});
