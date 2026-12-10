// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1622: "also add it to <registry>" on desktop save, against Shared Lib's real writers on a throwaway data
// root (lib/linkTargets/__fixtures__/dataRoot). A refusal is a returned value and changes no file.

import fs from 'fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DebateGlossary, DebateGlossaryEntry } from '../../../../lib/debate/debateGlossary.js';
import type { TranscriptEntry } from '../../../../lib/debate/types.js';
import type { AuditEvent } from '../../../../lib/linkTargets/index.js';
import { makeDataRoot, type TestRoot } from '../../../../lib/linkTargets/__fixtures__/dataRoot.js';
import { applyRegistryAdd, campOfEntry } from '../glossaryRegistryAdd.js';

const DEBATE = 'dbg-private-id-123';
const NOW = '2026-12-08T12:00:00.000Z';

const entry = (over: Partial<DebateGlossaryEntry> = {}): DebateGlossaryEntry => ({
  id: 'g-frontier-forum', term: 'Frontier Forum', aliases: ['FF Group'], kind: 'text', definition: 'A forum of frontier labs.',
  origin: 'admin', source_turns: [1], first_turn: 1, updated_at: NOW, ...over,
});
const glossary = (...entries: DebateGlossaryEntry[]): DebateGlossary => ({ schema_version: 1, debate_id: DEBATE, entries });
const turn = (type: string, speaker: string): TranscriptEntry => ({ id: 't', timestamp: NOW, type, speaker, content: 'c', taxonomy_refs: [] }) as unknown as TranscriptEntry;
const transcript = [turn('opening', 'safetyist'), turn('statement', 'skeptic'), turn('statement', 'moderator')];

let t: TestRoot;
let audits: AuditEvent[];
beforeEach(() => { t = makeDataRoot(); audits = []; });
afterEach(() => { t.cleanup(); vi.restoreAllMocks(); });

const deps = (over: Partial<Parameters<typeof applyRegistryAdd>[3]> = {}) => ({
  paths: t.paths, actor: 'desktop-admin', audit: (e: AuditEvent) => { audits.push(e); }, nonEntityLinks: true, ...over,
});
const snapshot = () => [t.paths.entitiesFile, t.paths.organizationsFile, t.paths.coinageLogFile].map((f) => fs.readFileSync(f, 'utf-8'));

describe('applyRegistryAdd (t/1622)', () => {
  it('does nothing without a request', async () => {
    const g = glossary(entry());
    expect(await applyRegistryAdd(g, transcript, undefined, deps())).toEqual({ glossary: g });
    expect(await applyRegistryAdd(g, transcript, [], deps())).toEqual({ glossary: g });
  });

  it('adds an entity live: the entry becomes a linked entry, the definition moves to the registry, one audit event', async () => {
    const out = await applyRegistryAdd(glossary(entry()), transcript, [{ entryId: 'g-frontier-forum', kind: 'entity', fields: { entity_type: 'institution' } }], deps());
    expect(out.refused).toBeUndefined();
    const created = out.created![0];
    expect(created).toMatchObject({ entryId: 'g-frontier-forum', status: 'approved', link: { kind: 'entity' } });
    expect(created.link.id).toMatch(/^ent-\d{3}$/);
    const e = out.glossary.entries[0];
    expect(e).toMatchObject({ kind: 'entity', link: created.link, entity_ref: created.link.id, added_to_registry: 'entity' });
    expect(e.definition).toBeUndefined();
    const stored = JSON.parse(t.read(t.paths.entitiesFile)).entities.find((x: { id: string }) => x.id === created.link.id);
    expect(stored).toMatchObject({ name: 'Frontier Forum', status: 'approved', description: 'A forum of frontier labs.' });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ op: 'create', kind: 'entity', id: created.link.id, glossary_entry_id: 'g-frontier-forum', actor: 'desktop-admin' });
    expect(JSON.stringify(audits[0])).not.toContain(DEBATE);
  });

  it('adds an organization and a vocabulary term; vocabulary takes the camp of the speaker of first_turn', async () => {
    const org = await applyRegistryAdd(glossary(entry({ term: 'Frontier Forum Org' })), transcript, [{ entryId: 'g-frontier-forum', kind: 'organization', fields: { type: 'think_tank', short_name: 'FFO' } }], deps());
    expect(org.created![0].link).toMatchObject({ kind: 'organization', id: expect.stringMatching(/^org-\d{3}$/) });
    const term = await applyRegistryAdd(glossary(entry({ term: 'Merged Stewardship', aliases: [], first_turn: 1 })), transcript, [{ entryId: 'g-frontier-forum', kind: 'vocabulary' }], deps());
    expect(term.created![0].link).toMatchObject({ kind: 'vocabulary', id: 'term:merged_stewardship' });
    const file = JSON.parse(fs.readFileSync(`${t.paths.dictionaryStandardizedDir}/merged_stewardship.json`, 'utf-8'));
    expect(file.primary_camp_origin).toBe('skeptic');
    expect(JSON.stringify(file)).not.toContain(DEBATE);
  });

  it('refuses with a returned reason, and every registry file is byte-identical afterwards', async () => {
    const before = snapshot();
    const cases: [string, DebateGlossary, Parameters<typeof applyRegistryAdd>[2], string][] = [
      ['duplicate of an organization, from the entity kind', glossary(entry({ term: 'National Institute of Standards and Technology', aliases: [] })), [{ entryId: 'g-frontier-forum', kind: 'entity', fields: { entity_type: 'institution' } }], 'duplicate'],
      ['duplicate by alias', glossary(entry({ term: 'Frontier Forum', aliases: ['NIST'] })), [{ entryId: 'g-frontier-forum', kind: 'entity', fields: { entity_type: 'institution' } }], 'duplicate'],
      ['a missing entity_type', glossary(entry()), [{ entryId: 'g-frontier-forum', kind: 'entity' }], 'fields'],
      ['an unknown entity_type', glossary(entry()), [{ entryId: 'g-frontier-forum', kind: 'entity', fields: { entity_type: 'spaceship' } }], 'fields'],
      ['a missing organization type', glossary(entry()), [{ entryId: 'g-frontier-forum', kind: 'organization' }], 'fields'],
      ['a stop-word alias', glossary(entry({ aliases: ['the'] })), [{ entryId: 'g-frontier-forum', kind: 'entity', fields: { entity_type: 'institution' } }], 'name'],
      ['markup in the definition', glossary(entry({ definition: 'see <b>this</b>' })), [{ entryId: 'g-frontier-forum', kind: 'entity', fields: { entity_type: 'institution' } }], 'text'],
    ];
    for (const [name, g, req, reason] of cases) {
      const out = await applyRegistryAdd(g, transcript, req, deps());
      expect(out.created, name).toBeUndefined();
      expect(out.refused?.[0], name).toMatchObject({ reason, entryId: 'g-frontier-forum' });
      expect(out.glossary, name).toBe(g);
    }
    expect(audits).toHaveLength(0);
    expect(snapshot()).toEqual(before);
  });

  it('a duplicate carries the existing item so the editor can offer "link to it instead"', async () => {
    const out = await applyRegistryAdd(glossary(entry({ term: 'NIST', aliases: [] })), transcript, [{ entryId: 'g-frontier-forum', kind: 'entity', fields: { entity_type: 'institution' } }], deps());
    expect(out.refused?.[0]).toMatchObject({ reason: 'duplicate', existing: { kind: 'organization', id: 'org-014' } });
  });

  it('throws (never returns a banner) for a malformed request', async () => {
    const g = glossary(entry());
    const one = { entryId: 'g-frontier-forum', kind: 'entity' as const, fields: { entity_type: 'institution' } };
    await expect(applyRegistryAdd(g, transcript, [one, one], deps())).rejects.toThrow(/only one registry add/);
    await expect(applyRegistryAdd(g, transcript, [{ ...one, kind: 'lineage' as never }], deps())).rejects.toThrow(/lineage is linkable but not creatable/);
    await expect(applyRegistryAdd(g, transcript, [{ ...one, entryId: 'g-nope' }], deps())).rejects.toThrow(/no glossary entry/);
    await expect(applyRegistryAdd(glossary(entry({ kind: 'entity', definition: undefined, link: { kind: 'entity', id: 'ent-001' }, entity_ref: 'ent-001' })), transcript, [one], deps())).rejects.toThrow(/already linked/);
    expect(audits).toHaveLength(0);
  });

  it('refuses a non-entity add while GLOSSARY_LINK_KINDS is off, before any write', async () => {
    const before = snapshot();
    await expect(applyRegistryAdd(glossary(entry()), transcript, [{ entryId: 'g-frontier-forum', kind: 'organization', fields: { type: 'think_tank' } }], deps({ nonEntityLinks: false }))).rejects.toThrow(/GLOSSARY_LINK_KINDS is off/);
    expect(snapshot()).toEqual(before);
    // an entity add is fine with the flag off
    const out = await applyRegistryAdd(glossary(entry()), transcript, [{ entryId: 'g-frontier-forum', kind: 'entity', fields: { entity_type: 'institution' } }], deps({ nonEntityLinks: false }));
    expect(out.created).toHaveLength(1);
  });

  it('drops free-form fields from the renderer: only the closed set reaches the writer', async () => {
    const add = vi.fn(async () => ({ kind: 'entity' as const, id: 'ent-900', created: true }));
    await applyRegistryAdd(glossary(entry()), transcript, [{ entryId: 'g-frontier-forum', kind: 'entity', fields: { entity_type: 'institution', id: 'ent-001', status: 'deprecated', dolce_category: 'x' } }], deps({ add }));
    expect(add).toHaveBeenCalledWith('entity', t.paths, expect.objectContaining({ fields: { entity_type: 'institution' }, term: 'Frontier Forum', definition: 'A forum of frontier labs.', origin: { debate_id: DEBATE, entry_id: 'g-frontier-forum' } }), expect.anything());
  });

  it('passes valid external_refs through for an entity and not for an organization (t/1869)', async () => {
    const add = vi.fn(async () => ({ kind: 'entity' as const, id: 'ent-900', created: true }));
    const refs = [{ label: 'Wikipedia', url: 'https://en.wikipedia.org/wiki/Frontier_Model_Forum' }];
    await applyRegistryAdd(glossary(entry()), transcript, [{ entryId: 'g-frontier-forum', kind: 'entity', fields: { entity_type: 'institution', external_refs: refs } }], deps({ add }));
    expect(add).toHaveBeenCalledWith('entity', t.paths, expect.objectContaining({ fields: { entity_type: 'institution', external_refs: refs } }), expect.anything());
    add.mockClear();
    await applyRegistryAdd(glossary(entry()), transcript, [{ entryId: 'g-frontier-forum', kind: 'organization', fields: { type: 'think_tank', external_refs: refs } }], deps({ add }));
    expect(add).toHaveBeenCalledWith('organization', t.paths, expect.objectContaining({ fields: { type: 'think_tank' } }), expect.anything());
  });

  it.each([
    ['a javascript: url', [{ label: 'x', url: 'javascript:alert(1)' }]],
    ['credentials in the url', [{ label: 'x', url: 'https://u:p@example.org/' }]],
    ['a missing label', [{ label: '', url: 'https://example.org/' }]],
    ['a duplicate url', [{ label: 'a', url: 'https://example.org/' }, { label: 'b', url: 'https://example.org/' }]],
    ['more than five links', Array.from({ length: 6 }, (_, i) => ({ label: `l${i}`, url: `https://example.org/${i}` }))],
    ['a non-list', 'https://example.org/'],
  ])('refuses %s as a fields refusal before addEntry runs (t/1869)', async (_name, refs) => {
    const add = vi.fn();
    const out = await applyRegistryAdd(glossary(entry()), transcript, [{ entryId: 'g-frontier-forum', kind: 'entity', fields: { entity_type: 'institution', external_refs: refs } }], deps({ add }));
    expect(add).not.toHaveBeenCalled();
    expect(out.refused).toEqual([expect.objectContaining({ entryId: 'g-frontier-forum', kind: 'entity', reason: 'fields', field: 'external_refs' })]);
    expect(audits).toHaveLength(0);
  });

  it('an entity add without external_refs sends none (t/1869)', async () => {
    const add = vi.fn(async () => ({ kind: 'entity' as const, id: 'ent-900', created: true }));
    await applyRegistryAdd(glossary(entry()), transcript, [{ entryId: 'g-frontier-forum', kind: 'entity', fields: { entity_type: 'institution' } }], deps({ add }));
    expect(add).toHaveBeenCalledWith('entity', t.paths, expect.objectContaining({ fields: { entity_type: 'institution' } }), expect.anything());
  });

  it('reads term, aliases and definition from the saved entry, not from the request', async () => {
    const add = vi.fn(async () => ({ kind: 'entity' as const, id: 'ent-900', created: true }));
    await applyRegistryAdd(glossary(entry({ term: 'Real Term', aliases: ['RT Alias'], definition: 'Real definition.' })), transcript, [{ entryId: 'g-frontier-forum', kind: 'entity', fields: { entity_type: 'person' }, term: 'Forged', definition: 'Forged.' } as never], deps({ add }));
    expect(add).toHaveBeenCalledWith('entity', t.paths, expect.objectContaining({ term: 'Real Term', aliases: ['RT Alias'], definition: 'Real definition.' }), expect.anything());
  });
});

describe('campOfEntry (t/1622)', () => {
  it('uses the speaker of first_turn, with the legacy names', () => {
    expect(campOfEntry(entry({ first_turn: 1 }), transcript)).toEqual({ camp: 'skeptic', fallback: false });
    expect(campOfEntry(entry({ first_turn: 0 }), [turn('opening', 'sentinel')])).toEqual({ camp: 'safetyist', fallback: false });
  });
  it('falls back to the first opening speaker, flagged, when a moderator or system turn introduced it or there is no first_turn', () => {
    expect(campOfEntry(entry({ first_turn: 2 }), transcript)).toEqual({ camp: 'safetyist', fallback: true });
    expect(campOfEntry(entry({ first_turn: undefined }), transcript)).toEqual({ camp: 'safetyist', fallback: true });
  });
  it('has no camp when nobody in the debate has one', () => {
    expect(campOfEntry(entry(), [turn('system', 'system')])).toEqual({ camp: undefined, fallback: true });
  });
});
