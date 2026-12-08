// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi } from 'vitest';
import {
  validateDebateGlossary, normalizeGlossaryTerm, glossaryEntryId, uniqueGlossaryId, GLOSSARY_PUBLIC_ENTRY_FIELDS,
  GLOSSARY_MAX_ENTRIES, GLOSSARY_MAX_BYTES, type DebateGlossary, type DebateGlossaryEntry,
} from './debateGlossary.js';

const entry = (over: Partial<DebateGlossaryEntry> = {}): DebateGlossaryEntry => ({
  id: 'g-merged-design', term: 'the merged design', aliases: ['merged design'], kind: 'text',
  definition: 'The shared proposal the three debaters built over turns 22 to 30.',
  origin: 'ai', source_turns: [22, 30], first_turn: 30, updated_at: '2026-12-07T19:00:00.000Z', ...over,
});
const glossary = (entries: DebateGlossaryEntry[]): DebateGlossary => ({ schema_version: 1, debate_id: 'debate-x', entries });
const fields = (r: ReturnType<typeof validateDebateGlossary>) => (r.ok ? [] : r.issues.map(i => i.field));

describe('validateDebateGlossary', () => {
  it('accepts a valid text entry and an entity entry', () => {
    const r = validateDebateGlossary(glossary([
      entry(),
      entry({ id: 'g-cppa', term: 'California Privacy Protection Agency', aliases: [], kind: 'entity', definition: undefined, entity_ref: 'ent-467', origin: 'admin', source_turns: [] }),
    ]), { transcriptLength: 40 });
    expect(r.ok).toBe(true);
  });

  it('refuses non-objects and a wrong schema_version, naming the field', () => {
    expect(validateDebateGlossary(null).ok).toBe(false);
    expect(validateDebateGlossary([]).ok).toBe(false);
    expect(fields(validateDebateGlossary({ ...glossary([]), schema_version: 2 }))).toContain('schema_version');
    expect(fields(validateDebateGlossary({ schema_version: 1, debate_id: 'x', entries: 'no' }))).toContain('entries');
  });

  it('term must be 1-80 characters; aliases at most 10', () => {
    expect(fields(validateDebateGlossary(glossary([entry({ term: '' })])))).toContain('entries[0].term');
    expect(fields(validateDebateGlossary(glossary([entry({ term: 'x'.repeat(81) })])))).toContain('entries[0].term');
    expect(validateDebateGlossary(glossary([entry({ term: 'x'.repeat(80) })])).ok).toBe(true);
    expect(fields(validateDebateGlossary(glossary([entry({ aliases: Array.from({ length: 11 }, (_, i) => `a${i}`) })])))).toContain('entries[0].aliases');
    expect(fields(validateDebateGlossary(glossary([entry({ aliases: [''] })])))).toContain('entries[0].aliases[0]');
  });

  it('exactly one of definition / entity_ref by kind', () => {
    expect(fields(validateDebateGlossary(glossary([entry({ definition: undefined })])))).toContain('entries[0].definition');
    expect(fields(validateDebateGlossary(glossary([entry({ entity_ref: 'ent-1' })])))).toContain('entries[0].entity_ref');
    expect(fields(validateDebateGlossary(glossary([entry({ kind: 'entity', definition: undefined })])))).toContain('entries[0].entity_ref');
    expect(fields(validateDebateGlossary(glossary([entry({ kind: 'entity', entity_ref: 'ent-1' })])))).toContain('entries[0].definition');
    expect(fields(validateDebateGlossary(glossary([entry({ kind: 'entity', definition: undefined, entity_ref: 'nope' })])))).toContain('entries[0].entity_ref');
  });

  it('definition is at most 60 words', () => {
    const sixty = Array.from({ length: 60 }, () => 'word').join(' ');
    expect(validateDebateGlossary(glossary([entry({ definition: sixty })])).ok).toBe(true);
    expect(fields(validateDebateGlossary(glossary([entry({ definition: sixty + ' more' })])))).toContain('entries[0].definition');
  });

  it.each([
    ['HTML', 'A <b>bold</b> claim.'],
    ['a script tag', '<script>alert(1)</script>'],
    ['a Markdown link', 'See [the plan](https://example.com).'],
    ['a bare URL', 'See https://example.com now.'],
    ['Markdown bold', 'This is **important**.'],
    ['inline code', 'Use `rm -rf`.'],
  ])('refuses non-plain text: %s', (_label, definition) => {
    expect(fields(validateDebateGlossary(glossary([entry({ definition })])))).toContain('entries[0].definition');
  });

  it('source_turns are integers within the transcript when its length is given', () => {
    expect(fields(validateDebateGlossary(glossary([entry({ source_turns: [1.5] })])))).toContain('entries[0].source_turns[0]');
    expect(fields(validateDebateGlossary(glossary([entry({ source_turns: [-1] })])))).toContain('entries[0].source_turns[0]');
    expect(fields(validateDebateGlossary(glossary([entry({ source_turns: [40] })]), { transcriptLength: 40 }))).toContain('entries[0].source_turns[0]');
    expect(validateDebateGlossary(glossary([entry({ source_turns: [39] })]), { transcriptLength: 40 }).ok).toBe(true);
    expect(fields(validateDebateGlossary(glossary([entry({ first_turn: 99 })]), { transcriptLength: 40 }))).toContain('entries[0].first_turn');
  });

  it("source_turns is required (non-empty) for an 'ai' entry but not for an admin entry", () => {
    expect(fields(validateDebateGlossary(glossary([entry({ source_turns: [] })])))).toContain('entries[0].source_turns');
    expect(validateDebateGlossary(glossary([entry({ origin: 'admin', source_turns: [] })])).ok).toBe(true);
  });

  it('suppressed is only allowed on an admin entry', () => {
    expect(fields(validateDebateGlossary(glossary([entry({ suppressed: true })])))).toContain('entries[0].suppressed');
    expect(validateDebateGlossary(glossary([entry({ origin: 'admin', suppressed: true })])).ok).toBe(true);
  });

  it('refuses more than 200 entries without walking them', () => {
    const many = Array.from({ length: GLOSSARY_MAX_ENTRIES + 1 }, (_, i) => entry({ id: `g-t${i}`, term: `t${i}` }));
    const r = validateDebateGlossary(glossary(many));
    expect(r.ok).toBe(false);
    expect(fields(r)).toEqual(['entries']);
    const ok = Array.from({ length: GLOSSARY_MAX_ENTRIES }, (_, i) => entry({ id: `g-t${i}`, term: `t${i}` }));
    expect(validateDebateGlossary(glossary(ok)).ok).toBe(true);
  });

  it('refuses a glossary over the byte limit', () => {
    const big = entry({ model: 'm'.repeat(10) });
    const g = glossary([big]) as DebateGlossary & { pad?: string };
    g.pad = 'x'.repeat(GLOSSARY_MAX_BYTES);
    const r = validateDebateGlossary(g);
    expect(r.ok).toBe(false);
    expect(r.ok ? '' : r.issues[0].message).toContain('larger than');
  });

  it('refuses duplicate ids, a bad id, and a bad updated_at', () => {
    expect(fields(validateDebateGlossary(glossary([entry(), entry()])))).toContain('entries[1].id');
    expect(fields(validateDebateGlossary(glossary([entry({ id: 'merged' })])))).toContain('entries[0].id');
    expect(fields(validateDebateGlossary(glossary([entry({ updated_at: 'yesterday' })])))).toContain('entries[0].updated_at');
  });

  it('drops unknown keys from the returned glossary and keeps approved_by (the server filters it on read)', () => {
    const raw = glossary([{ ...entry(), approved_by: 'u-1', evil: '<x>' } as DebateGlossaryEntry]);
    const r = validateDebateGlossary(raw);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.glossary.entries[0]).not.toHaveProperty('evil');
      expect(r.glossary.entries[0].approved_by).toBe('u-1');
    }
  });

  it('works where there is no Buffer global (renderer)', () => {
    vi.stubGlobal('Buffer', undefined);
    try {
      expect(validateDebateGlossary(glossary([entry()])).ok).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('never throws on garbage', () => {
    for (const g of [undefined, 1, 'x', { entries: [null, 1, 'a', []] }, { schema_version: 1, debate_id: 'x', entries: [null, 1, 'a', []] }]) {
      expect(() => validateDebateGlossary(g)).not.toThrow();
    }
  });
});

describe('glossary helpers', () => {
  it('the public field list excludes approved_by', () => {
    expect(GLOSSARY_PUBLIC_ENTRY_FIELDS).not.toContain('approved_by');
    expect(GLOSSARY_PUBLIC_ENTRY_FIELDS).toContain('definition');
  });
  it('normalises terms and builds ids', () => {
    expect(normalizeGlossaryTerm('  The  Merged\nDesign ')).toBe('the merged design');
    expect(glossaryEntryId('The merged design!')).toBe('g-the-merged-design');
    expect(glossaryEntryId('???')).toBe('g-term');
  });
  it('refuses control characters and HTML in a term or alias (t/1564)', () => {
    for (const bad of ['a\u0000b', 'a\nb', 'a b\u2028', 'x<b>y', 'x>y', 'a\u007fb', 'a\u0085b']) {
      expect(fields(validateDebateGlossary(glossary([entry({ term: bad })]))), JSON.stringify(bad)).toContain('entries[0].term');
      expect(fields(validateDebateGlossary(glossary([entry({ aliases: [bad] })]))), JSON.stringify(bad)).toContain('entries[0].aliases[0]');
    }
    expect(validateDebateGlossary(glossary([entry({ term: "Anthropic's RSP (v2) – tier-1" })])).ok).toBe(true);
  });
});

describe('uniqueGlossaryId', () => {
  it('returns the plain id first, then -2, -3, and records each', () => {
    const used = new Set<string>();
    expect(uniqueGlossaryId('Merged design', used)).toBe('g-merged-design');
    expect(uniqueGlossaryId('merged design', used)).toBe('g-merged-design-2');
    expect(uniqueGlossaryId('Merged  Design!', used)).toBe('g-merged-design-3');
    expect([...used]).toHaveLength(3);
  });
  it('keeps every id valid and distinct when the slug is at its limit', () => {
    const used = new Set<string>();
    const long = 'a'.repeat(100);
    const ids = Array.from({ length: 12 }, () => uniqueGlossaryId(long, used));
    expect(new Set(ids).size).toBe(12);
    for (const id of ids) {
      expect(id.length).toBeLessThanOrEqual(62);
      expect(validateDebateGlossary(glossary([entry({ id })])).ok, id).toBe(true);
    }
    expect(ids[1].endsWith('-2')).toBe(true);
    expect(ids[10].endsWith('-11')).toBe(true);
  });
});
