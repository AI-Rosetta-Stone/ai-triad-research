// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2771: the per-camp record reader and writer (ADR-0005 section 7) in both forms, with and without a compat entry; the Tech Lead's two additions (t/2743#3):
// the manifest check refuses a compat entry naming a camp the manifest does not declare, and the helper has one test per form and one with both present.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BUILTIN_AI_CONTEXT, createPageTopicContext, createTopicContext, parseTopicManifest, parseTopicManifestResult, readCampRecord, toPublicTopic, writeCampRecord } from './browser.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const packA = (): unknown => JSON.parse(readFileSync(path.join(HERE, '__fixtures__', 'two-pack', 'pack-a', 'topic.json'), 'utf8'));
const ai = BUILTIN_AI_CONTEXT;
const fixture = createTopicContext(parseTopicManifest(packA(), 'pack-a'), { packRoot: 'a' }); // builder, steward, witness: no compat entry

describe('with the AI compat entry (listed names)', () => {
  it('reads each record from the listed names', () => {
    const summary = { 'Accelerationist Interpretation': 'a', 'Safetyist Interpretation': 's', 'Skeptic Interpretation': 'k', other: 1 };
    expect(readCampRecord(ai, 'summary.unmapped_concept', summary)).toMatchObject({ form: 'listed', values: { accelerationist: 'a', safetyist: 's', skeptic: 'k' }, bothForms: false });
    expect(readCampRecord(ai, 'node.steelman_vulnerability', { from_accelerationist: 'x', from_skeptic: 'z' }).values).toEqual({ accelerationist: 'x', skeptic: 'z' });
    expect(readCampRecord(ai, 'organization.pov_alignment_derived', { acc: 1, saf: 2, skp: 3, provenance: { p: 1 } }).values).toEqual({ accelerationist: 1, safetyist: 2, skeptic: 3 });
  });
  it('falls back to the camp map when none of the listed names is present', () => {
    const r = readCampRecord(ai, 'summary.unmapped_concept', { interpretations: { accelerationist: 'a' } });
    expect(r).toMatchObject({ form: 'camp-map', values: { accelerationist: 'a' }, bothForms: false });
  });
  it('a record carrying both forms is read from the listed names and reported', () => {
    const r = readCampRecord(ai, 'summary.unmapped_concept', { 'Accelerationist Interpretation': 'listed', interpretations: { accelerationist: 'map' } });
    expect(r).toMatchObject({ form: 'listed', values: { accelerationist: 'listed' }, bothForms: true });
    const node = readCampRecord(ai, 'node.steelman_vulnerability', { from_safetyist: 'listed', safetyist: 'map' });
    expect(node).toMatchObject({ form: 'listed', values: { safetyist: 'listed' }, bothForms: true });
  });
  it('writes the listed names and keeps every other field', () => {
    const out = writeCampRecord(ai, 'organization.pov_alignment_derived', { provenance: { p: 1 }, acc: 'old' }, { accelerationist: 'new', skeptic: 'k' });
    expect(out).toEqual({ provenance: { p: 1 }, acc: 'new', skp: 'k' });
  });
});

describe('without an entry (the camp map)', () => {
  it('reads and writes each record in its camp-map form', () => {
    expect(fixture.compatNames('summary.unmapped_concept')).toBeUndefined();
    expect(readCampRecord(fixture, 'summary.unmapped_concept', { interpretations: { builder: 'b', steward: 's' } })).toMatchObject({ form: 'camp-map', values: { builder: 'b', steward: 's' } });
    expect(readCampRecord(fixture, 'node.steelman_vulnerability', { builder: 'b' }).values).toEqual({ builder: 'b' });
    expect(readCampRecord(fixture, 'organization.pov_alignment_derived', { camps: { witness: 'w' }, provenance: {} }).values).toEqual({ witness: 'w' });
    expect(writeCampRecord(fixture, 'summary.unmapped_concept', { id: 1 }, { builder: 'b' })).toEqual({ id: 1, interpretations: { builder: 'b' } });
    expect(writeCampRecord(fixture, 'node.steelman_vulnerability', {}, { steward: 's' })).toEqual({ steward: 's' });
    expect(writeCampRecord(fixture, 'organization.pov_alignment_derived', { provenance: { p: 1 } }, { witness: 'w' })).toEqual({ provenance: { p: 1 }, camps: { witness: 'w' } });
  });
  it('a field that looks like another pack\'s stored name is not read, and an undeclared camp-map key is reported', () => {
    expect(readCampRecord(fixture, 'organization.pov_alignment_derived', { acc: 1, camps: { ghost: 'x', builder: 'b' } })).toMatchObject({ values: { builder: 'b' }, ignoredKeys: ['ghost'] });
    expect(readCampRecord(fixture, 'summary.unmapped_concept', { 'Accelerationist Interpretation': 'a' }).form).toBe('none');
  });
  it('does not mutate the record it is given, and a non-object reads as none', () => {
    const rec = { interpretations: { builder: 'b' } };
    writeCampRecord(fixture, 'summary.unmapped_concept', rec, { builder: 'changed' });
    expect(rec).toEqual({ interpretations: { builder: 'b' } });
    expect(readCampRecord(fixture, 'node.steelman_vulnerability', 'free text')).toMatchObject({ form: 'none', values: {} });
  });
});

describe('the manifest check and the page context', () => {
  it('the check refuses a compat entry naming a camp the manifest does not declare (Tech Lead, t/2743#3)', () => {
    const m = packA() as Record<string, unknown>;
    m.compat = { campFields: { 'node.steelman_vulnerability': { builder: 'a', steward: 'b', witness: 'c', ghost: 'd' } } };
    const r = parseTopicManifestResult(m);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues[0]).toMatchObject({ code: 'schema_invalid', path: 'compat.campFields.node.steelman_vulnerability.ghost' });
  });
  it('the compat entry and the palette slots reach the page through the public form, and the page context reads records the same way', () => {
    const form = toPublicTopic(ai);
    expect(form.compat?.campFields['summary.unmapped_concept']?.skeptic).toBe('Skeptic Interpretation');
    expect(form.camps.map((c) => c.slot)).toEqual(['orange', 'blue', 'purple']);
    const page = createPageTopicContext('ai-policy', form);
    expect(page.camps.map((c) => c.slot)).toEqual(['orange', 'blue', 'purple']);
    expect(readCampRecord(page, 'node.steelman_vulnerability', { from_safetyist: 'x' }).values).toEqual({ safetyist: 'x' });
  });
  it('a pack without slots has none on its camps, and its public form carries none: a screen takes the position and warns (Design t/2745 rule 4)', () => {
    expect(fixture.camps.every((c) => c.slot === undefined)).toBe(true);
    expect(toPublicTopic(fixture).camps.every((c) => c.slot === undefined)).toBe(true);
    expect(createPageTopicContext('tidal-power', toPublicTopic(fixture)).camps.every((c) => c.slot === undefined)).toBe(true);
  });
});
