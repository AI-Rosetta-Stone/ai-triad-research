// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/4432 (t/4424 audit): `fetch-relevant-nodes` and `compute-attribution` read raw POV files
 * and must exclude superseded nodes before offering them as new-selection/attribution
 * candidates (SO C1, t/4355) — the same rule `lib/debate/taxonomyLoader.ts`'s `loadTaxonomy`
 * already applies elsewhere. Mirrors fetchRelevantNodesDoctrinalBoundaries.test.ts's scaffold:
 * only the file-read side of taxonomyHandlers.ts is faked; the real `selectablePovNodes`
 * filter (lib/debate/supersession.js) is NOT mocked, since that's exactly what's under test.
 */

vi.mock('../ipc/trustedHandle.js', () => import('./trustedPassThrough.js')); // t/995: handler-logic test; the real guard is tested centrally
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BUILTIN_AI_CONTEXT, BUILTIN_AI_MANIFEST, createTopicContext, type TopicManifest } from '../../../../lib/topic/index.js';

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...a: unknown[]) => unknown>(),
  povFileNodes: [] as unknown[],
  reads: [] as { ctx: unknown; pov: string }[],
  embeddingsCtx: [] as unknown[],
  writes: [] as { ctx: unknown; pov: string; data: unknown }[],
  lastSelectArgs: undefined as { povNodes?: { id: string }[] } | undefined,
  lastAssembleArgs: undefined as { pov?: string; povNodes?: { id: string }[] } | undefined,
}));

vi.mock('electron', () => ({
  ipcMain: { handle: (ch: string, fn: (...a: unknown[]) => unknown) => { h.handlers.set(ch, fn); } },
  BrowserWindow: { getAllWindows: () => [] },
}));

vi.mock('../fileIO.js', () => {
  const stub = (): undefined => undefined;
  return {
    readTaxonomyFileFor: (ctx: unknown, pov: string): unknown => { h.reads.push({ ctx, pov }); return pov === 'situations' ? { nodes: [] } : { nodes: h.povFileNodes }; },
    writeTaxonomyFileFor: (ctx: unknown, pov: string, data: unknown): void => { h.writes.push({ ctx, pov, data }); }, readAllConflictFiles: stub, readConflictClusters: stub,
    writeConflictFile: stub, createConflictFile: stub, deleteConflictFile: stub,
    readEdgesFile: stub, writeEdgesFile: stub, getTaxonomyDirs: stub,
    getActiveTaxonomyDirName: stub, setActiveTaxonomyDir: stub, buildNodeSourceIndex: stub,
    buildPolicySourceIndexFor: stub, readPolicyRegistry: (): unknown => ({ policies: [] }),
    readAggregatedCruxes: stub, readLineageCategories: (): unknown => ({ mapping: {} }),
    readLineageEnrichments: stub, loadSyntheticCorpus: stub, loadSyntheticEmbeddings: (ctx: unknown): null => { h.embeddingsCtx.push(ctx); return null; },
    updateSyntheticEmbeddings: stub,
    getDataRootPath: (): string => '/tmp', loadDataConfig: (): { taxonomy_dir: string } => ({ taxonomy_dir: 'x' }),
  };
});

vi.mock('../../server/storage/editMeta.js', () => ({ stampNodeAuthorship: (_old: unknown, next: unknown) => next }));
vi.mock('../embeddings.js', () => ({ ensureModelListed: vi.fn(), computeEmbeddings: vi.fn(async () => []), computeQueryEmbedding: vi.fn(async () => []) }));

// Spies capturing exactly what reaches the real selection/attribution libs — the handler's own
// embedding/scoring logic doesn't run. selectablePovNodes (lib/debate/supersession.js) is real.
vi.mock('../../../../lib/debate/relevanceSelection.js', () => ({
  assembleNodeEmbeddings: vi.fn((pov: string, povNodes: { id: string }[]) => {
    h.lastAssembleArgs = { pov, povNodes };
    return { nodeEmbeddings: {} };
  }),
  selectRelevantTaxonomy: vi.fn((args: { povNodes?: { id: string }[] }) => {
    h.lastSelectArgs = args;
    return { selectedNodes: [], injectionManifest: {} };
  }),
}));

vi.mock('../../../../lib/debate/argumentNetwork/attribution.js', () => ({
  computeClaimTaxonomyAttribution: vi.fn(() => ({ attributions: [] })),
}));

// Imported AFTER the mocks so taxonomyHandlers binds the mocked deps.
import { registerTaxonomyHandlers } from '../ipc/taxonomyHandlers.js';
import { computeClaimTaxonomyAttribution } from '../../../../lib/debate/argumentNetwork/attribution.js';

function fetchRelevantNodes(payload: unknown): unknown {
  const fn = h.handlers.get('fetch-relevant-nodes');
  if (!fn) throw new Error('fetch-relevant-nodes not registered');
  return fn({}, payload);
}

function computeAttribution(payload: unknown): unknown {
  const fn = h.handlers.get('compute-attribution');
  if (!fn) throw new Error('compute-attribution not registered');
  return fn({}, payload);
}

const LIVE = { id: 'acc-desires-100', label: 'Live node', description: 'd' };
const SUPERSEDED = { id: 'acc-desires-099', label: 'Old node', description: 'd', superseded_by: 'acc-desires-100' };

beforeEach(() => {
  h.handlers.clear();
  h.povFileNodes = [SUPERSEDED, LIVE];
  h.lastSelectArgs = undefined;
  h.lastAssembleArgs = undefined;
  h.reads = [];
  h.embeddingsCtx = [];
  h.writes = [];
  registerTaxonomyHandlers(BUILTIN_AI_CONTEXT);
});

describe('fetch-relevant-nodes: excludes superseded nodes from selection (t/4432)', () => {
  it('neither selectRelevantTaxonomy nor assembleNodeEmbeddings see the superseded node', async () => {
    await fetchRelevantNodes({ pov: 'accelerationist', topic: 't', recentTranscript: 'r' });

    expect(h.lastAssembleArgs?.povNodes?.map(n => n.id)).toEqual(['acc-desires-100']);
    expect(h.lastSelectArgs?.povNodes?.map(n => n.id)).toEqual(['acc-desires-100']);
  });

  it('the live node still reaches both', async () => {
    await fetchRelevantNodes({ pov: 'accelerationist', topic: 't', recentTranscript: 'r' });

    expect(h.lastAssembleArgs?.povNodes?.some(n => n.id === 'acc-desires-100')).toBe(true);
    expect(h.lastSelectArgs?.povNodes?.some(n => n.id === 'acc-desires-100')).toBe(true);
  });
});

describe('compute-attribution: excludes superseded nodes from candidate ids (t/4432)', () => {
  it('candidateNodeIds passed to computeClaimTaxonomyAttribution excludes the superseded node', async () => {
    await computeAttribution({ pov: 'accelerationist', claims: [{ id: 'claim-1' }] });

    const mockFn = computeClaimTaxonomyAttribution as unknown as { mock: { calls: unknown[][] } };
    const [, , , candidateNodeIds] = mockFn.mock.calls[0] as [unknown, unknown, unknown, Set<string>];
    expect(candidateNodeIds.has('acc-desires-099')).toBe(false);
    expect(candidateNodeIds.has('acc-desires-100')).toBe(true);
  });

  it('assembleNodeEmbeddings also excludes the superseded node', async () => {
    await computeAttribution({ pov: 'accelerationist', claims: [{ id: 'claim-1' }] });
    expect(h.lastAssembleArgs?.povNodes?.map(n => n.id)).toEqual(['acc-desires-100']);
  });
});

describe('the taxonomy handlers use the topic context they were registered with (t/1971 slice 2)', () => {
  const swapped = createTopicContext({
    ...BUILTIN_AI_MANIFEST, camps: [{ ...BUILTIN_AI_MANIFEST.camps[0], key: 'accel-renamed' }, BUILTIN_AI_MANIFEST.camps[1], BUILTIN_AI_MANIFEST.camps[2]],
  } as unknown as TopicManifest, { packRoot: '<test>' });
  const call = (channel: string, ...args: unknown[]): unknown => {
    const fn = h.handlers.get(channel);
    if (!fn) throw new Error(`${channel} not registered`);
    return fn({ sender: {} }, ...args);
  };

  it('load-taxonomy-file reads through the registered context', () => {
    h.handlers.clear();
    registerTaxonomyHandlers(swapped);
    h.reads = [];
    call('load-taxonomy-file', 'accel-renamed');
    expect(h.reads).toEqual([{ ctx: swapped, pov: 'accel-renamed' }]);
  });

  it('fetch-relevant-nodes reads the pov and the situations file through the registered context', async () => {
    h.handlers.clear();
    registerTaxonomyHandlers(swapped);
    h.reads = [];
    // A renamed camp key reaches lib/debate's own per-camp tables later in the handler (not this slice), which may throw; the two
    // context reads this test pins happen before that.
    await Promise.resolve(call('fetch-relevant-nodes', { pov: 'accel-renamed', topic: 't', recentTranscript: 'r' })).catch(() => undefined);
    expect(h.reads).toEqual([{ ctx: swapped, pov: 'accel-renamed' }, { ctx: swapped, pov: 'situations' }]);
  });
});

describe('the pov guard of fetch-relevant-nodes and compute-attribution names the context camps (t/1971 slice 2, Quality pin)', () => {
  const twoCamps = createTopicContext({
    ...BUILTIN_AI_MANIFEST, camps: [BUILTIN_AI_MANIFEST.camps[0], BUILTIN_AI_MANIFEST.camps[1]],
  } as unknown as TopicManifest, { packRoot: '<test>' });
  const listed = twoCamps.campKeyList();

  it.each([
    ['fetch-relevant-nodes', { topic: 't', recentTranscript: 'r' }],
    ['compute-attribution', { claims: [] }],
  ])('%s throws for an invalid or missing pov, listing the camps of its context', async (channel, rest) => {
    h.handlers.clear();
    registerTaxonomyHandlers(twoCamps);
    const fn = h.handlers.get(channel);
    if (!fn) throw new Error(`${channel} not registered`);
    for (const pov of ['skeptic', undefined, 'constructor']) {
      await expect(Promise.resolve().then(() => fn({ sender: {} }, { ...rest, pov }))).rejects.toThrow(`Invalid or missing pov (expected ${listed})`);
    }
    // the list is the two camps of this context, not the built-in three
    expect(listed).not.toContain('skeptic');
    expect(listed).toContain(BUILTIN_AI_MANIFEST.camps[0].key);
  });
});

describe('fetch-relevant-nodes and compute-attribution load the synthetic embeddings of their own context (t/2192, Quality p/128#43)', () => {
  // The camp KEYS stay the built-in ones (lib/debate's own tables need them); only a prefix differs, so the handlers run to the end.
  const prefixed = createTopicContext({
    ...BUILTIN_AI_MANIFEST, camps: [{ ...BUILTIN_AI_MANIFEST.camps[0], prefix: 'xyz' }, BUILTIN_AI_MANIFEST.camps[1], BUILTIN_AI_MANIFEST.camps[2]],
  } as unknown as TopicManifest, { packRoot: '<test>' });

  it.each([
    ['fetch-relevant-nodes', { pov: 'accelerationist', topic: 't', recentTranscript: 'r' }],
    ['compute-attribution', { pov: 'accelerationist', claims: [{ id: 'claim-1' }] }],
  ])('%s passes the registered context to loadSyntheticEmbeddings', async (channel, payload) => {
    h.handlers.clear();
    registerTaxonomyHandlers(prefixed);
    h.embeddingsCtx = [];
    const fn = h.handlers.get(channel);
    if (!fn) throw new Error(`${channel} not registered`);
    await fn({ sender: {} }, payload);
    expect(h.embeddingsCtx.length).toBeGreaterThan(0);
    for (const c of h.embeddingsCtx) expect(c).toBe(prefixed);
  });
});
