// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/424: pool-sizing pass-through (minPerCategory, maxTotal) for the relevant-nodes handler.
 */

vi.mock('../ipc/trustedHandle.js', () => import('./trustedPassThrough.js')); // t/995: handler-logic test; the real guard is tested centrally
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/index.js';


const h = vi.hoisted(() => ({
  handlers: new Map<string, (...a: unknown[]) => unknown>(),
  selectCalls: [] as { minPerCategory?: number; maxTotal?: number }[],
  offered: [] as string[],
  policies: [] as { id: string; action: string; status?: string }[],
  recorded: [] as unknown[],
  selectResult: { injectionManifest: {} as Record<string, unknown> },
  embedOptions: [] as unknown[],
}));

vi.mock('electron', () => ({
  ipcMain: { handle: (ch: string, fn: (...a: unknown[]) => unknown) => { h.handlers.set(ch, fn); } },
  BrowserWindow: { getAllWindows: () => [] },
}));

vi.mock('../fileIO.js', () => {
  const stub = (): undefined => undefined;
  return {
    readTaxonomyFileFor: (): unknown => ({ nodes: [] }),
    writeTaxonomyFileFor: stub, readAllConflictFiles: stub, readConflictClusters: stub,
    writeConflictFile: stub, createConflictFile: stub, deleteConflictFile: stub,
    readEdgesFile: stub, writeEdgesFile: stub, getTaxonomyDirs: stub,
    getActiveTaxonomyDirName: stub, setActiveTaxonomyDir: stub, buildNodeSourceIndex: stub,
    buildPolicySourceIndexFor: stub, readPolicyRegistry: (): unknown => ({ policies: h.policies }),
    readAggregatedCruxes: stub, readLineageCategories: (): unknown => ({ mapping: {} }),
    readLineageEnrichments: stub, loadSyntheticCorpus: stub, loadSyntheticEmbeddings: (): null => null,
    updateSyntheticEmbeddings: stub,
    getDataRootPath: (): string => '/tmp', loadDataConfig: (): { taxonomy_dir: string } => ({ taxonomy_dir: 'x' }),
  };
});

vi.mock('../../server/storage/editMeta.js', () => ({ stampNodeAuthorship: (_old: unknown, next: unknown) => next }));
vi.mock('../embeddings.js', () => ({
  ensureModelListed: vi.fn(),
  computeEmbeddings: vi.fn(async (_texts: string[], _ids?: string[], options?: unknown) => { h.embedOptions.push(options); return []; }),
  computeQueryEmbedding: vi.fn(async (_text: string, options?: unknown) => { h.embedOptions.push(options); return []; }),
}));

vi.mock('../../../../lib/flight-recorder/index.js', () => ({
  getGlobalRecorder: () => ({ record: (entry: unknown) => { h.recorded.push(entry); } }),
}));

// Mocked so only the handler's label_dedup → WARN routing is under test, not real selection.
vi.mock('../../../../lib/debate/relevanceSelection.js', () => ({
  assembleNodeEmbeddings: vi.fn(async (_pov, _povNodes, _sitNodes, embed: (texts: string[]) => Promise<unknown>) => { await embed(['a node']); return { nodeEmbeddings: {} }; }),
  selectRelevantTaxonomy: vi.fn(async (args: { params: { minPerCategory?: number; maxTotal?: number }; policyRegistry?: { id: string }[]; embed: (texts: string[]) => Promise<unknown> }) => { await args.embed(['the topic']); h.offered = (args.policyRegistry ?? []).map((p) => p.id); h.selectCalls.push({ minPerCategory: args.params.minPerCategory, maxTotal: args.params.maxTotal }); return h.selectResult; }),
}));

// Imported AFTER the mocks so taxonomyHandlers binds the mocked deps.
import { registerTaxonomyHandlers } from '../ipc/taxonomyHandlers.js';

function fetchRelevantNodes(payload: unknown): unknown {
  const fn = h.handlers.get('fetch-relevant-nodes');
  if (!fn) throw new Error('fetch-relevant-nodes not registered');
  return fn({}, payload);
}

beforeEach(() => {
  h.handlers.clear();
  h.recorded = [];
  h.selectResult = { injectionManifest: {} };
  registerTaxonomyHandlers(BUILTIN_AI_CONTEXT);
});


describe('fetch-relevant-nodes IPC: pool sizing (t/424)', () => {
  beforeEach(() => {
    h.handlers.clear();
    h.recorded = [];
    h.selectResult = { injectionManifest: {} };
    h.selectCalls.length = 0;
    registerTaxonomyHandlers(BUILTIN_AI_CONTEXT);
  });

  it('debate callers (no pool fields) reach the lib with undefined, so the defaults (3 / 35) still apply', async () => {
    await fetchRelevantNodes({ pov: 'accelerationist', topic: 't', recentTranscript: 'r' });
    expect(h.selectCalls).toHaveLength(1);
    expect(h.selectCalls[0].minPerCategory).toBeUndefined();
    expect(h.selectCalls[0].maxTotal).toBeUndefined();
  });

  it('a merged policy is not offered for selection (t/3252)', async () => {
    h.policies = [{ id: 'pol-001', action: 'a' }, { id: 'pol-002', action: 'b', status: 'merged' }];
    await fetchRelevantNodes({ pov: 'accelerationist', topic: 't', recentTranscript: 'r' });
    expect(h.offered).toEqual(['pol-001']);
    h.policies = [];
  });

  it('chat can request the full pool: minPerCategory and maxTotal reach the lib', async () => {
    await fetchRelevantNodes({ pov: 'accelerationist', topic: 't', recentTranscript: 'r', minPerCategory: 10, maxTotal: 500 });
    expect(h.selectCalls[0].minPerCategory).toBe(10);
    expect(h.selectCalls[0].maxTotal).toBe(500);
  });

  it('refuses a non-positive or non-integer pool size before any selection runs', async () => {
    await expect(fetchRelevantNodes({ pov: 'accelerationist', topic: 't', recentTranscript: 'r', maxTotal: 0 })).rejects.toThrow(/Invalid maxTotal/);
    await expect(fetchRelevantNodes({ pov: 'accelerationist', topic: 't', recentTranscript: 'r', minPerCategory: 2.5 })).rejects.toThrow(/Invalid minPerCategory/);
    await expect(fetchRelevantNodes({ pov: 'accelerationist', topic: 't', recentTranscript: 'r', minPerCategory: 11 })).rejects.toThrow(/Invalid minPerCategory/);
    await expect(fetchRelevantNodes({ pov: 'accelerationist', topic: 't', recentTranscript: 'r', maxTotal: 501 })).rejects.toThrow(/Invalid maxTotal/);
    expect(h.selectCalls).toHaveLength(0);
  });

  it('localOnly reaches both embedding calls; without it they are told false (t/3817)', async () => {
    h.embedOptions.length = 0;
    await fetchRelevantNodes({ pov: 'accelerationist', topic: 't', recentTranscript: '', localOnly: true });
    expect(h.embedOptions).toEqual([{ localOnly: true }, { localOnly: true }]);
    h.embedOptions.length = 0;
    await fetchRelevantNodes({ pov: 'accelerationist', topic: 't', recentTranscript: '' });
    expect(h.embedOptions).toEqual([{ localOnly: false }, { localOnly: false }]);
  });
});
