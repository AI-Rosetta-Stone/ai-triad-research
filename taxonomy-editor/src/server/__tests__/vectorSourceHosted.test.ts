// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2941 (TL decision t/2941#4): on a github-api process the served vectors are the repository's, not the mount's; the mount is a fallback for a derived topic list only; a fallback is
// retried. The backend and the mount hold DIFFERENT files (different row ids), so which one was served is visible.

import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const h = vi.hoisted(() => ({ vectors: null as Buffer | null, repo: null as Buffer | null, reads: 0, warns: [] as Array<Record<string, unknown>> }));
vi.mock('../config.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('../config.js')>()), STORAGE_MODE: 'github-api' }));
vi.mock('../storage/fileIO.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../storage/fileIO.js')>()),
  getBackend: () => ({ readBinaryFile: async (p: string) => { h.reads++; return p.includes('entity_') ? h.vectors : h.repo; } }),
}));
vi.mock('../logger.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../logger.js')>();
  const spy = (o: Record<string, unknown>) => { h.warns.push(o); };
  return { ...actual, log: { ...actual.log, server: { ...actual.log.server, warn: spy, info: vi.fn() }, storage: { ...actual.log.storage, warn: spy } } };
});
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

import { configureVectorSource, VECTOR_RETRY_MS } from '../ai/vectorSource.js';
import { EMBEDDINGS_LOAD_RETRY_MS } from '../topicEmbeddingsReadiness.js';
import { productionSimilarityDeps, _resetEntityVectorCacheForTest } from '../ai/entitySimilarity.js';
import { prewarmEmbeddingsCache, getEmbeddingsCacheStatus, getEmbeddingsResolution, getEmbeddingsSource, _resetEmbeddingsCacheForTest } from '../ai/aiBackends.embeddings.js';

const file = (ids: string[]): Buffer => Buffer.from(JSON.stringify({ model: 'm', node_count: ids.length, nodes: Object.fromEntries(ids.map((id) => [id, { vector: Array(384).fill(0.1) }])) }));
let root = '';
let prevRoot: string | undefined;
let clock = 1_000_000;

beforeAll(() => {
  prevRoot = process.env.AI_TRIAD_DATA_ROOT;
  root = fs.mkdtempSync(path.join(os.tmpdir(), 't2941-'));
  fs.mkdirSync(path.join(root, 'taxonomy', 'Origin'), { recursive: true });
  fs.writeFileSync(path.join(root, 'taxonomy', 'Origin', 'embeddings.json'), file(['share-1']));
  process.env.AI_TRIAD_DATA_ROOT = root;
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
});
afterAll(() => {
  if (prevRoot === undefined) delete process.env.AI_TRIAD_DATA_ROOT; else process.env.AI_TRIAD_DATA_ROOT = prevRoot;
  fs.rmSync(root, { recursive: true, force: true });
  vi.restoreAllMocks();
});
const use = (allowShareFallback: boolean): void => configureVectorSource({ allowShareFallback, taxonomyDir: async () => 'taxonomy/Origin' });
beforeEach(() => { _resetEmbeddingsCacheForTest(); h.repo = file(['repo-1', 'repo-2']); h.reads = 0; h.warns.length = 0; });

describe('hosted vectors come from the repository (t/2941)', () => {
  it('the backend and the mount differ: the backend file is served and reported as repo', async () => {
    use(true);
    await prewarmEmbeddingsCache();
    expect(getEmbeddingsResolution(['repo-1'])).toMatchObject({ present: true, nodeCount: 2, resolves: true });
    expect(getEmbeddingsResolution(['share-1']).resolves).toBe(false);
    expect(getEmbeddingsSource()).toBe('repo');
  });

  it('a derived list with a failed repo read serves the share file, WARNs with its row count, and says share', async () => {
    use(true); h.repo = null;
    await prewarmEmbeddingsCache();
    expect(getEmbeddingsResolution(['share-1'])).toMatchObject({ present: true, nodeCount: 1, resolves: true });
    expect(getEmbeddingsSource()).toBe('share');
    expect(h.warns.some((w) => w.rows === 1)).toBe(true);
  });

  it('an explicit list with a failed repo read does not serve the share at all', async () => {
    use(false); h.repo = null;
    await prewarmEmbeddingsCache();
    expect(getEmbeddingsCacheStatus()).toEqual({ present: false, nodeCount: null });
  });

  it('after a fallback the repository is tried again only after the interval, and a success swaps the vectors', async () => {
    use(true); h.repo = null;
    await prewarmEmbeddingsCache();
    h.repo = file(['repo-1', 'repo-2']);
    const before = h.reads;
    getEmbeddingsCacheStatus();
    expect(h.reads).toBe(before); // too soon
    clock += VECTOR_RETRY_MS + 1;
    getEmbeddingsCacheStatus(); getEmbeddingsCacheStatus(); // one read at a time
    await vi.waitFor(() => expect(getEmbeddingsSource()).toBe('repo'));
    expect(h.reads).toBe(before + 1);
    expect(getEmbeddingsResolution(['repo-2']).resolves).toBe(true);
  });
});

describe('the two defects Quality found on #8358', () => {
  const vectors = (id: string): Buffer => Buffer.from(JSON.stringify({ vectors: { [id]: [0.1] }, _src_hashes: {} }));
  beforeEach(() => { _resetEntityVectorCacheForTest(); fs.writeFileSync(path.join(root, 'taxonomy', 'Origin', 'entity_embeddings.json'), vectors('share-entity')); });

  it('an entity reload that falls back to the share never replaces vectors read from the repository', async () => {
    use(true); h.vectors = vectors('repo-entity');
    const deps = productionSimilarityDeps();
    expect(Object.keys((await deps.readVectors())!.vectors)).toEqual(['repo-entity']);
    h.vectors = null; clock += 60 * 60 * 1000; // past the reload TTL, and the repository read now fails
    expect(Object.keys((await deps.readVectors())!.vectors)).toEqual(['repo-entity']);
  });

  it('a failed embeddings load is not repeated on every call: one repository read per interval', async () => {
    use(false); h.repo = null;
    await prewarmEmbeddingsCache();
    const after = h.reads;
    await prewarmEmbeddingsCache(); await prewarmEmbeddingsCache();
    expect(h.reads).toBe(after);
    clock += EMBEDDINGS_LOAD_RETRY_MS + 1; // with nothing loaded the wait is a minute, not the share fallback's ten
    await prewarmEmbeddingsCache();
    expect(h.reads).toBe(after + 1);
  });

  it('a failed first entity load is not repeated on every search either: one read per interval, then it recovers', async () => {
    use(false); h.vectors = null;
    fs.rmSync(path.join(root, 'taxonomy', 'Origin', 'entity_embeddings.json'));
    const deps = productionSimilarityDeps();
    await expect(deps.readVectors()).rejects.toThrow();
    const after = h.reads;
    await expect(deps.readVectors()).rejects.toThrow();
    expect(h.reads).toBe(after);
    h.vectors = vectors('repo-entity'); clock += EMBEDDINGS_LOAD_RETRY_MS + 1;
    expect(Object.keys((await deps.readVectors())!.vectors)).toEqual(['repo-entity']);
  });
});

describe('the boot prewarm waits for the backend (t/2941, Second Opinion on #8358)', () => {
  it('server.ts prewarms after initialize(), so a disk-cached copy is never read before the cache is checked', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../server.ts'), 'utf-8');
    expect(src).toContain('const backendInit: Promise<void> = githubBackend ? githubBackend.initialize() : Promise.resolve();');
    expect(src).toContain('.then(() => prewarmEmbeddingsCache()).then(');
    expect(src).toContain('void backendInit.catch(');
    expect(src.match(/githubBackend.initialize()/g)).toHaveLength(1);
  });
});
