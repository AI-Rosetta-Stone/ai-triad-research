// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1970 S2a (TL condition 4b, t/1970#24; PA p/494#71): the two store-side FIRST loads work with the document-topic binding and the REAL taxonomy store (the existing tests of
// these callers mock the taxonomy store, so they cannot see the action). Neither caller has a topic to hand `loadAll`: the action reads the bound document topic itself.
//   1. the chat store's ensure-and-retry: `waitForTaxonomy()` starts a load when none is running and resolves when the parts are loaded
//      (useChatStore.ts `waitForTaxonomy`; 'Send again' after a failed load calls it again).
//   2. the debate store's `createPovNodeWithRetry` (debateReflectionSlice.ts): `taxStore.loadAll(true)` when the POV file is not resident, then `createPovNode` again.
//      That helper is private to its slice, so this pins the two real store calls it makes, in order, on a store that has loaded nothing.
// (The mocked-store tests of the same callers: reflectionSliceCharacterization.test.ts 'the add path: when the pov file is absent it loadAlls once and retries createPovNode'.)

import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  api: {
    loadTaxonomyFileForEdit: vi.fn(), loadPolicyRegistry: vi.fn(), loadConflictFiles: vi.fn(), loadConflictClusters: vi.fn(), loadAggregatedCruxes: vi.fn(),
    checkAnonymousSession: vi.fn().mockResolvedValue(false), trackEvent: vi.fn(),
  },
}));
vi.mock('@bridge', () => ({ api: h.api }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: () => {} }) }));
vi.mock('../data/lineageCategories', () => ({ loadLineageCategoriesData: vi.fn() }));
vi.mock('../data/lineageLookup', () => ({ loadLineageInfoData: vi.fn() }));

import { documentTopic } from '../topic/documentTopic';
import { useTaxonomyStore } from './useTaxonomyStore';
import { waitForTaxonomy } from './useChatStore';

const povFile = (pov: string, id: string) => ({ pov, nodes: [{ id, category: 'Beliefs', label: id, description: 'd', parent_id: null, children: [], situation_refs: [] }] });

function resetStore(): void {
  useTaxonomyStore.setState({ accelerationist: null, safetyist: null, skeptic: null, situations: null, policyRegistry: null, loading: false, loadError: null } as never);
}

beforeEach(() => {
  vi.clearAllMocks();
  resetStore();
  h.api.loadTaxonomyFileForEdit.mockImplementation(async (name: string) => (name === 'situations' ? { nodes: [{ id: 'sit-001', label: 'S', description: 'd' }] } : povFile(name, `${name.slice(0, 3)}-beliefs-001`)));
  h.api.loadPolicyRegistry.mockResolvedValue({ policies: [] });
  h.api.loadConflictFiles.mockResolvedValue([]);
  h.api.loadConflictClusters.mockResolvedValue(null);
  h.api.loadAggregatedCruxes.mockResolvedValue(null);
});

describe('the store-side first loads under the document topic binding (t/1970 S2a, TL condition 4b)', () => {
  it('the test environment stands for the entry point: the built-in topic is bound', () => {
    expect(documentTopic().campKeys).toEqual(['accelerationist', 'safetyist', 'skeptic']);
  });

  it('chat: waitForTaxonomy() on an empty store starts the load itself and resolves once every part is loaded', async () => {
    await expect(waitForTaxonomy(5_000)).resolves.toBeUndefined();
    expect(h.api.loadTaxonomyFileForEdit.mock.calls.map(c => c[0])).toEqual(['accelerationist', 'safetyist', 'skeptic', 'situations']);
    const s = useTaxonomyStore.getState();
    expect(s.accelerationist && s.safetyist && s.skeptic && s.situations && s.policyRegistry).toBeTruthy();
  });

  it('chat: after a failed load, asking again (Send again) starts a fresh load and succeeds', async () => {
    h.api.loadTaxonomyFileForEdit.mockRejectedValueOnce(new Error('offline'));
    await expect(waitForTaxonomy(5_000)).rejects.toBeTruthy();
    expect(useTaxonomyStore.getState().loadError).toBeTruthy();
    await expect(waitForTaxonomy(5_000)).resolves.toBeUndefined();
    expect(useTaxonomyStore.getState().safetyist).not.toBeNull();
  });

  it('debate: with no POV file resident, createPovNode answers nothing, loadAll(true) fills the store, and the retried createPovNode returns an id', async () => {
    const tax = useTaxonomyStore.getState();
    expect(tax.createPovNode('safetyist', 'Beliefs' as never)).toBeFalsy(); // not resident: the helper's first attempt
    await tax.loadAll(true); // the helper's retry, called from a store with no topic in reach
    const id = useTaxonomyStore.getState().createPovNode('safetyist', 'Beliefs' as never);
    expect(id).toMatch(/^saf-beliefs-/);
  });
});
