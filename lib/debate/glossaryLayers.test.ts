// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The replace rule is Second Opinion's ruling t/1524#27. One test per case on SO's list, plus markers and idempotence.
import { describe, it, expect } from 'vitest';
import { mergeGlossaryLayers, type GlossaryLayerEntry } from './glossaryLayers.js';
import { normalizeGlossaryTerm, type DebateGlossaryEntry } from './debateGlossary.js';

const entry = (term: string, over: Partial<DebateGlossaryEntry> = {}): DebateGlossaryEntry => ({
  id: 'g-' + term.toLowerCase().replace(/[^a-z0-9]+/g, '-'), term, aliases: [], kind: 'text', definition: 'A definition.',
  origin: 'ai', source_turns: [1], updated_at: '2026-12-08T00:00:00.000Z', ...over,
});
const admin = (term: string, over: Partial<DebateGlossaryEntry> = {}) => entry(term, { origin: 'admin', ...over });
const terms = (es: readonly DebateGlossaryEntry[]) => es.map(e => e.term);

describe('mergeGlossaryLayers (SO t/1524#27)', () => {
  it('keeps generated entries no admin entry touches, then appends the admin entries', () => {
    const r = mergeGlossaryLayers([entry('alpha')], [admin('beta')]);
    expect(terms(r)).toEqual(['alpha', 'beta']);
  });

  it('admin term equals generated term: the admin entry replaces it', () => {
    const r = mergeGlossaryLayers([entry('merged design', { definition: 'old' })], [admin('Merged  Design', { definition: 'new' })]);
    expect(r).toHaveLength(1);
    expect(r[0].definition).toBe('new');
  });

  it('admin ALIAS equals generated term: the generated entry is dropped', () => {
    const r = mergeGlossaryLayers([entry('the design')], [admin('merged design', { aliases: ['The Design'] })]);
    expect(terms(r)).toEqual(['merged design']);
  });

  it('generated ALIAS equals an admin term: the alias is stripped and the entry is kept', () => {
    const g = entry('merged design', { aliases: ['the plan', 'floor'] });
    const r = mergeGlossaryLayers([g], [admin('floor')]);
    expect(terms(r)).toEqual(['merged design', 'floor']);
    expect(r[0].aliases).toEqual(['the plan']);
    expect(g.aliases).toEqual(['the plan', 'floor']); // the input is not mutated
  });

  it('generated ALIAS equals a SUPPRESSED admin term: the alias is stripped (the hidden wording must not pop up)', () => {
    const r = mergeGlossaryLayers([entry('merged design', { aliases: ['secret term', 'plan'] })], [admin('secret term', { suppressed: true })]);
    expect(terms(r)).toEqual(['merged design']);
    expect(r[0].aliases).toEqual(['plan']);
  });

  it('generated TERM equals a suppressed admin term or alias: the generated entry is dropped and nothing replaces it', () => {
    expect(mergeGlossaryLayers([entry('hidden')], [admin('hidden', { suppressed: true })])).toEqual([]);
    expect(mergeGlossaryLayers([entry('hidden')], [admin('other', { suppressed: true, aliases: ['Hidden'] })])).toEqual([]);
  });

  it('suppression also hides by id, and a termless marker hides by id alone', () => {
    const g = entry('alpha');
    expect(mergeGlossaryLayers([g], [admin('different words', { id: g.id, suppressed: true })])).toEqual([]);
    const marker: GlossaryLayerEntry = { id: g.id, suppressed: true };
    expect(mergeGlossaryLayers([g, entry('beta')], [marker])).toEqual([entry('beta')]);
  });

  it('a termless marker never throws and is never shown', () => {
    const markers: GlossaryLayerEntry[] = [{ id: 'g-x', suppressed: true }, { id: 'g-y' }];
    expect(() => mergeGlossaryLayers([entry('alpha')], markers)).not.toThrow();
    expect(terms(mergeGlossaryLayers([entry('alpha')], markers))).toEqual(['alpha']);
  });

  it('a fullwidth / NFKC variant matches (fullwidth letters and a no-break space)', () => {
    const fullwidth = 'ＭＥＲＧＥＤ ＤＥＳＩＧＮ';
    expect(normalizeGlossaryTerm(fullwidth)).toBe('merged design');
    const r = mergeGlossaryLayers([entry('merged design', { aliases: ['plan'] })], [admin(fullwidth, { definition: 'admin' })]);
    expect(r).toHaveLength(1);
    expect(r[0].definition).toBe('admin');
  });

  it('is idempotent: merging twice equals merging once (the community GET returns merged generated entries)', () => {
    const generated = [entry('alpha', { aliases: ['a1', 'claimed'] }), entry('beta'), entry('gamma', { aliases: ['g1'] })];
    const adminLayer = [admin('claimed'), admin('beta', { definition: 'admin beta' }), admin('gamma', { suppressed: true }), { id: 'g-alpha-x', suppressed: true } as GlossaryLayerEntry];
    const once = mergeGlossaryLayers(generated, adminLayer);
    const twice = mergeGlossaryLayers(once, adminLayer);
    expect(twice).toEqual(once);
    // also when the second pass gets only the already merged generated half plus markers
    const generatedHalf = once.filter(e => e.origin === 'ai');
    expect(mergeGlossaryLayers(generatedHalf, adminLayer)).toEqual(once);
  });

  it('empty and missing layers', () => {
    expect(mergeGlossaryLayers(undefined, undefined)).toEqual([]);
    expect(terms(mergeGlossaryLayers([entry('alpha')], undefined))).toEqual(['alpha']);
    expect(terms(mergeGlossaryLayers(undefined, [admin('beta')]))).toEqual(['beta']);
  });
});

describe('normalizeGlossaryTerm', () => {
  it('NFKC, trim, collapse whitespace, lower-case', () => {
    expect(normalizeGlossaryTerm('  The\tMerged \n Design  ')).toBe('the merged design');
    expect(normalizeGlossaryTerm('ﬁnal')).toBe('final'); // ligature fi
    expect(normalizeGlossaryTerm('Ａ１')).toBe('a1');
  });
});
