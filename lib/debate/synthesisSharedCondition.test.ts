// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2430 (CL spec analyses/t2314/spec-synthesis-double-crux.md, option b): the shared-condition field of a synthesis crux.
// The prompt gains one paragraph and one schema field only when the option is on and statements are labelled; the check after the call keeps
// only camps that really said it, and downgrades a crux that fails anything to `none` with a WARN.
import { describe, it, expect, vi } from 'vitest';
import { validateSharedConditions, type SharedConditionEntry } from './synthesisSharedCondition.js';
import { synthExtractPrompt, SHARED_CONDITION_PARAGRAPH } from './prompts/synthesis.js';
import { runSynthesisPhases } from './synthesisPhases.js';
import type { TranscriptEntry } from './types.js';

const entries: SharedConditionEntry[] = [
  { id: 'e-a', speaker: 'accelerationist', content: 'I would change my view if audits   showed\nthat licensing slows safety research.' },
  { id: 'e-b', speaker: 'safetyist', content: 'What would change my mind: evidence that licensing does not slow safety research.' },
  { id: 'e-c', speaker: 'skeptic', content: 'Licensing is a distraction from enforcement.' },
];
const camp = (pov: string, needs: 'true' | 'false', quote: string, entry_id: string) => ({ pov, needs, quote, entry_id });
const goodA = camp('accelerationist', 'true', 'audits showed that licensing slows safety research', 'S1');
const goodB = camp('safetyist', 'false', 'evidence that licensing does not slow safety research', 'S2');
const crux = (shared_condition: unknown) => ({ question: 'Does licensing slow safety research?', shared_condition });
const run = (c: unknown, enabled = true) => {
  const warn = vi.fn();
  const cruxes = [c];
  const counts = validateSharedConditions(cruxes, entries, enabled, warn);
  return { out: cruxes[0] as { shared_condition?: unknown }, counts, warn };
};

describe('validateSharedConditions keeps what the camps said', () => {
  it('keeps a shared entry of two camps, with whitespace normalised and the real entry ids', () => {
    const { out, counts, warn } = run(crux({ status: 'shared', camps: [goodA, goodB] }));
    expect(out.shared_condition).toEqual({
      status: 'shared',
      camps: [
        { pov: 'accelerationist', needs: 'true', quote: 'audits showed that licensing slows safety research', entry_id: 'e-a' },
        { pov: 'safetyist', needs: 'false', quote: 'evidence that licensing does not slow safety research', entry_id: 'e-b' },
      ],
    });
    expect(counts).toMatchObject({ total: 1, shared: 1, downgraded: 0 });
    expect(warn).not.toHaveBeenCalled();
  });

  it('a quote that spans a line break in the entry still matches', () => {
    const { out } = run(crux({ status: 'one_sided', camps: [camp('accelerationist', 'true', 'audits showed that licensing slows', 'S1')] }));
    expect((out.shared_condition as { status: string }).status).toBe('one_sided');
  });

  it('a curly quote or apostrophe in the entry matches a straight one in the quote, and the reverse (CL p/183#309)', () => {
    const curly: SharedConditionEntry[] = [{ id: 'e-q', speaker: 'safetyist', content: 'I won’t change my view unless “audits show real harm” appears in the data.' }];
    const mk = (quote: string) => [crux({ status: 'one_sided', camps: [camp('safetyist', 'true', quote, 'S1')] })];
    const a = mk('I won\'t change my view unless "audits show real harm" appears');
    expect(validateSharedConditions(a, curly, true)).toMatchObject({ oneSided: 1, downgraded: 0 });
    const b = mk('I won’t change my view unless “audits show real harm” appears');
    expect(validateSharedConditions(b, [{ ...curly[0], content: 'I won\'t change my view unless "audits show real harm" appears in the data.' }], true)).toMatchObject({ oneSided: 1, downgraded: 0 });
    expect((a[0].shared_condition as { camps: { quote: string }[] }).camps[0].quote).toBe('I won\'t change my view unless "audits show real harm" appears');
  });

  it('counts a crux that came back without the field as absent, apart from none and from a downgrade (CL p/183#309)', () => {
    const cruxes: Record<string, unknown>[] = [{ question: 'omitted' }, crux({ status: 'none', camps: [] }), crux({ status: 'shared', camps: [goodA] })];
    expect(validateSharedConditions(cruxes, entries, true)).toMatchObject({ total: 2, absent: 1, none: 2, downgraded: 1 });
    expect(validateSharedConditions([{ question: 'omitted' }], entries, false)).toMatchObject({ absent: 0 });
  });

  it('keeps none (and empties its camps) and counts it', () => {
    const { out, counts } = run(crux({ status: 'none', camps: [goodA] }));
    expect(out.shared_condition).toEqual({ status: 'none', camps: [] });
    expect(counts).toMatchObject({ none: 1, downgraded: 0 });
  });

  it('a crux without the field is left alone', () => {
    const cruxes = [{ question: 'q' }];
    expect(validateSharedConditions(cruxes, entries, true)).toMatchObject({ total: 0 });
    expect('shared_condition' in cruxes[0]).toBe(false);
  });
});

describe('validateSharedConditions downgrades anything that fails, with one WARN naming why', () => {
  it.each([
    ['a quote that is not in the statement', { status: 'shared', camps: [goodA, { ...goodB, quote: 'we should ban all licensing' }] }, 'the quote is not in the statement it names'],
    // a quote that is in no statement by the camp (here: invented, or only another camp's words) still fails; one that IS the camp's own words under a wrong label is relocated (below)
    ['a statement by another camp', { status: 'shared', camps: [goodA, { ...goodB, quote: 'Licensing is a distraction from enforcement', entry_id: 'S3' }] }, 'is a statement by skeptic'],
    ['a label that names no statement', { status: 'shared', camps: [goodA, { ...goodB, quote: 'words that appear nowhere in this debate at all', entry_id: 'S9' }] }, 'names no statement in this debate'],
    ['an entry_id that is not a label', { status: 'shared', camps: [goodA, { ...goodB, entry_id: 'e-b' }] }, 'is not a statement id'],
    ['the same camp twice', { status: 'shared', camps: [goodA, goodA] }, 'the camps are not distinct'],
    ['shared with one camp', { status: 'shared', camps: [goodA] }, 'shared needs at least two camps'],
    ['one_sided with two camps', { status: 'one_sided', camps: [goodA, goodB] }, 'one_sided needs exactly one camp'],
    ['a needs that is not true or false', { status: 'shared', camps: [goodA, { ...goodB, needs: 'maybe' }] }, 'needs is not "true" or "false"'],
    ['a quote of fewer than 5 words', { status: 'shared', camps: [goodA, { ...goodB, quote: 'evidence that licensing' }] }, 'the quote is shorter than 5 words'],
    ['no quote', { status: 'shared', camps: [goodA, { ...goodB, quote: '  ' }] }, 'no quote'],
    ['an unknown status', { status: 'both', camps: [goodA, goodB] }, 'status is not shared, one_sided or none'],
    ['camps that is not a list', { status: 'shared', camps: 'x' }, 'camps is not a list'],
    ['a field that is not an object', 'shared', 'shared_condition is not an object'],
  ])('%s', (_name, sc, reason) => {
    const { out, counts, warn } = run(crux(sc));
    expect(out.shared_condition).toEqual({ status: 'none', camps: [] });
    expect(counts).toMatchObject({ total: 1, downgraded: 1, shared: 0 });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toBe('Synthesis shared condition');
    expect(warn.mock.calls[0][1]).toContain(reason);
    expect(warn.mock.calls[0][1]).toContain('Does licensing slow safety research?');
  });

  it('one bad camp downgrades the whole crux, the next crux is checked on its own', () => {
    const warn = vi.fn();
    const cruxes = [crux({ status: 'shared', camps: [goodA, { ...goodB, quote: 'invented' }] }), crux({ status: 'shared', camps: [goodA, goodB] })];
    const counts = validateSharedConditions(cruxes, entries, true, warn);
    expect((cruxes[0].shared_condition as { status: string }).status).toBe('none');
    expect((cruxes[1].shared_condition as { status: string }).status).toBe('shared');
    expect(counts).toMatchObject({ total: 2, shared: 1, downgraded: 1 });
  });

  it('with the option off a field the model sent anyway is removed, with no WARN', () => {
    const { out, counts, warn } = run(crux({ status: 'shared', camps: [goodA, goodB] }), false);
    expect('shared_condition' in (out as object)).toBe(false);
    expect(counts.total).toBe(0);
    expect(warn).not.toHaveBeenCalled();
  });

  it('a cruxes value that is not a list is ignored', () => {
    expect(validateSharedConditions(undefined, entries, true)).toMatchObject({ total: 0 });
    expect(validateSharedConditions('x', entries, true)).toMatchObject({ total: 0 });
  });
});

describe('the Phase 1 prompt', () => {
  const base = synthExtractPrompt('Topic?', 'T', undefined, undefined, true);
  it('is byte for byte unchanged with the option off, undefined or unlabelled', () => {
    expect(synthExtractPrompt('Topic?', 'T', undefined, undefined, true, undefined, false)).toBe(base);
    expect(synthExtractPrompt('Topic?', 'T', undefined, undefined, true, undefined, undefined)).toBe(base);
    expect(synthExtractPrompt('Topic?', 'T', undefined, undefined, false, undefined, true)).toBe(synthExtractPrompt('Topic?', 'T', undefined, undefined, false));
    expect(base).not.toContain('shared_condition');
  });
  it('with the option on and labelled gains the one paragraph and the schema field, nothing else', () => {
    const on = synthExtractPrompt('Topic?', 'T', undefined, undefined, true, undefined, true);
    expect(on).toContain(SHARED_CONDITION_PARAGRAPH);
    expect(on).toContain('"shared_condition": {"status": "shared or one_sided or none"');
    expect(on.replace(SHARED_CONDITION_PARAGRAPH, '').replace(/, "shared_condition": \{.*?\}\]\}/, '')).toBe(base);
  });
  it('the paragraph names no camp', () => {
    expect(SHARED_CONDITION_PARAGRAPH).not.toMatch(/accelerationist|safetyist|skeptic/i);
  });
});

describe('runSynthesisPhases with the option', () => {
  const transcript = entries.map((e, i) => ({ id: e.id, speaker: e.speaker, type: 'statement', content: e.content, timestamp: `t${i}`, taxonomy_refs: [] }) as unknown as TranscriptEntry);
  const phase1 = (sc: unknown) => JSON.stringify({ areas_of_agreement: [], areas_of_disagreement: [], cruxes: [{ question: 'Does licensing slow safety research?', shared_condition: sc }], unresolved_questions: [] });
  async function go(sharedCondition: boolean | undefined, sc: unknown) {
    const prompts: string[] = [];
    const warn = vi.fn();
    const generate = vi.fn(async (prompt: string, label: string) => {
      if (/Extract/.test(label)) { prompts.push(prompt); return phase1(sc); }
      return '{}';
    });
    const { data } = await runSynthesisPhases({ topic: 'Q?', transcript: 't', transcriptEntries: transcript, ...(sharedCondition !== undefined ? { sharedCondition } : {}) }, generate, undefined, warn, undefined, 1);
    return { data, prompts, warn };
  }
  it('on: the prompt asks for it, a valid entry is kept with the real ids, an invalid one is downgraded with a WARN', async () => {
    const kept = await go(true, { status: 'shared', camps: [goodA, goodB] });
    expect(kept.prompts[0]).toContain(SHARED_CONDITION_PARAGRAPH);
    expect((kept.data.cruxes as { shared_condition: { status: string; camps: { entry_id: string }[] } }[])[0].shared_condition.camps.map(c => c.entry_id)).toEqual(['e-a', 'e-b']);
    const bad = await go(true, { status: 'shared', camps: [goodA, { ...goodB, quote: 'invented words' }] });
    expect((bad.data.cruxes as { shared_condition: unknown }[])[0].shared_condition).toEqual({ status: 'none', camps: [] });
    expect(bad.warn.mock.calls.some(c => c[0] === 'Synthesis shared condition')).toBe(true);
  });
  it('off (the default): the prompt is unchanged and a field the model sent anyway is removed', async () => {
    const off = await go(undefined, { status: 'shared', camps: [goodA, goodB] });
    expect(off.prompts[0]).not.toContain('shared_condition');
    expect('shared_condition' in (off.data.cruxes as object[])[0]).toBe(false);
    const explicitOff = await go(false, { status: 'shared', camps: [goodA, goodB] });
    expect(explicitOff.prompts[0]).toBe(off.prompts[0]);
  });
});

describe('a quote the camp really said under the wrong statement id is relocated (t/2430 final pass, CL p/183#315)', () => {
  const ents: SharedConditionEntry[] = [
    { id: 'e1', speaker: 'accelerationist', content: 'Opening words with nothing to quote here.' },
    { id: 'e2', speaker: 'safetyist', content: 'What would change my mind: evidence that licensing does not slow safety research.' },
    { id: 'e3', speaker: 'skeptic', content: 'Licensing is a distraction from enforcement, in my view always.' },
    { id: 'e4', speaker: 'safetyist', content: 'Again: evidence that licensing does not slow safety research would change my mind.' },
    { id: 'e5', speaker: 'system', content: 'The moderator asks: evidence that licensing does not slow safety research?' },
  ];
  const own = camp('safetyist', 'false', 'evidence that licensing does not slow safety research', 'S1');
  const one = (c: unknown) => [crux({ status: 'one_sided', camps: [c] })];
  const kept = (cruxes: Record<string, unknown>[]) => (cruxes[0].shared_condition as { status: string; camps: { entry_id: string }[] });

  it('relocates to the statement it is in: the id changes, the camp is kept, one WARN and the counter say so', () => {
    const warn = vi.fn();
    const cruxes = one({ ...own, quote: 'What would change my mind: evidence that licensing', entry_id: 'S1' }); // S1 is the accelerationist's; the quote is only in S2 (safetyist)
    const counts = validateSharedConditions(cruxes, ents, true, warn);
    expect(kept(cruxes)).toMatchObject({ status: 'one_sided', camps: [{ entry_id: 'e2' }] });
    expect(counts).toMatchObject({ relocated: 1, downgraded: 0, oneSided: 1 });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][1])).toContain('safetyist: quote relocated from S1 to S2');
    expect(String(warn.mock.calls[0][1])).not.toContain('first in transcript order');
  });

  it('a quote in two of the camp\'s statements goes to the first, and the WARN says so', () => {
    const warn = vi.fn();
    const cruxes = one({ ...own, quote: 'evidence that licensing does not slow safety research', entry_id: 'S3' });
    validateSharedConditions(cruxes, ents, true, warn);
    expect(kept(cruxes).camps[0].entry_id).toBe('e2');
    expect(String(warn.mock.calls[0][1])).toContain('quote relocated from S3 to S2');
    expect(String(warn.mock.calls[0][1])).toContain('in 2 statements by safetyist, the first in transcript order was taken');
  });

  it('a quote found only in ANOTHER camp\'s statement still fails the crux', () => {
    const warn = vi.fn();
    const cruxes = one(camp('safetyist', 'false', 'Licensing is a distraction from enforcement', 'S2'));
    const counts = validateSharedConditions(cruxes, ents, true, warn);
    expect(kept(cruxes)).toEqual({ status: 'none', camps: [] });
    expect(counts).toMatchObject({ downgraded: 1, relocated: 0 });
  });

  it('a quote that is only in a system or moderator entry still fails', () => {
    const cruxes = one(camp('skeptic', 'true', 'The moderator asks: evidence that licensing does not slow', 'S3'));
    expect(validateSharedConditions(cruxes, ents, true, vi.fn())).toMatchObject({ downgraded: 1, relocated: 0 });
  });

  it('a quote found nowhere still fails the whole crux', () => {
    const cruxes = one({ ...own, quote: 'words nobody in this debate ever wrote down', entry_id: 'S2' });
    expect(validateSharedConditions(cruxes, ents, true, vi.fn())).toMatchObject({ downgraded: 1, relocated: 0 });
  });

  it('a named statement that is already right is not relocated (no WARN, no count), even when the quote is also in a later statement', () => {
    const warn = vi.fn();
    const cruxes = one({ ...own, entry_id: 'S4' }); // in S4 AND in S2: S4 is right, so it stays
    const counts = validateSharedConditions(cruxes, ents, true, warn);
    expect(kept(cruxes).camps[0].entry_id).toBe('e4');
    expect(counts).toMatchObject({ relocated: 0, downgraded: 0 });
    expect(warn).not.toHaveBeenCalled();
  });

  it('a label that is not a statement id at all still fails (the model named no statement)', () => {
    expect(validateSharedConditions(one({ ...own, entry_id: 'e2' }), ents, true, vi.fn())).toMatchObject({ downgraded: 1, relocated: 0 });
  });

  it('the other checks are unchanged: a relocated camp still needs a second distinct camp for shared, and a short quote still fails', () => {
    const cruxes = [crux({ status: 'shared', camps: [{ ...own, entry_id: 'S1' }] })];
    expect(validateSharedConditions(cruxes, ents, true, vi.fn())).toMatchObject({ downgraded: 1, relocated: 0 });
    expect(validateSharedConditions(one({ ...own, quote: 'evidence that licensing', entry_id: 'S1' }), ents, true, vi.fn())).toMatchObject({ downgraded: 1 });
  });
});
