// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Golden old-validator test (t/1619, flag condition 3 of t/1616#14). A reader that predates glossary link
 * kinds runs the frozen validator in __fixtures__/debateGlossary.preLinkKinds.ts (a verbatim copy of
 * debateGlossary.ts at 5ef334bf4). These tests pin three facts about what the NEW code writes:
 *   1. A glossary written before link kinds validates identically on both validators.
 *   2. An entity link written by new code (flag off or on) is read by the old validator: the old reader sees entity_ref.
 *   3. A non-entity link is NOT readable by the old validator. That is why the flag is off by default and why
 *      rollbackNonEntityLinks must leave a file the old validator accepts.
 */
import { describe, it, expect } from 'vitest';
import { validateDebateGlossary as oldValidate } from './__fixtures__/debateGlossary.preLinkKinds.js';
import { validateDebateGlossary as newValidate } from './debateGlossary.js';
import { linkFields } from './glossaryLinks.js';
import type { LinkRegistries } from './glossaryLinks.js';
import { rollbackNonEntityLinks } from './glossaryLinkRollback.js';

const NOW = '2026-12-08T12:00:00.000Z';
const OLD = '2026-01-01T00:00:00.000Z';
const e = (id: string, over: Record<string, unknown>) => ({ id, term: id.slice(2), aliases: [], origin: 'admin', source_turns: [], updated_at: NOW, ...over });
const wrap = (entries: unknown[]) => ({ schema_version: 1, debate_id: 'd1', entries });

const GOLDEN_PRE_LINK = wrap([
  e('g-text', { kind: 'text', definition: 'A plain definition.' }),
  e('g-ent', { kind: 'entity', entity_ref: 'ent-1' }),
]);

const regs: LinkRegistries = {
  organization: id => (id === 'org-014' ? { id, name: 'NIST', description: 'US standards body.' } : undefined),
  vocabulary: c => (c === 'v' ? { canonical_form: 'v', display_form: 'V', definition: 'A definition.' } : undefined),
};

describe('old reader compatibility (frozen pre-link-kinds validator)', () => {
  it('the frozen fixture is the real old validator: it rejects a bare entity entry (no entity_ref)', () => {
    expect(oldValidate(wrap([e('g-bad', { kind: 'entity' })])).ok).toBe(false);
  });

  it('1. a pre-link glossary validates on both and the entries come back equal', () => {
    const o = oldValidate(GOLDEN_PRE_LINK);
    const n = newValidate(GOLDEN_PRE_LINK);
    expect(o.ok).toBe(true);
    expect(n.ok).toBe(true);
    if (o.ok && n.ok) expect(n.glossary.entries).toEqual(o.glossary.entries);
  });

  it('2. an entity link written by new code (linkFields) is accepted by the old validator and keeps entity_ref', () => {
    const g = wrap([e('g-ent', { kind: 'entity', ...linkFields({ kind: 'entity', id: 'ent-9' }) })]);
    const o = oldValidate(g);
    expect(o.ok).toBe(true);
    if (o.ok) expect(o.glossary.entries[0].entity_ref).toBe('ent-9');
    expect(newValidate(g).ok).toBe(true);
  });

  it('3. a non-entity link is refused by the old validator (the reason the flag stays off) and by the new one with the flag off', () => {
    const g = wrap([e('g-org', { kind: 'entity', ...linkFields({ kind: 'organization', id: 'org-014' }) })]);
    expect(oldValidate(g).ok).toBe(false);
    expect(newValidate(g).ok).toBe(false);
    expect(newValidate(g, { allowNonEntityLinks: true }).ok).toBe(true);
  });

  it('4. after the rollback the old validator accepts every entry, and entity and text entries are untouched', () => {
    const g = wrap([
      ...GOLDEN_PRE_LINK.entries,
      e('g-org', { kind: 'entity', updated_at: OLD, ...linkFields({ kind: 'organization', id: 'org-014' }) }),
      e('g-voc', { kind: 'entity', updated_at: OLD, ...linkFields({ kind: 'vocabulary', id: 'term:v' }) }),
      e('g-gone', { kind: 'entity', ...linkFields({ kind: 'organization', id: 'org-404' }) }),
    ]);
    const { glossary } = rollbackNonEntityLinks(g as never, regs, NOW);
    const o = oldValidate(glossary);
    expect(o.ok).toBe(true);
    expect(glossary.entries.map(x => x.id)).toEqual(['g-text', 'g-ent', 'g-org', 'g-voc']);
    expect(glossary.entries.slice(0, 2)).toEqual(GOLDEN_PRE_LINK.entries);
    // The old validator ignores unknown fields, so it cannot see a leftover link: assert the rolled-back entries directly.
    for (const id of ['g-org', 'g-voc']) {
      const x = glossary.entries.find(en => en.id === id)!;
      expect(x.kind).toBe('text');
      expect(typeof x.definition === 'string' && x.definition.length > 0).toBe(true);
      expect('link' in x).toBe(false);
      expect('entity_ref' in x).toBe(false);
      expect(x.updated_at).toBe(NOW);
    }
    // The flag-off state the rollback exists to reach: the NEW validator with non-entity links refused.
    expect(newValidate(glossary).ok).toBe(true);
  });
});
