// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import { splitDraft, joinDraft, mergeWithNext, splitPartAt, partTitle, problemTitle, withSectionHeading } from './parts.js';
import { initialAgenda } from './agenda.js';
import { withoutAuthorWords } from './authorWords.js';
import type { DraftPart, DraftSortAnswer, DraftTest } from './types.js';

const DRAFT = `Appeals rule

Which systems the rule covers
This rule covers automated systems that refuse a claim.

1. A caseworker reviews every refusal before it is sent.
2. The person is told AI was used.
3) A person has 30 days to appeal.

## Records
The vendor keeps records for audit.
`;

describe('splitDraft', () => {
  it('cuts at paragraphs and numbered items, keeps a heading with what follows, and rejoins exactly', () => {
    const parts = splitDraft(DRAFT);
    expect(parts.map(p => p.id)).toEqual(['P1', 'P2', 'P3', 'P4', 'P5']);
    expect(parts[0].text).toBe('Appeals rule\n\nWhich systems the rule covers\nThis rule covers automated systems that refuse a claim.');
    expect(parts[1].text).toBe('1. A caseworker reviews every refusal before it is sent.');
    expect(parts[4].text).toBe('## Records\nThe vendor keeps records for audit.');
    expect(parts[1].title).toBe('A caseworker reviews every refusal before it is…');
    expect(parts[4].title).toBe('Records');
    expect(parts.every(p => p.state === 'not_started' && p.entry_ids.length === 0 && p.sort === undefined)).toBe(true);
    expect(joinDraft(parts)).toBe(DRAFT);
  });

  it('keeps leading space and Windows line ends', () => {
    const crlf = '\r\n\r\nFirst rule applies.\r\n\r\nSecond rule applies.\r\n';
    const parts = splitDraft(crlf);
    expect(parts).toHaveLength(2);
    expect(joinDraft(parts)).toBe(crlf);
  });

  it('never groups parts, short clauses included', () => {
    const items = Array.from({ length: 12 }, (_, i) => `${i + 1}. Rule number ${i + 1} applies to everyone.`).join('\n');
    const draft = `${items}\n\n## Penalties\nA fine applies.`;
    const parts = splitDraft(draft);
    expect(parts).toHaveLength(13);
    expect(parts.at(-1)!.text).toBe('## Penalties\nA fine applies.');
    expect(joinDraft(parts)).toBe(draft);
  });

  it('keeps each item of a list without closing punctuation as its own part', () => {
    const items = ['Require human review of refusals', 'Tell the person AI was used', 'Allow an appeal within 30 days'];
    const marked = (...marks: string[]): string => items.map((t, i) => `${marks[i]} ${t}`).join('\n');
    const drafts = [
      marked('1.', '2.', '3.'), marked('(a)', '(b)', '(c)'), marked('a)', 'b)', 'c)'), marked('A.', 'B.', 'C.'), marked('(i)', '(ii)', '(iii)'),
      items.join('\n\n'), items.map(t => `- ${t}`).join('\n\n'),
    ];
    for (const draft of drafts) {
      const parts = splitDraft(draft);
      expect(parts.map(p => p.title)).toEqual(items);
      expect(joinDraft(parts)).toBe(draft);
    }
  });

  it('keeps a numbered heading with its paragraph, and a sub-numbered section under its heading', () => {
    const sections = '1. Scope\n\nThis covers claims.\n\n2. Review\n\nA person reads each one.\n\n3. Appeals\n\nAppeals are allowed.';
    const parts = splitDraft(sections);
    expect(parts.map(p => p.title)).toEqual(['Scope', 'Review', 'Appeals']);
    expect(joinDraft(parts)).toBe(sections);
    expect(splitDraft('3. Appeals\n\n3.1 Time limits\n\nA person has 30 days.')).toHaveLength(1);
  });

  it('keeps a numbered heading with its lettered items', () => {
    const draft = '1. Duties\n(a) Keep records\n(b) Tell the person\n2. Rights\n(a) Appeal the decision';
    const parts = splitDraft(draft);
    expect(parts.map(p => p.text)).toEqual(['1. Duties\n(a) Keep records', '(b) Tell the person', '2. Rights\n(a) Appeal the decision']);
    expect(joinDraft(parts)).toBe(draft);
  });

  it('does not read the last item of a list as a heading for the paragraph after it', () => {
    const parts = splitDraft('1. Require review\n2. Tell the person\n3. Allow an appeal\n\nThis rule starts in May.');
    expect(parts.map(p => p.title)).toEqual(['Require review', 'Tell the person', 'Allow an appeal', 'This rule starts in May.']);
  });

  it('keeps the line before the text as its heading after a title block', () => {
    const parts = splitDraft('AI in benefits\n\nDraft for comment\n\nScope\n\nThis covers claims.');
    expect(parts.at(-1)!.text).toBe('Scope\n\nThis covers claims.');
  });

  it('splits a two-item list without closing punctuation', () => {
    expect(splitDraft('1. Require human review\n2. Allow an appeal').map(p => p.title)).toEqual(['Require human review', 'Allow an appeal']);
  });

  it('takes a bare section line as a heading, but not a section named in a wrapped sentence', () => {
    const parts = splitDraft('Section 4 Appeals\nA person may appeal.\nSection 5 Records\nRecords are kept, as described in\nSection 4 of the Act.');
    expect(parts.map(p => p.title)).toEqual(['Section 4 Appeals', 'Section 5 Records']);
  });

  it('has no parts for an empty draft', () => {
    expect(splitDraft('')).toEqual([]);
    expect(splitDraft(' \n\n ')).toEqual([]);
  });

  it('titles a problem by the whole first sentence of its description, however long (t/3971)', () => {
    const first = 'Nobody is required to examine records across cases, e.g. by office or month, so a repeated fault in the U.S. system can run unseen';
    expect(problemTitle(`${first}. A second sentence says why.`)).toBe(first);
    expect(problemTitle(first)).toBe(first);
    expect(problemTitle('Who acts on a missed deadline? Nothing says.')).toBe('Who acts on a missed deadline?');
  });

  it('titles a long line by its first words', () => {
    expect(partTitle('- The agency publishes error rates yearly')).toBe('The agency publishes error rates yearly');
  });
});

describe('the author adjusts the parts', () => {
  const whole = (parts: DraftPart[]): DraftTest => ({ parts, agenda: [...parts].reverse().map(p => p.id) });

  it('groups and splits without losing text, keeping ids stable and the agenda in step', () => {
    const merged = mergeWithNext(whole(splitDraft(DRAFT)), 'P2');
    expect(merged.parts.map(p => p.id)).toEqual(['P1', 'P2', 'P4', 'P5']);
    expect(merged.agenda).toEqual(['P5', 'P4', 'P2', 'P1']);
    expect(joinDraft(merged.parts)).toBe(DRAFT);
    const split = splitPartAt(merged, 'P2', merged.parts[1].text.indexOf('2.'));
    expect(split.parts.map(p => p.id)).toEqual(['P1', 'P2', 'P6', 'P4', 'P5']);
    expect(split.agenda).toEqual(['P5', 'P4', 'P2', 'P6', 'P1']);
    expect(joinDraft(split.parts)).toBe(DRAFT);
  });

  it('does not give out an id that grouping removed', () => {
    const merged = mergeWithNext(whole(splitDraft(DRAFT)), 'P4');   // removes P5
    const split = splitPartAt(merged, 'P4', 10);
    expect(split.parts.map(p => p.id)).toEqual(['P1', 'P2', 'P3', 'P4', 'P6']);
    expect(split.highest_part).toBe(6);
  });

  it('keeps a part marked fixed through grouping and splitting', () => {
    const fixedAt = (id: string): DraftPart[] => splitDraft(DRAFT).map((p): DraftPart => p.id === id ? { ...p, fixed: true } : p);
    for (const id of ['P2', 'P3']) expect(mergeWithNext(whole(fixedAt(id)), 'P2').parts[1].fixed).toBe(true);   // either half of the pair
    const split = splitPartAt(whole(fixedAt('P2')), 'P2', 10).parts;
    expect(split.map(p => p.fixed)).toEqual([undefined, true, true, undefined, undefined, undefined]);
  });

  it('refuses to change a debated part, to make an empty one, or to use an unknown id', () => {
    const parts = splitDraft(DRAFT);
    const debated = whole(parts.map((p, i): DraftPart => i === 1 ? { ...p, state: 'done' } : p));
    expect(() => mergeWithNext(debated, 'P1')).toThrow(/debated/);
    expect(() => splitPartAt(debated, 'P2', 3)).toThrow(/debated/);
    expect(() => mergeWithNext(whole(parts), 'P5')).toThrow(/no next part/);
    expect(() => splitPartAt(whole(parts), 'P1', 0)).toThrow(/empty part/);
    expect(() => splitPartAt(whole(parts), 'P9', 1)).toThrow(/no part P9/);
  });
});

describe('initialAgenda', () => {
  const part = (id: string, ...answers: DraftSortAnswer[]): DraftPart => ({
    id, title: id, text: id, after: '', state: 'not_started', entry_ids: [],
    ...(answers.length ? { sort: Object.fromEntries(answers.map((a, i) => [`camp${i}`, a])) } : {}),
  });

  it('orders by viewpoints objecting, then objections, then the draft, and leaves no part out', () => {
    const parts = [part('P1', 'none', 'none', 'none'), part('P2', 'condition', 'condition', 'none'), part('P3', 'objection', 'condition', 'none'), part('P4', 'condition', 'condition', 'condition'), part('P5')];
    expect(initialAgenda(parts)).toEqual(['P4', 'P3', 'P2', 'P1', 'P5']);
  });
});

describe('withoutAuthorWords', () => {
  it('drops the saved calls, whose prompts hold the draft and what the author changed in it (t/3990)', () => {
    const diagnostics = { enabled: false, entries: {}, overview: {} as never, draft_calls: [{ step: 'turn' as const, try: 1, model: 'm', started_at: 't', ms: 1, prompt: [0] }], draft_prompt_blocks: ['ZZ-DRAFT'] };
    const out = withoutAuthorWords({ draft_test: { agenda: [], parts: [] }, diagnostics });
    expect(JSON.stringify(out)).not.toContain('ZZ-');
    expect(out.diagnostics).toEqual({ enabled: false, entries: {}, overview: {} });
    expect(diagnostics.draft_calls).toHaveLength(1);
  });

  it('drops what the author typed and keeps the rest, without changing the saved debate', () => {
    const problem = {
      id: 'X1', title: 't', quote: 'q', what: 'w', raised_by: ['safetyist'], entry_ids: ['e1'], fixes: [],
      who: { text: 'ZZ-WHO', edited: true as const }, kind: { text: 'Legal' },
      answer: { kind: 'kept' as const, text: 'ZZ-TEXT', reply: 'ZZ-REPLY' }, priority: 'ZZ-PRIORITY', owner: 'ZZ-OWNER',
    };
    const session = { draft_test: { agenda: ['P1'], parts: [{ id: 'P1', title: 't', text: 'q', after: '', state: 'done' as const, entry_ids: ['e1'], problems: [problem] }] } };
    const out = JSON.stringify(withoutAuthorWords(session));
    expect(out).not.toContain('ZZ-');
    expect(out).toContain('"kind":{"text":"Legal"}');
    expect(out).toContain('"answer":{"kind":"kept"}');
    expect(problem.answer.reply).toBe('ZZ-REPLY');
    const plain: { draft_test?: undefined } = {};
    expect(withoutAuthorWords(plain)).toBe(plain);
  });
});

// t/3980: a made-up bill in the layout a pasted bill text has.
describe('a pasted bill (t/3980)', () => {
  const FRONT = ['120th CONGRESS', '  1st Session', 'S. 0000', 'A BILL', '    To require the testing of lamps, and for other purposes.',
    '    Be it enacted by the Senate and House of Representatives,'].join('\n\n');
  const SEC1 = 'SECTION 1. SHORT TITLE.\n\n    This Act may be cited as the ``Lamp Act\'\'.';
  const SEC2A = 'SEC. 2. TESTING OF LAMPS USED BY THE SERVICE AND BY ITS\n              CONTRACTORS.\n\n    (a) In General.--The Service shall--\n            (1) test each lamp, including--\n                    (A) its glass; and\n                            (i) the pane; and\n                            (ii) the seal; and\n            (2) keep a record.';
  const SEC2B = '    (b) Insertion.--The Act is amended by adding at the end the following:\n``SEC. 9. LAMPS.\n``(a) In General.--Lamps stay lit.\n``(b) Reports.--Each year.\'\'.\n    The amendment takes effect at once.';
  const SEC3 = 'TITLE II--GENERAL PROVISIONS\n\nSubtitle A--Dates\n\nSEC. 3. EFFECTIVE DATE.\n\n    This Act takes effect in one year.';
  const BILL = `${[FRONT, SEC1, `${SEC2A}\n${SEC2B}`, SEC3].join('\n\n')}\n`;

  it('is cut at its sections and their (a) subsections, and nowhere else', () => {
    const parts = splitDraft(BILL);
    expect(joinDraft(parts)).toBe(BILL);
    expect(parts.map(p => p.text)).toEqual([`${FRONT}\n\n${SEC1}`, SEC2A, SEC2B, SEC3]);
  });

  it('takes the "(i)" of a list for what it is after subsection (h)', () => {
    const lettered = (letters: string) => [...letters].map(l => `    (${l}) Duty.--Do ${l}.`).join('\n');
    const head = 'SEC. 2. DUTIES.\n\n';
    expect(splitDraft(`${head}${lettered('abcdefgh')}\n                            (i) first;\n                            (ii) second.\n`)).toHaveLength(8);
    expect(splitDraft(`${head}${lettered('abcdefghij')}\n`)).toHaveLength(10);
  });

  it('cuts a long preamble above the first section as any other text', () => {
    const preamble = `Whereas ${'the lamps must stay lit '.repeat(70)}today.`;
    const parts = splitDraft(`${preamble}\n\n${preamble}\n\nSECTION 1. DUTY.\n\n    Each lamp is tested.\n`);
    expect(parts).toHaveLength(3);
    expect(parts[2].text.startsWith('SECTION 1.')).toBe(true);
  });

  it('keeps a capital heading with its text in a draft with no numbered sections', () => {
    const draft = 'TITLE I--LAMPS\n\nThe Service shall test each lamp before it is used.\n';
    expect(splitDraft(draft)).toHaveLength(1);
  });

  it('keeps the title block and enacting line of an ordinance with no numbered sections with its text', () => {
    const draft = ['CITY OF EXAMPLE', 'Ordinance 0', 'Mr. Example introduced this ordinance.', 'Be it enacted by the Council of the City of Example, in regular meeting assembled and by a majority of its members,', 'Each lamp is tested before use.'].join('\n\n');
    expect(splitDraft(draft)).toHaveLength(1);
  });

  it('cuts a long preamble above an enacting line as any other text, with no numbered sections', () => {
    const preamble = `Whereas ${'the lamps must stay lit '.repeat(70)}today.`;
    expect(splitDraft(`${preamble}\n\n${preamble}\n\nBe it enacted by the council,\n\nEach lamp is tested.`)).toHaveLength(3);
  });

  it('matches a subsection under its whole capital heading', () => {
    const parts = splitDraft(BILL);
    expect(withSectionHeading(parts, 'P3')).toBe(`SEC. 2. TESTING OF LAMPS USED BY THE SERVICE AND BY ITS CONTRACTORS.\n${parts[2].text}`);
    expect(withSectionHeading(parts, 'P2')).toBe(parts[1].text);
  });

  it('leaves a "To …" paragraph alone in a draft with no enacting line', () => {
    expect(splitDraft('To begin with, the plan is simple.\n\nIt has two steps.\n')).toHaveLength(2);
  });
});
