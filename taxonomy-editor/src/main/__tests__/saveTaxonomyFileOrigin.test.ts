// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3207 (Tech Lead, t/3148#4): a node's `origin` records how it was first drafted and is written once. Saving through
// `save-taxonomy-file` keeps it, on a POV node and a situation, edited or not, including a value this build doesn't know.
// The real authorship stamp runs; only the file read and write are faked.

vi.mock('../ipc/trustedHandle.js', () => import('./trustedPassThrough.js')); // t/995: handler-logic test; the real guard is tested centrally
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/index.js';

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...a: unknown[]) => unknown>(),
  onDisk: undefined as unknown,
  written: undefined as unknown,
}));

vi.mock('electron', () => ({
  ipcMain: { handle: (ch: string, fn: (...a: unknown[]) => unknown) => { h.handlers.set(ch, fn); } },
  BrowserWindow: { getAllWindows: () => [] },
}));

vi.mock('../fileIO.js', () => {
  const stub = (): undefined => undefined;
  return {
    readTaxonomyFileFor: (): unknown => h.onDisk,
    writeTaxonomyFileFor: (_ctx: unknown, _pov: string, data: unknown): void => { h.written = JSON.parse(JSON.stringify(data)); },
    readAllConflictFiles: stub, readConflictClusters: stub, writeConflictFile: stub, createConflictFile: stub,
    deleteConflictFile: stub, readEdgesFile: stub, writeEdgesFile: stub, getTaxonomyDirs: stub, getActiveTaxonomyDirName: stub,
    setActiveTaxonomyDir: stub, buildNodeSourceIndex: stub, buildPolicySourceIndexFor: stub, readPolicyRegistry: stub,
    readAggregatedCruxes: stub, readLineageCategories: stub, readLineageEnrichments: stub, loadSyntheticCorpus: stub,
    loadSyntheticEmbeddings: stub, updateSyntheticEmbeddings: stub,
    getDataRootPath: (): string => '/tmp', loadDataConfig: (): { taxonomy_dir: string } => ({ taxonomy_dir: 'x' }),
  };
});
vi.mock('../embeddings.js', () => ({ ensureModelListed: vi.fn(), computeEmbeddings: vi.fn(), computeQueryEmbedding: vi.fn() }));

import { registerTaxonomyHandlers } from '../ipc/taxonomyHandlers.js';

type Node = Record<string, unknown> & { id: string; origin?: string };

const bdi = { belief: 'b', desire: 'd', intention: 'i', summary: 's' };
const povNode = (id: string, origin: string, label = id): Node => ({ id, label, description: '', origin });
const situation = (id: string, origin: string, label = id): Node =>
  ({ id, label, description: '', origin, linked_nodes: [], conflict_ids: [], interpretations: { accelerationist: bdi, safetyist: bdi, skeptic: bdi } });

const origins = (): (string | undefined)[] => (h.written as { nodes: Node[] }).nodes.map((n) => n.origin);
const save = (pov: string, data: unknown) => h.handlers.get('save-taxonomy-file')!({ sender: {} }, pov, data);

beforeEach(() => {
  h.handlers.clear();
  h.written = undefined;
  registerTaxonomyHandlers(BUILTIN_AI_CONTEXT);
});

describe.each([
  ['safetyist', povNode, 'saf-beliefs-001', 'saf-beliefs-002'],
  ['situations', situation, 'sit-001', 'sit-002'],
] as const)('save-taxonomy-file keeps origin: %s', (pov, make, first, second) => {
  it('on a node that was edited and one that was not, with a value this build does not know', () => {
    h.onDisk = { nodes: [make(first, 'seed'), make(second, 'something-newer')] };
    save(pov, { nodes: [make(first, 'seed', 'edited'), make(second, 'something-newer')] });
    expect(origins()).toEqual(['seed', 'something-newer']);
    expect((h.written as { nodes: Node[] }).nodes[0]).toHaveProperty('_edit_meta'); // the edited node went through the stamp
  });

  it('on a new node', () => {
    h.onDisk = { nodes: [] };
    save(pov, { nodes: [make(first, 'person')] });
    expect(origins()).toEqual(['person']);
  });
});
