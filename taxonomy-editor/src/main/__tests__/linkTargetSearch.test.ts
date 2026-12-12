// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1622: the desktop link-target search over Shared Lib's real file-backed sources on a throwaway data root,
// including the NIST case from t/1616: "National Institute of Standards and Technology" (aka NIST) finds org-014.

import crypto from 'crypto';
import fs from 'fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { clearGlobalRecorder, setGlobalRecorder, type FlightRecorder } from '../../../../lib/flight-recorder/index.js';
import { makeDataRoot, type TestRoot } from '../../../../lib/linkTargets/__fixtures__/dataRoot.js';
import { checkSearchRequest, preselectOf, runLinkTargetSearch, type LinkSearchDeps } from '../linkTargetSearch.js';
import { linkSources } from '../linkRegistries.js';

let t: TestRoot;
const record = vi.fn();
const digest = (b: Uint8Array) => crypto.createHash('sha256').update(b).digest('hex');
const deps = (over: Partial<LinkSearchDeps> = {}): LinkSearchDeps => ({
  sources: linkSources({ taxonomyDir: t.taxonomyDir, dictionaryDir: t.dictionaryDir }),
  embeddings: { vectors: {}, _src_hashes: {} }, embedQuery: async () => [1, 0, 0], digest, nonEntityLinks: true, ...over,
});
const groupOf = (r: Awaited<ReturnType<typeof runLinkTargetSearch>>, kind: string) => r.groups.find((g) => g.kind === kind)!;

beforeEach(() => { t = makeDataRoot(); record.mockReset(); setGlobalRecorder({ record } as unknown as FlightRecorder); });
afterEach(() => { t.cleanup(); clearGlobalRecorder(); });
const warned = () => record.mock.calls.filter(([e]) => e.level === 'warn').map(([e]) => e.message as string);

describe('runLinkTargetSearch (t/1622)', () => {
  it('NIST: the term with its acronym alias finds org-014 under organizations and preselects it', async () => {
    const r = await runLinkTargetSearch({ term: 'National Institute of Standards and Technology', aliases: ['NIST'] }, deps());
    const orgs = groupOf(r, 'organization');
    expect('rows' in orgs && orgs.rows[0]).toMatchObject({ id: 'org-014', matchReason: 'exact' });
    expect(r.preselect).toEqual({ kind: 'organization', id: 'org-014' });
    expect(r.groups.map((g) => g.kind)).toEqual(['entity', 'organization', 'vocabulary', 'lineage']);
  });

  it('searching only the acronym finds it too', async () => {
    const r = await runLinkTargetSearch({ term: 'NIST' }, deps());
    expect(r.preselect).toEqual({ kind: 'organization', id: 'org-014' });
  });

  it('an alias hit on an entity is found (Apollo Program is an alias of ent-001)', async () => {
    const r = await runLinkTargetSearch({ term: 'Apollo Program' }, deps());
    expect(r.preselect).toEqual({ kind: 'entity', id: 'ent-001' });
  });

  it('two exact/alias hits across registries leave the choice to the admin: no preselect', async () => {
    const orgs = JSON.parse(t.read(t.paths.organizationsFile));
    orgs.organizations.push({ ...orgs.organizations[0], id: 'org-099', name: 'Apollo Project', short_name: 'AP' });
    fs.writeFileSync(t.paths.organizationsFile, JSON.stringify(orgs));
    const r = await runLinkTargetSearch({ term: 'Apollo Project' }, deps());
    expect(r.preselect).toBeUndefined();
    expect(preselectOf(r.groups)).toBeUndefined();
  });

  it('a registry that cannot be read is a per-group error; the others still answer', async () => {
    fs.writeFileSync(t.paths.organizationsFile, '{ not json');
    const r = await runLinkTargetSearch({ term: 'Apollo Project' }, deps());
    expect(groupOf(r, 'organization')).toMatchObject({ kind: 'organization', error: expect.any(String) });
    expect(groupOf(r, 'entity')).toHaveProperty('rows');
    expect(r.preselect).toEqual({ kind: 'entity', id: 'ent-001' });
  });

  it('never lists a proposed or merged entity', async () => {
    const r = await runLinkTargetSearch({ term: 'Pending Thing' }, deps());
    const ents = groupOf(r, 'entity');
    expect('rows' in ents && ents.rows.map((x) => x.id)).not.toContain('ent-002');
    const merged = await runLinkTargetSearch({ term: 'Old Name' }, deps());
    const m = groupOf(merged, 'entity');
    expect('rows' in m && m.rows.map((x) => x.id)).not.toContain('ent-003');
  });

  it('falls back to name/alias/overlap with a WARN when entity_embeddings.json is missing, and does not embed', async () => {
    const embedQuery = vi.fn(async () => [1]);
    const r = await runLinkTargetSearch({ term: 'NIST' }, deps({ embeddings: null, embedQuery }));
    expect(r.preselect).toEqual({ kind: 'organization', id: 'org-014' });
    expect(embedQuery).not.toHaveBeenCalled();
    expect(warned()).toEqual([expect.stringContaining('entity_embeddings.json')]);
  });

  it('falls back with a WARN naming the cause when the query embedding fails', async () => {
    const r = await runLinkTargetSearch({ term: 'NIST' }, deps({ embedQuery: async () => { throw new Error('model not loaded'); } }));
    expect(r.preselect).toEqual({ kind: 'organization', id: 'org-014' });
    expect(warned()).toEqual(['query embedding failed; entities are matched by name, alias and token overlap only']);
    expect(JSON.stringify(record.mock.calls[0][0].error)).toContain('model not loaded');
  });

  it('honours the limit', async () => {
    const r = await runLinkTargetSearch({ term: 'Project Thing Name', limit: 1 }, deps());
    for (const g of r.groups) if ('rows' in g) expect(g.rows.length).toBeLessThanOrEqual(1);
  });
});

describe('checkSearchRequest (t/1622)', () => {
  it.each([
    ['a non-object', null, /must be an object/],
    ['a missing term', {}, /term must be/],
    ['a blank term', { term: '   ' }, /term must be/],
    ['an over-long term', { term: 'x'.repeat(81) }, /term must be/],
    ['aliases that are not an array', { term: 'x', aliases: 'NIST' }, /aliases must be an array/],
    ['too many aliases', { term: 'x', aliases: Array.from({ length: 11 }, (_, i) => `a${i}`) }, /at most 10/],
    ['a blank alias', { term: 'x', aliases: [' '] }, /each alias/],
    ['a non-string alias', { term: 'x', aliases: [1] }, /each alias/],
    ['limit 0', { term: 'x', limit: 0 }, /limit must be/],
    ['limit 11', { term: 'x', limit: 11 }, /limit must be/],
    ['a fractional limit', { term: 'x', limit: 1.5 }, /limit must be/],
  ])('refuses %s before reading any registry', async (_n, req, message) => {
    const sources = { entity: vi.fn(() => []), organization: vi.fn(() => []), vocabulary: vi.fn(() => []), lineage: vi.fn(() => []) };
    await expect(runLinkTargetSearch(req, deps({ sources }))).rejects.toThrow(message);
    for (const s of Object.values(sources)) expect(s).not.toHaveBeenCalled();
    expect(() => checkSearchRequest(req)).toThrow(message);
  });

  it('trims the term and aliases and defaults the limit to 5', () => {
    expect(checkSearchRequest({ term: ' NIST ', aliases: [' National Institute '] })).toEqual({ term: 'NIST', aliases: ['National Institute'], limit: 5 });
  });
});
