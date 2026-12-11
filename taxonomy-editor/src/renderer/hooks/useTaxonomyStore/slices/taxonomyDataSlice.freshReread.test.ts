// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2020 SAFETY: the pre-save re-read in reattachStrippedLogicalForms (t/3376) must see the file as it is NOW. With the web bridge's 5-minute shared
// read cache, a plain loadTaxonomyFile there could hand back a copy up to 5 minutes old; the slice asks for { fresh: true }, and the real cache then goes to the network.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeCountingTaxonomy, type CountingTaxonomy } from '../../../bridge/__tests__/taxonomyCacheHarness';

const h = vi.hoisted(() => ({
  api: {
    saveTaxonomyFile: vi.fn(), saveConflictFile: vi.fn(), saveEdges: vi.fn(), loadTaxonomyFile: vi.fn(), recountPolicyMembers: vi.fn(),
    syncCommit: vi.fn(), trackEvent: vi.fn(), updateNodeEmbeddings: vi.fn(),
  },
}));
vi.mock('@bridge', () => ({ api: h.api }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../../../utils/syncApi', () => ({ getSyncStatus: vi.fn(async () => ({ session_branch: 'sess', behind_by: 0 })) }));

const { createTaxonomyDataSlice } = await import('./taxonomyDataSlice');

function makeSlice(initial: S): S {
  const s: S = {};
  const set = (u: unknown) => { Object.assign(s, typeof u === 'function' ? (u as (x: S) => S)(s) : u); };
  const slice = createTaxonomyDataSlice(set as never, (() => s) as never, {} as never) as unknown as S;
  Object.assign(s, slice, initial);
  return s;
}
const pov = (name: string, prefix: string) => ({
  _schema_version: '1', _doc: 'doc', color_hex: '#112233', pov: name, last_modified: '2026-12-01',
  nodes: [{ id: `${prefix}-beliefs-001`, category: 'Beliefs', label: 'Label', description: 'A description.', parent_id: null, children: [], situation_refs: [] }],
});
const loaded = (): S => ({
  accelerationist: pov('accelerationist', 'acc'), safetyist: pov('safetyist', 'saf'), skeptic: pov('skeptic', 'skp'),
  situations: { _schema_version: '1', _doc: 'doc', last_modified: '2026-12-01', nodes: [] },
  conflicts: [], edgesFile: null, dirty: new Set(['accelerationist']), povTagsBaseline: {}, policyIdsBaseline: {}, situationsBaseline: {},
  policyRegistry: null, validationErrors: {}, saveError: null, staleBranchHint: null, embeddingsStale: false, staleEmbeddingNodeIds: [],
});

let tax: CountingTaxonomy;
beforeEach(() => {
  vi.clearAllMocks();
  tax = makeCountingTaxonomy();
  h.api.loadTaxonomyFile.mockImplementation((p: string, opts?: { fresh?: boolean }) => tax.loadTaxonomyFile(p, opts));
  h.api.saveTaxonomyFile.mockResolvedValue(undefined);
  h.api.recountPolicyMembers.mockResolvedValue({ updated: [] });
  h.api.syncCommit.mockResolvedValue({ commitSha: 'abc123', filesCommitted: 1 });
  h.api.updateNodeEmbeddings.mockResolvedValue({ staleNodeIds: [] });
});

describe('the pre-save re-read bypasses the read cache (t/2020)', () => {
  it('asks the bridge for { fresh: true }', async () => {
    const s = makeSlice(loaded());
    await s.save();
    expect(h.api.loadTaxonomyFile).toHaveBeenCalledWith('accelerationist', { fresh: true });
    expect(h.api.saveTaxonomyFile).toHaveBeenCalledWith('accelerationist', expect.objectContaining({ pov: 'accelerationist' }));
  });

  it('with a cached copy already there, the save still performs a GET for the re-read (not served from the cache)', async () => {
    await tax.loadTaxonomyFile('accelerationist'); // a Grounding panel read a minute ago
    expect(tax.gets('accelerationist')).toBe(1);
    const s = makeSlice(loaded());
    await s.save();
    expect(tax.gets('accelerationist')).toBe(2);
  });

  it('a plain cached read right after the save re-read is served by the refreshed cache (no third GET)', async () => {
    await tax.loadTaxonomyFile('accelerationist');
    const s = makeSlice(loaded());
    await s.save();
    await tax.loadTaxonomyFile('accelerationist');
    expect(tax.gets('accelerationist')).toBe(2);
  });
});
