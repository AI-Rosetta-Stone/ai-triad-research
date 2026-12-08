// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fileLinkSources, loadLinkRegistries } from './loadLinkRegistries.js';
import { lineageItemsFromFile, lineageRowDescription, lineageToItem } from './items.js';
import { searchLinkTargets } from './searchLinkTargets.js';
import type { LinkItem, LinkKind, RegistryResult } from './types.js';
import { makeDataRoot, type TestRoot } from './__fixtures__/dataRoot.js';

const item = (kind: LinkKind, id: string, label: string, extra: Partial<LinkItem> = {}): LinkItem => ({ kind, id, label, aliases: [], ...extra });
const regs = (over: Partial<Record<LinkKind, RegistryResult>> = {}): Partial<Record<LinkKind, RegistryResult>> => ({
  entity: { kind: 'entity', items: [item('entity', 'ent-001', 'Apollo Project', { aliases: ['Apollo Program'] })] },
  organization: { kind: 'organization', items: [item('organization', 'org-014', 'National Institute of Standards and Technology', { acronym: 'NIST' }), item('organization', 'org-001', 'Anthropic')] },
  vocabulary: { kind: 'vocabulary', items: [item('vocabulary', 'term:algorithmic_accountability', 'algorithmic accountability', { aliases: ['algorithmic accountability'] })] },
  lineage: { kind: 'lineage', items: [item('lineage', 'AI Alignment research', 'AI Alignment research')] },
  ...over,
});
const rowsOf = (groups: ReturnType<typeof searchLinkTargets>, kind: LinkKind) => {
  const g = groups.find((x) => x.kind === kind);
  if (!g || 'error' in g) throw new Error(`no rows for ${kind}`);
  return g.rows;
};

describe('searchLinkTargets', () => {
  it("finds org-014 for the PI's NIST case: exact on the term, with NIST as an alias", () => {
    const groups = searchLinkTargets('National Institute of Standards and Technology', ['NIST'], regs());
    const org = rowsOf(groups, 'organization');
    expect(org[0]).toMatchObject({ id: 'org-014', matchReason: 'exact', score: 1 });
  });

  it('matches by the acronym when only the acronym is the term, and ranks exact above alias above similar', () => {
    expect(rowsOf(searchLinkTargets('nist', [], regs()), 'organization')[0]).toMatchObject({ id: 'org-014', matchReason: 'exact' });
    const mixed = regs({ organization: { kind: 'organization', items: [
      item('organization', 'org-3', 'Frontier Model Forum Group'), item('organization', 'org-2', 'FMF Org', { aliases: ['Frontier Model Forum'] }), item('organization', 'org-1', 'Frontier Model Forum'),
    ] } });
    const rows = rowsOf(searchLinkTargets('Frontier Model Forum', [], mixed), 'organization');
    expect(rows.map((r) => [r.id, r.matchReason])).toEqual([['org-1', 'exact'], ['org-2', 'alias'], ['org-3', 'similar']]);
  });

  it("matches a glossary alias against an item's label as an alias hit", () => {
    const rows = rowsOf(searchLinkTargets('Some Unknown Phrase', ['Anthropic'], regs()), 'organization');
    expect(rows[0]).toMatchObject({ id: 'org-001', matchReason: 'alias' });
  });

  it('is case and whitespace insensitive and uses whole words for the fuzzy match', () => {
    expect(rowsOf(searchLinkTargets('  apollo   PROGRAM ', [], regs()), 'entity')[0]).toMatchObject({ id: 'ent-001', matchReason: 'alias' });
    expect(rowsOf(searchLinkTargets('Apollo', [], regs({ entity: { kind: 'entity', items: [item('entity', 'ent-9', 'Apollonian Dance')] } })), 'entity')).toEqual([]);
  });

  it('keeps at most 5 rows per kind, best first', () => {
    const many = Array.from({ length: 9 }, (_, i) => item('vocabulary', `term:t${i}`, i === 7 ? 'safety case' : `safety case ${i}`));
    const rows = rowsOf(searchLinkTargets('safety case', [], regs({ vocabulary: { kind: 'vocabulary', items: many } })), 'vocabulary');
    expect(rows).toHaveLength(5);
    expect(rows[0]).toMatchObject({ id: 'term:t7', matchReason: 'exact' });
  });

  it('returns {kind, error} for a registry that failed, never an empty list, and the other groups still search', () => {
    const groups = searchLinkTargets('Anthropic', [], regs({ lineage: { kind: 'lineage', error: 'cannot read lineage_categories.json' } }));
    expect(groups.find((g) => g.kind === 'lineage')).toEqual({ kind: 'lineage', error: 'cannot read lineage_categories.json' });
    expect(rowsOf(groups, 'organization')[0].id).toBe('org-001');
  });

  it('returns groups in the fixed kind order and only for the registries given', () => {
    const groups = searchLinkTargets('x', [], { lineage: { kind: 'lineage', items: [] }, entity: { kind: 'entity', items: [] } });
    expect(groups.map((g) => g.kind)).toEqual(['entity', 'lineage']);
  });

  it('returns empty groups for an empty query', () => {
    expect(searchLinkTargets('  ', [' '], regs()).every((g) => 'rows' in g && g.rows.length === 0)).toBe(true);
  });
});

describe('lineage row description (t/1651: Design §12, HLD §10.3)', () => {
  it("is 'Level 1: <name>. Level 2: <name>' and a level with no label is left out", () => {
    expect(lineageRowDescription({ l1: 'AI & Machine Learning', l2: 'AI Safety & Alignment' })).toBe('Level 1: AI & Machine Learning. Level 2: AI Safety & Alignment');
    expect(lineageRowDescription({ l1: 'AI & Machine Learning' })).toBe('Level 1: AI & Machine Learning');
    expect(lineageRowDescription({ l2: 'X' })).toBe('Level 2: X');
    expect(lineageRowDescription({})).toBeUndefined();
    expect(lineageRowDescription({ l1: 'y'.repeat(300) })?.length).toBe(200);
  });

  it('a search row for a lineage item carries it as description; other kinds and unlabelled lineage items carry none', () => {
    const groups = searchLinkTargets('ai alignment research', [], regs({
      lineage: { kind: 'lineage', items: [lineageToItem('AI Alignment research', { l1: 'AI & Machine Learning', l2: 'AI Safety & Alignment' }), lineageToItem('AI Alignment research notes')] },
    }));
    const lineage = rowsOf(groups, 'lineage');
    expect(lineage[0]).toMatchObject({ id: 'AI Alignment research', description: 'Level 1: AI & Machine Learning. Level 2: AI Safety & Alignment' });
    expect(lineage[1]).not.toHaveProperty('description');
    expect(rowsOf(searchLinkTargets('Anthropic', [], regs()), 'organization')[0]).not.toHaveProperty('description');
  });

  it('lineageItemsFromFile maps codes to labels, tolerates an unknown code, and leaves prototype-looking names as plain names', () => {
    const items = lineageItemsFromFile({
      categories: [{ id: 'a', label: 'AI' }], level2_categories: [{ id: 'b', label: 'Safety' }],
      mapping: { 'Known': { l1: 'a', l2: 'b' }, 'Unknown codes': { l1: 'zz', l2: 'yy' }, 'No codes': {}, constructor: { l1: 'a' } },
    });
    expect(items.map((i) => [i.id, i.rowDescription])).toEqual([
      ['Known', 'Level 1: AI. Level 2: Safety'], ['Unknown codes', undefined], ['No codes', undefined], ['constructor', 'Level 1: AI'],
    ]);
  });
});

describe('loadLinkRegistries and fileLinkSources', () => {
  let t: TestRoot;
  beforeEach(() => { t = makeDataRoot(); });
  afterEach(() => t.cleanup());

  it('loads each requested registry and skips the others', async () => {
    const calls: string[] = [];
    const r = await loadLinkRegistries(['organization'], { entity: () => { calls.push('entity'); return []; }, organization: () => { calls.push('organization'); return [item('organization', 'org-1', 'X')]; } });
    expect(Object.keys(r)).toEqual(['organization']);
    expect(calls).toEqual(['organization']);
  });

  it('isolates a failing loader as {kind, error} and a missing loader as an error', async () => {
    const r = await loadLinkRegistries(['entity', 'organization', 'lineage'], { entity: () => { throw new Error('boom'); }, organization: async () => [item('organization', 'org-1', 'X')] });
    expect(r.entity).toEqual({ kind: 'entity', error: 'boom' });
    expect(r.organization).toMatchObject({ items: [{ id: 'org-1' }] });
    expect(r.lineage).toMatchObject({ kind: 'lineage', error: expect.stringContaining('no loader') });
  });

  it('file sources read approved entities only, orgs with their acronym, terms as term:<canonical>, lineage by exact key', async () => {
    const r = await loadLinkRegistries(['entity', 'organization', 'vocabulary', 'lineage'], fileLinkSources({ taxonomyDir: t.taxonomyDir, dictionaryDir: t.dictionaryDir }));
    const ids = (k: LinkKind) => { const x = r[k]; return x && 'items' in x ? x.items.map((i) => i.id) : x; };
    expect(ids('entity')).toEqual(['ent-001']); // proposed and merged/deprecated left out
    expect(ids('organization')).toEqual(['org-001', 'org-014']);
    expect(r.organization && 'items' in r.organization && r.organization.items[1].acronym).toBe('NIST');
    expect(ids('vocabulary')).toEqual(['term:old_term']);
    expect(ids('lineage')).toEqual(['AI Alignment research', 'Cybernetics']);
    const lineage = r.lineage && 'items' in r.lineage ? r.lineage.items : [];
    expect(lineage[0].rowDescription).toBe('Level 1: AI & Machine Learning. Level 2: AI Safety & Alignment');
    expect(lineage[1].rowDescription).toBe('Level 1: Systems Theory'); // its L2 code has no label
  });

  it('a file source over a missing taxonomy file fails alone', async () => {
    const r = await loadLinkRegistries(['entity', 'lineage'], fileLinkSources({ taxonomyDir: `${t.taxonomyDir}/nope`, dictionaryDir: t.dictionaryDir }));
    expect(r.entity).toMatchObject({ kind: 'entity', error: expect.any(String) });
    expect(r.lineage).toMatchObject({ kind: 'lineage', error: expect.any(String) });
  });
});
