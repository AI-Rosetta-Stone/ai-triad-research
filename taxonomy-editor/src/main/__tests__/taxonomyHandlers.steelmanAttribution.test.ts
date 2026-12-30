// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3062 (t/3044): compute-attribution offers the steelmanned camp's live nodes too, so a claim with steelman_of links there. The
// attribution and embedding-assembly libs are real; only the taxonomy files and the embedder are faked.

vi.mock('../ipc/trustedHandle.js', () => import('./trustedPassThrough.js'));
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/index.js';

const h = vi.hoisted(() => ({ handlers: new Map<string, (...a: unknown[]) => unknown>(), reads: [] as string[] }));
const NODES: Record<string, unknown[]> = {
  accelerationist: [{ id: 'acc-desires-001', label: 'own', description: 'd' }],
  skeptic: [{ id: 'skp-desires-001', label: 'other', description: 'd' }, { id: 'skp-desires-002', label: 'old', description: 'd', superseded_by: 'skp-desires-001' }],
  situations: [],
};

vi.mock('electron', () => ({ ipcMain: { handle: (ch: string, fn: (...a: unknown[]) => unknown) => { h.handlers.set(ch, fn); } }, BrowserWindow: { getAllWindows: () => [] } }));
vi.mock('../fileIO.js', () => {
  const stub = (): undefined => undefined;
  return {
    readTaxonomyFileFor: (_ctx: unknown, pov: string): unknown => { h.reads.push(pov); return { nodes: NODES[pov] }; },
    loadSyntheticEmbeddings: (): null => null,
    writeTaxonomyFileFor: stub, readAllConflictFiles: stub, readConflictClusters: stub, writeConflictFile: stub, createConflictFile: stub,
    deleteConflictFile: stub, readEdgesFile: stub, writeEdgesFile: stub, getTaxonomyDirs: stub, getActiveTaxonomyDirName: stub,
    setActiveTaxonomyDir: stub, buildNodeSourceIndex: stub, buildPolicySourceIndexFor: stub, readPolicyRegistry: stub, readAggregatedCruxes: stub,
    readLineageCategories: stub, readLineageEnrichments: stub, loadSyntheticCorpus: stub, updateSyntheticEmbeddings: stub,
    getDataRootPath: (): string => '/tmp', loadDataConfig: (): { taxonomy_dir: string } => ({ taxonomy_dir: 'x' }),
  };
});
// Every node embeds to the same vector, so the claim (the same vector) attributes to whichever camp it is offered.
vi.mock('../embeddings.js', () => ({ ensureModelListed: vi.fn(), computeEmbeddings: vi.fn(async (texts: string[]) => texts.map(() => [1, 0])), computeQueryEmbedding: vi.fn(async () => [1, 0]) }));

import { registerTaxonomyHandlers } from '../ipc/taxonomyHandlers.js';

type Answer = { attributions: Record<string, { primary_ref: string }> };
const attribute = async (claims: unknown[]): Promise<Answer> => await h.handlers.get('compute-attribution')!({}, { pov: 'accelerationist', claims }) as Answer;
const claim = (id: string, steelman_of?: string) => ({ id, embedding: [1, 0], ...(steelman_of ? { steelman_of } : {}) });

beforeEach(() => { h.handlers.clear(); h.reads = []; registerTaxonomyHandlers(BUILTIN_AI_CONTEXT); });

describe('compute-attribution with steelman_of (t/3062)', () => {
  it('links a steelman claim to the restated camp and the others to the speaker’s own', async () => {
    const out = await attribute([claim('c1', 'skeptic'), claim('c2')]);
    expect(out.attributions.c1.primary_ref).toBe('skp-desires-001');
    expect(out.attributions.c2.primary_ref).toBe('acc-desires-001');
  });

  it('reads only the speaker’s camp when no claim steelmans another', async () => {
    await attribute([claim('c1'), claim('c2', 'accelerationist')]);
    expect(h.reads).toEqual(['accelerationist', 'situations']);
  });

  it('refuses a steelman_of that is not a camp of the topic', async () => {
    await expect(attribute([claim('c1', 'nobody')])).rejects.toThrow('Invalid steelman_of');
  });
});
