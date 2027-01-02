// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** t/3983: a draft's text is matched whole, in pieces when long; any other topic reaches selection as before. */

vi.mock('../ipc/trustedHandle.js', () => import('./trustedPassThrough.js')); // t/995: handler-logic test; the real guard is tested centrally
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/index.js';

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...a: unknown[]) => unknown>(),
  recorded: [] as unknown[],
  inputs: [] as { params: { pieces?: string[] }; embed: (texts: string[]) => Promise<number[][]> }[],
  queried: [] as { text: string; options: unknown }[],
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
    buildPolicySourceIndexFor: stub, readPolicyRegistry: (): unknown => ({ policies: [] }),
    readAggregatedCruxes: stub, readLineageCategories: (): unknown => ({ mapping: {} }),
    readLineageEnrichments: stub, loadSyntheticCorpus: stub, loadSyntheticEmbeddings: (): null => null,
    updateSyntheticEmbeddings: stub,
    getDataRootPath: (): string => '/tmp', loadDataConfig: (): { taxonomy_dir: string } => ({ taxonomy_dir: 'x' }),
  };
});

vi.mock('../../server/storage/editMeta.js', () => ({ stampNodeAuthorship: (_old: unknown, next: unknown) => next }));
vi.mock('../embeddings.js', () => ({ ensureModelListed: vi.fn(), computeEmbeddings: vi.fn(async () => []), computeQueryEmbedding: vi.fn(async (text: string, options: unknown) => { h.queried.push({ text, options }); return []; }) }));
vi.mock('../../../../lib/embeddings/onnxEmbedding.js', () => ({ countTokens: vi.fn(async (text: string) => text.split(/\s+/).length), MAX_SEQ_LENGTH: 256 }));

vi.mock('../../../../lib/flight-recorder/index.js', () => ({
  getGlobalRecorder: () => ({ record: (entry: unknown) => { h.recorded.push(entry); } }),
}));

// Mocked so only what the handler passes in is under test, not real selection.
vi.mock('../../../../lib/debate/relevanceSelection.js', () => ({
  assembleNodeEmbeddings: vi.fn(async () => ({ nodeEmbeddings: {} })),
  selectRelevantTaxonomy: vi.fn(async (input: (typeof h.inputs)[number]) => { h.inputs.push(input); return { injectionManifest: {} }; }),
}));

// Imported AFTER the mocks so taxonomyHandlers binds the mocked deps.
import { registerTaxonomyHandlers } from '../ipc/taxonomyHandlers.js';
import { countTokens } from '../../../../lib/embeddings/onnxEmbedding.js';

function fetchRelevantNodes(payload: unknown): unknown {
  const fn = h.handlers.get('fetch-relevant-nodes');
  if (!fn) throw new Error('fetch-relevant-nodes not registered');
  return fn({}, payload);
}

beforeEach(() => {
  h.handlers.clear();
  h.inputs = [];
  h.queried = [];
  registerTaxonomyHandlers(BUILTIN_AI_CONTEXT);
});

const long = Array.from({ length: 60 }, (_, i) => `Sentence ${i} says the agency shall publish a report on every system.`).join(' ');
const asked = (more: object) => fetchRelevantNodes({ pov: 'accelerationist', topic: long, recentTranscript: '', localOnly: true, ...more });

describe('fetch-relevant-nodes IPC: a draft\'s text (t/3983)', () => {
  it('passes a long draft in pieces, embedded through the same local-only callback', async () => {
    await asked({ draftText: true });
    const { params, embed } = h.inputs[0];
    expect(params.pieces!.length).toBeGreaterThan(1);
    await embed(params.pieces!);
    expect(h.queried.map(q => q.text)).toEqual(params.pieces);
    for (const q of h.queried) expect(q.options).toEqual({ localOnly: true });
  });

  it('still cuts a long draft when the model files cannot load, and warns without the draft', async () => {
    vi.mocked(countTokens).mockRejectedValueOnce(new Error(long));
    await asked({ draftText: true });
    expect(h.inputs[0].params.pieces!.length).toBeGreaterThan(1);
    const warned = h.recorded.filter(e => (e as { message: string }).message.includes('could not count tokens'));
    expect(warned).toHaveLength(1);
    expect(JSON.stringify(warned)).not.toContain('Sentence');
  });

  it('passes no pieces for a topic', async () => {
    await asked({});
    expect(h.inputs[0].params.pieces).toBeUndefined();
  });
});
