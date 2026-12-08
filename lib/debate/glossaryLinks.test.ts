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
  LINK_CARD_MAX_SHORT_CHARS,
  LINK_CARD_MAX_TEXT_CHARS,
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

// ── Security's conditions on the resolver (t/1619, via TL p/32#435) ──

const STUFF = {
  SECRET_INTERNAL: 'leak-1', notes: 'leak-2', approved_by: 'leak-3', source_refs: ['leak-4'], provenance: { who: 'leak-5' },
  rationale_for_coinage: 'leak-6', pov_alignment: { a: 'leak-7' }, url: 'https://leak-8.example', headquarters: 'leak-9',
  review_state: 'leak-10', coined_by: 'leak-11', see_also: ['leak-12'], embedding: [0.1, 0.2], external_refs: ['leak-13'],
  'extra key': 'leak-14', l1: 'leak-15', l2: 'leak-16',
};
const stuffed: LinkRegistries = {
  entity: (id) => ({ ...STUFF, id, name: 'E', entity_type: 'event', description: 'd', status: 'approved' }),
  organization: (id) => ({ ...STUFF, id, name: 'O', short_name: 'o', type: 'corporate', description: 'd', status: 'active' }),
  vocabulary: (c) => ({ ...STUFF, canonical_form: c, display_form: 'V', definition: 'd' }),
  lineage: () => ({ ...STUFF, name: 'L1', l1_label: 'A', l2_label: 'B' } as never),
};
const KIND_LINKS = [
  { kind: 'entity', id: 'ent-1' }, { kind: 'organization', id: 'org-1' }, { kind: 'vocabulary', id: 'term:v' }, { kind: 'lineage', id: 'L1' },
] as const;

describe('leak test per kind: records stuffed with internal fields yield only the allowlist', () => {
  for (const link of KIND_LINKS) {
    it(link.kind, () => {
      const card = resolveLinkCard(link, stuffed);
      expect(card.found).toBe(true);
      for (const k of Object.keys(card.fields ?? {})) expect(LINK_CARD_FIELDS[link.kind]).toContain(k);
      expect(Object.keys(card).sort()).toEqual(['fields', 'found', 'id', 'kind', 'label', 'summary'].filter(k => k !== 'summary' || card.summary !== undefined).sort());
      expect(JSON.stringify(card)).not.toMatch(/leak-\d+|SECRET_INTERNAL|extra key/);
    });
  }
});

describe('card string caps', () => {
  const long = (n: number) => 'x'.repeat(n);
  it('cuts names and labels at 120 and descriptions or definitions at 600, ending in an ellipsis', () => {
    const r: LinkRegistries = {
      entity: (id) => ({ id, name: long(500), entity_type: long(500), description: long(5000), status: 'approved' }),
      vocabulary: () => ({ canonical_form: long(500), display_form: long(500), definition: long(5000) }),
      lineage: () => ({ name: 'L1', l1_label: long(500), l2_label: long(500) }),
    };
    for (const link of [KIND_LINKS[0], KIND_LINKS[2], KIND_LINKS[3]]) {
      const card = resolveLinkCard(link, r);
      expect(card.label.length).toBeLessThanOrEqual(LINK_CARD_MAX_SHORT_CHARS);
      for (const [k, v] of Object.entries(card.fields ?? {})) {
        expect(v.length).toBeLessThanOrEqual(k === 'description' || k === 'definition' ? LINK_CARD_MAX_TEXT_CHARS : LINK_CARD_MAX_SHORT_CHARS);
      }
      if (card.summary && link.kind !== 'lineage') expect(card.summary.length).toBeLessThanOrEqual(LINK_CARD_MAX_TEXT_CHARS);
      if (link.kind === 'lineage') expect(card.summary!.length).toBeLessThanOrEqual(2 * LINK_CARD_MAX_SHORT_CHARS + 3);
    }
    expect(resolveLinkCard(KIND_LINKS[0], r).fields!.description).toMatch(/…$/);
    expect(LINK_CARD_MAX_SHORT_CHARS).toBe(120);
    expect(LINK_CARD_MAX_TEXT_CHARS).toBe(600);
  });
  it('leaves a value at the cap untouched', () => {
    const r: LinkRegistries = { entity: (id) => ({ id, name: long(120), description: long(600), status: 'approved' }) };
    const f = resolveLinkCard(KIND_LINKS[0], r).fields!;
    expect(f.name).toBe(long(120));
    expect(f.description).toBe(long(600));
  });
});

describe('entity status', () => {
  const ent = (rec: Record<string, unknown>): LinkRegistries => ({ entity: (id) => ({ id, name: 'E', ...rec }) });
  it('resolves only an approved entity with no merged_into', () => {
    expect(resolveLinkCard(KIND_LINKS[0], ent({ status: 'approved' })).found).toBe(true);
    for (const status of ['deprecated', 'proposed', 'rejected', undefined]) {
      expect(resolveLinkCard(KIND_LINKS[0], ent({ status })).found).toBe(false);
    }
    expect(resolveLinkCard(KIND_LINKS[0], ent({ status: 'approved', merged_into: 'ent-2' })).found).toBe(false);
    expect(resolveLinkCard(KIND_LINKS[0], ent({ status: 'deprecated', merged_into: 'ent-2' })).found).toBe(false);
  });
  it('the write-time existence check refuses a deprecated or merged entity too', () => {
    const g = glossary(entry({ link: { kind: 'entity', id: 'ent-1' } })) as DebateGlossary;
    expect(checkGlossaryLinksExist(g, ent({ status: 'deprecated' }))).toHaveLength(1);
    expect(checkGlossaryLinksExist(g, ent({ status: 'approved', merged_into: 'ent-2' }))).toHaveLength(1);
    expect(checkGlossaryLinksExist(g, ent({ status: 'approved' }))).toEqual([]);
  });
});
