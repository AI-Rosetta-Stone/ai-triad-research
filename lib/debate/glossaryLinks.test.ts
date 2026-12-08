// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi } from 'vitest';
import {
  GLOSSARY_PUBLIC_ENTRY_FIELDS,
  validateDebateGlossary,
  type DebateGlossary,
  type DebateGlossaryEntry,
} from './debateGlossary.js';
import {
  LINK_CARD_FIELDS,
  checkGlossaryLinksExist,
  entryLink,
  glossaryLinkKindsEnabled,
  linkFields,
  makeLineageLookup,
  resolveLinkCard,
  type LinkRegistries,
} from './glossaryLinks.js';

const NOW = '2026-12-08T12:00:00.000Z';

function entry(over: Record<string, unknown> = {}): DebateGlossaryEntry {
  return {
    id: 'g-nist', term: 'NIST', aliases: [], kind: 'entity', origin: 'admin', source_turns: [], updated_at: NOW,
    ...over,
  } as DebateGlossaryEntry;
}
function glossary(...entries: DebateGlossaryEntry[]): unknown {
  return { schema_version: 1, debate_id: 'd1', entries };
}
const ON = { allowNonEntityLinks: true };

describe('glossaryLinkKindsEnabled', () => {
  it('is off unless exactly 1 or true', () => {
    expect(glossaryLinkKindsEnabled({})).toBe(false);
    expect(glossaryLinkKindsEnabled({ GLOSSARY_LINK_KINDS: '' })).toBe(false);
    expect(glossaryLinkKindsEnabled({ GLOSSARY_LINK_KINDS: '0' })).toBe(false);
    expect(glossaryLinkKindsEnabled({ GLOSSARY_LINK_KINDS: 'yes' })).toBe(false);
    expect(glossaryLinkKindsEnabled({ GLOSSARY_LINK_KINDS: '1' })).toBe(true);
    expect(glossaryLinkKindsEnabled({ GLOSSARY_LINK_KINDS: ' TRUE ' })).toBe(true);
  });
});

describe('validator: links', () => {
  it('keeps accepting an older entity_ref-only entry', () => {
    expect(validateDebateGlossary(glossary(entry({ entity_ref: 'ent-436' }))).ok).toBe(true);
  });
  it('accepts an entity link with or without entity_ref, and refuses a disagreeing pair', () => {
    expect(validateDebateGlossary(glossary(entry({ link: { kind: 'entity', id: 'ent-1' } }))).ok).toBe(true);
    expect(validateDebateGlossary(glossary(entry({ link: { kind: 'entity', id: 'ent-1' }, entity_ref: 'ent-1' }))).ok).toBe(true);
    const r = validateDebateGlossary(glossary(entry({ link: { kind: 'entity', id: 'ent-1' }, entity_ref: 'ent-2' })));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.map(i => i.field)).toContain('entries[0].entity_ref');
  });
  it('refuses a non-entity link while the flag is off, accepts it when on', () => {
    const g = glossary(entry({ link: { kind: 'organization', id: 'org-014' } }));
    const off = validateDebateGlossary(g);
    expect(off.ok).toBe(false);
    if (!off.ok) expect(off.issues[0]).toMatchObject({ field: 'entries[0].link' });
    expect(validateDebateGlossary(g, ON).ok).toBe(true);
  });
  it('checks each kind id form', () => {
    const bad = (link: unknown) => validateDebateGlossary(glossary(entry({ link })), ON).ok;
    expect(bad({ kind: 'organization', id: 'ent-1' })).toBe(false);
    expect(bad({ kind: 'organization', id: 'org-014' })).toBe(true);
    expect(bad({ kind: 'vocabulary', id: 'accountability_market' })).toBe(false);
    expect(bad({ kind: 'vocabulary', id: 'term:accountability_market' })).toBe(true);
    expect(bad({ kind: 'lineage', id: 'AI Alignment research' })).toBe(true);
    expect(bad({ kind: 'lineage', id: '' })).toBe(false);
    expect(bad({ kind: 'lineage', id: 'x'.repeat(201) })).toBe(false);
    expect(bad({ kind: 'lineage', id: '<b>x</b>' })).toBe(false);
    expect(bad({ kind: 'taxonomy_node', id: 'acc-beliefs-001' })).toBe(false);
    expect(bad('org-014')).toBe(false);
  });
  it('refuses a non-entity link that also carries entity_ref, a link on a text entry, and a definition on a link entry', () => {
    expect(validateDebateGlossary(glossary(entry({ link: { kind: 'organization', id: 'org-014' }, entity_ref: 'ent-1' })), ON).ok).toBe(false);
    expect(validateDebateGlossary(glossary(entry({ kind: 'text', definition: 'x', link: { kind: 'entity', id: 'ent-1' } })), ON).ok).toBe(false);
    expect(validateDebateGlossary(glossary(entry({ link: { kind: 'organization', id: 'org-014' }, definition: 'x' })), ON).ok).toBe(false);
  });
  it('an entity entry with neither link nor entity_ref is refused', () => {
    expect(validateDebateGlossary(glossary(entry())).ok).toBe(false);
  });
  it('keeps link through the known-fields copy, drops unknown keys inside it, and stays schema_version 1', () => {
    expect(GLOSSARY_PUBLIC_ENTRY_FIELDS).toContain('link');
    const r = validateDebateGlossary(glossary(entry({ link: { kind: 'organization', id: 'org-014', secret: 'x' } })), ON);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.glossary.entries[0].link).toEqual({ kind: 'organization', id: 'org-014' });
      expect(r.glossary.schema_version).toBe(1);
    }
  });
});

describe('entryLink and linkFields', () => {
  it('prefers link, falls back to entity_ref, else undefined', () => {
    expect(entryLink({ link: { kind: 'organization', id: 'org-014' }, entity_ref: undefined })).toEqual({ kind: 'organization', id: 'org-014' });
    expect(entryLink({ entity_ref: 'ent-9' })).toEqual({ kind: 'entity', id: 'ent-9' });
    expect(entryLink({})).toBeUndefined();
  });
  it('writes entity_ref only for the entity kind', () => {
    expect(linkFields({ kind: 'entity', id: 'ent-9' })).toEqual({ link: { kind: 'entity', id: 'ent-9' }, entity_ref: 'ent-9' });
    expect(linkFields({ kind: 'organization', id: 'org-014' })).toEqual({ link: { kind: 'organization', id: 'org-014' } });
  });
});

const ORG = { id: 'org-014', name: 'NIST', short_name: 'NIST', type: 'government', description: 'US standards body.', url: 'https://x', headquarters: 'MD', notes: 'INTERNAL', pov_alignment: { a: 1 }, status: 'active' };
const regs: LinkRegistries = {
  entity: (id) => (id === 'ent-1' ? { id, name: 'Apollo', entity_type: 'event', description: 'A program.', source_refs: ['s'], approved_by: 'admin-7', status: 'approved' } : undefined),
entity2: undefined,
  organization: (id) => {
    if (id === 'org-014') return ORG;
    if (id === 'org-900') return { id, name: 'New Org', description: 'Created from a glossary term, live at once.' };
    return undefined;
  },
  vocabulary: (c) => (c === 'accountability_market'
    ? { canonical_form: c, display_form: 'accountability (market)', definition: 'Market forces.', rationale_for_coinage: 'INTERNAL', coined_by: 'x' }
    : undefined),
  lineage: makeLineageLookup({
    mapping: { 'AI Alignment research': { l1: 'ai-ml', l2: 'ai-safety-alignment' }, 'AI alignment research': { l1: 'ai-ml', l2: 'uncategorized' } },
    categories: [{ id: 'ai-ml', label: 'AI & Machine Learning' }],
    level2_categories: [{ id: 'ai-safety-alignment', label: 'AI Safety & Alignment' }],
  }),
};

describe('resolveLinkCard', () => {
  it('returns an allowlisted card per kind and leaks no internal field', () => {
    const cases = [
      { link: { kind: 'entity', id: 'ent-1' } as const, label: 'Apollo' },
      { link: { kind: 'organization', id: 'org-014' } as const, label: 'NIST' },
      { link: { kind: 'vocabulary', id: 'term:accountability_market' } as const, label: 'accountability (market)' },
      { link: { kind: 'lineage', id: 'AI Alignment research' } as const, label: 'AI Alignment research' },
    ];
    for (const c of cases) {
      const card = resolveLinkCard(c.link, regs);
      expect(card.found).toBe(true);
      expect(card.label).toBe(c.label);
      for (const k of Object.keys(card.fields ?? {})) expect(LINK_CARD_FIELDS[c.link.kind]).toContain(k);
    }
    const flat = JSON.stringify(cases.map(c => resolveLinkCard(c.link, regs)));
    for (const leak of ['INTERNAL', 'admin-7', 'https://x', 'headquarters', 'pov_alignment', 'source_refs', 'coined_by']) {
      expect(flat).not.toContain(leak);
    }
  });
  it('gives vocabulary its single definition and lineage its two labels', () => {
    expect(resolveLinkCard({ kind: 'vocabulary', id: 'term:accountability_market' }, regs).summary).toBe('Market forces.');
    expect(resolveLinkCard({ kind: 'lineage', id: 'AI Alignment research' }, regs).summary).toBe('AI & Machine Learning › AI Safety & Alignment');
  });
  it('lineage is an exact, own-property key: no case folding, no prototype names', () => {
    expect(resolveLinkCard({ kind: 'lineage', id: 'ai alignment RESEARCH' }, regs).found).toBe(false);
    expect(resolveLinkCard({ kind: 'lineage', id: '__proto__' }, regs).found).toBe(false);
    expect(resolveLinkCard({ kind: 'lineage', id: 'constructor' }, regs).found).toBe(false);
    // a lookup that returns a near-duplicate must not resolve either
    const sloppy: LinkRegistries = { lineage: () => ({ name: 'AI alignment research' }) };
    expect(resolveLinkCard({ kind: 'lineage', id: 'AI Alignment research' }, sloppy).found).toBe(false);
  });
  it('an item created from a glossary term is a normal registry item and resolves everywhere (D-80)', () => {
    const link = { kind: 'organization', id: 'org-900' } as const;
    expect(resolveLinkCard(link, regs).found).toBe(true);
  });
  it('an unresolved or unloaded link is found:false with a WARN, and never throws', () => {
    const warn = vi.fn();
    const c = resolveLinkCard({ kind: 'organization', id: 'org-404' }, regs, warn);
    expect(c).toMatchObject({ found: false, label: 'org-404' });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('organization:org-404'));
    expect(resolveLinkCard({ kind: 'organization', id: 'org-014' }, {}, warn).found).toBe(false);
    const boom: LinkRegistries = { entity: () => { throw new Error('disk gone'); } };
    expect(resolveLinkCard({ kind: 'entity', id: 'ent-1' }, boom, warn).found).toBe(false);
  });
});

describe('checkGlossaryLinksExist', () => {
  it('reports each entry whose link does not resolve, including older entity_ref entries', () => {
    const g = glossary(
      entry({ id: 'g-a', link: { kind: 'organization', id: 'org-014' } }),
      entry({ id: 'g-b', link: { kind: 'organization', id: 'org-404' } }),
      entry({ id: 'g-c', entity_ref: 'ent-999' }),
      entry({ id: 'g-d', kind: 'text', definition: 'plain' }),
    ) as DebateGlossary;
    const issues = checkGlossaryLinksExist(g, regs);
    expect(issues.map(i => i.field)).toEqual(['entries[1].link', 'entries[2].link']);
  });
  it('accepts a link to an item created by a glossary term', () => {
    const g = glossary(entry({ link: { kind: 'organization', id: 'org-900' } })) as DebateGlossary;
    expect(checkGlossaryLinksExist(g, regs)).toEqual([]);
  });
});

describe('an entity still marked proposed', () => {
  it('does not resolve (fail closed)', () => {
    const r: LinkRegistries = { entity: (id) => ({ id, name: 'Draft', status: 'proposed' }) };
    expect(resolveLinkCard({ kind: 'entity', id: 'ent-9' }, r).found).toBe(false);
  });
});

describe('term_kind and added_to_registry (DebateWorkspace t/1625)', () => {
  const text = (over: Record<string, unknown>) => entry({ kind: 'text', definition: 'Plain.', ...over });
  it('term_kind labels an entry without a link and is kept publicly', () => {
    expect(GLOSSARY_PUBLIC_ENTRY_FIELDS).toContain('term_kind');
    expect(GLOSSARY_PUBLIC_ENTRY_FIELDS).toContain('added_to_registry');
    const r = validateDebateGlossary(glossary(text({ term_kind: 'organization' })));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.glossary.entries[0].term_kind).toBe('organization');
  });
  it('refuses a bad term_kind and a term_kind on a linked entry', () => {
    expect(validateDebateGlossary(glossary(text({ term_kind: 'taxonomy_node' }))).ok).toBe(false);
    expect(validateDebateGlossary(glossary(entry({ link: { kind: 'entity', id: 'ent-1' }, term_kind: 'entity' }))).ok).toBe(false);
  });
  it('added_to_registry must name the kind of the link', () => {
    expect(validateDebateGlossary(glossary(entry({ link: { kind: 'organization', id: 'org-1' }, added_to_registry: 'organization' })), ON).ok).toBe(true);
    expect(validateDebateGlossary(glossary(entry({ link: { kind: 'organization', id: 'org-1' }, added_to_registry: 'entity' })), ON).ok).toBe(false);
    expect(validateDebateGlossary(glossary(text({ added_to_registry: 'organization' }))).ok).toBe(false);
    expect(validateDebateGlossary(glossary(entry({ link: { kind: 'lineage', id: 'x' }, added_to_registry: 'lineage' })), ON).ok).toBe(false);
  });
});
