// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import { splitDraft, joinDraft, mergeWithNext, splitPartAt, partTitle, MAX_PARTS } from './parts.js';
import { initialAgenda } from './agenda.js';
import { withoutAuthorWords } from './authorWords.js';
import type { DraftPart, DraftSortAnswer } from './types.js';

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

  it('groups neighbours down to the limit and does not merge across a heading while it can avoid it', () => {
    const items = Array.from({ length: 12 }, (_, i) => `${i + 1}. Rule number ${i + 1} applies to everyone.`).join('\n');
    const draft = `${items}\n\n## Penalties\nA fine applies.`;
    const parts = splitDraft(draft);
    expect(parts).toHaveLength(MAX_PARTS);
    expect(parts.at(-1)!.text).toBe('## Penalties\nA fine applies.');
    expect(joinDraft(parts)).toBe(draft);
  });

  it('has no parts for an empty draft', () => {
    expect(splitDraft('')).toEqual([]);
    expect(splitDraft(' \n\n ')).toEqual([]);
  });

  it('titles a long line by its first words', () => {
    expect(partTitle('- The agency publishes error rates yearly')).toBe('The agency publishes error rates yearly');
  });
});

describe('the author adjusts the parts', () => {
  it('groups and splits without losing text, keeping ids stable', () => {
    const parts = splitDraft(DRAFT);
    const merged = mergeWithNext(parts, 'P2');
    expect(merged.map(p => p.id)).toEqual(['P1', 'P2', 'P4', 'P5']);
    expect(joinDraft(merged)).toBe(DRAFT);
    const split = splitPartAt(merged, 'P2', merged[1].text.indexOf('2.'));
    expect(split.map(p => p.id)).toEqual(['P1', 'P2', 'P6', 'P4', 'P5']);
    expect(joinDraft(split)).toBe(DRAFT);
  });

  it('refuses to change a debated part, to make an empty one, or to use an unknown id', () => {
    const parts = splitDraft(DRAFT);
    const debated = parts.map((p, i): DraftPart => i === 1 ? { ...p, state: 'done' } : p);
    expect(() => mergeWithNext(debated, 'P1')).toThrow(/debated/);
    expect(() => splitPartAt(debated, 'P2', 3)).toThrow(/debated/);
    expect(() => mergeWithNext(parts, 'P5')).toThrow(/no next part/);
    expect(() => splitPartAt(parts, 'P1', 0)).toThrow(/empty part/);
    expect(() => splitPartAt(parts, 'P9', 1)).toThrow(/no part P9/);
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
