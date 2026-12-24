// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/1686: updateNodeEmbeddings on a real temp embeddings.json with a stubbed embedder (the Python batch-encode
 * child process). A noise-only update (float noise under embed_taxonomy.py's 1e-6 tolerance) leaves the file's
 * bytes and mtime alone and still reports the node as written (not stale); a real change rewrites the file in
 * the canonical Python bytes (1.0 stays 1.0, trailing newline) and logs how many entries changed.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const h = vi.hoisted(() => ({ dir: '', embed: (_items: { id: string; text: string }[]) => ({}) as Record<string, number[]> }));

vi.mock('electron', () => ({ net: { fetch: vi.fn() }, app: { getPath: vi.fn(() => h.dir), getAppPath: () => process.cwd(), isPackaged: false } }));
vi.mock('../fileIO.js', async () => {
  const fs = await import('fs'); // the safe path itself is tested in packDataFiles.test.ts
  const { guardedFs } = await import('../../../../lib/electron-shared/__tests__/tempRootGuard.js');
  return {
    PROJECT_ROOT: '/fake/root',
    resolveDataPath: (sub: string) => path.join(h.dir, sub),
    dataFiles: { exists: (file: string) => fs.existsSync(file), read: (file: string) => fs.readFileSync(file) },
    writeStringAtomic: (file: string, text: string) => guardedFs(h.dir).writeFileSync(file, text, 'utf-8'),
  };
});
vi.mock('../apiKeyStore.js', () => ({ loadApiKey: vi.fn(() => 'unused'), hasApiKey: vi.fn(() => false) }));
vi.mock('../../../../lib/embeddings/onnxEmbedding.js', () => ({ tryWarmup: vi.fn(), computeEmbedding: vi.fn(), computeEmbeddings: vi.fn(), getExecutionProvider: vi.fn(), dispose: vi.fn() }));
vi.mock('../../../../lib/embeddings/embeddingResolver.js', () => ({ resolveEmbeddings: vi.fn() }));
vi.mock('../../../../lib/search/tavily.js', () => ({ tavilySearch: vi.fn(), buildSearchAugmentedPrompt: vi.fn() }));
vi.mock('../modelConfigCache.js', () => ({ resolveModelEntry: vi.fn(), getMainRegistry: vi.fn(), resetModelMapCache: vi.fn(), resolveDebateTierModel: vi.fn() }));
// The embedder: embeddings.ts runs `python embed_taxonomy.py batch-encode` and pipes {id,text}[] to its stdin.
vi.mock('child_process', async (orig) => {
  const real = await orig<typeof import('child_process')>();
  return {
    ...real,
    execFile: (_cmd: string, _args: string[], _opts: unknown, cb: (err: Error | null, stdout: string, stderr: string) => void) => {
      let input = '';
      return { stdin: { write: (chunk: string) => { input += chunk; }, end: () => { cb(null, JSON.stringify(h.embed(JSON.parse(input))), ''); } } };
    },
  };
});

import { serializeEmbeddingsFile } from '../embeddingsFormat.js';
import { updateNodeEmbeddings } from '../embeddings.js';
import type { EmbeddingsFile } from '../../../../lib/electron-shared/embeddingIO.js';

const file = (): string => path.join(h.dir, 'taxonomy', 'Origin', 'embeddings.json');
const stored = {
  model: 'all-MiniLM-L6-v2', dimension: 4, field_weights: { description: 1, assumes: 0 }, node_count: 2,
  nodes: {
    'acc-goals-001': { pov: 'accelerationist', vector: [0.5, 0.25, -0.1, 0.0], exclusion_vector: null },
    'saf-goals-001': { pov: 'safetyist', vector: [0.1, 0.2, 0.3, 0.4], exclusion_vector: null },
  },
} as unknown as EmbeddingsFile;
const OLD = new Date('2020-01-01T00:00:00Z');

beforeEach(() => {
  h.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upd-emb-'));
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), serializeEmbeddingsFile(stored), 'utf-8');
  fs.utimesSync(file(), OLD, OLD);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(h.dir, { recursive: true, force: true }); });

const input = (id: string, pov: string) => ({ id, pov, text: `text of ${id}` });

describe('updateNodeEmbeddings writes only what changed, in the canonical bytes (t/1686)', () => {
  it('a noise-only update leaves the bytes and the mtime untouched and reports the node as written', async () => {
    const before = fs.readFileSync(file(), 'utf-8');
    h.embed = () => ({ 'acc-goals-001': [0.5 + 1.6e-7, 0.25 - 1.6e-7, -0.1, 1e-8] });
    const r = await updateNodeEmbeddings([input('acc-goals-001', 'accelerationist')]);
    expect(r.staleNodeIds).toEqual([]);
    expect(fs.readFileSync(file(), 'utf-8')).toBe(before);
    expect(fs.statSync(file()).mtime.getTime()).toBe(OLD.getTime());
  });

  it('a real change rewrites the file with the Python bytes (1.0 stays 1.0, trailing newline) and logs the changed count', async () => {
    h.embed = () => ({ 'acc-goals-001': [0.9, 0.25, -0.1, 0.0] });
    const r = await updateNodeEmbeddings([input('acc-goals-001', 'accelerationist')]);
    expect(r.staleNodeIds).toEqual([]);
    const text = fs.readFileSync(file(), 'utf-8');
    expect(text).toContain('"description": 1.0');
    expect(text).toContain('"assumes": 0.0');
    expect(text.endsWith('}\n')).toBe(true);
    const expected = JSON.parse(JSON.stringify(stored)) as EmbeddingsFile;
    expected.nodes['acc-goals-001'].vector = [0.9, 0.25, -0.1, 0];
    expect(text).toBe(serializeEmbeddingsFile(expected));
    expect(JSON.parse(text).nodes['saf-goals-001'].vector).toEqual([0.1, 0.2, 0.3, 0.4]); // the untouched node keeps its entry
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('1 entries changed'));
  });

  it('a new node is added and node_count follows', async () => {
    h.embed = () => ({ 'skp-goals-001': [0.4, 0.3, 0.2, 0.1] });
    await updateNodeEmbeddings([input('skp-goals-001', 'skeptic')]);
    const written = JSON.parse(fs.readFileSync(file(), 'utf-8')) as EmbeddingsFile;
    expect(written.node_count).toBe(3);
    expect(written.nodes['skp-goals-001'].vector).toEqual([0.4, 0.3, 0.2, 0.1]);
  });

  it('a node whose vector has the wrong dimension is stale and the file is not rewritten', async () => {
    const before = fs.readFileSync(file(), 'utf-8');
    h.embed = () => ({ 'acc-goals-001': [0.1, 0.2] });
    const r = await updateNodeEmbeddings([input('acc-goals-001', 'accelerationist')]);
    expect(r.staleNodeIds).toEqual(['acc-goals-001']);
    expect(fs.readFileSync(file(), 'utf-8')).toBe(before);
    expect(fs.statSync(file()).mtime.getTime()).toBe(OLD.getTime());
  });

  it('a noise-only node next to a failed one: only the failed one is stale', async () => {
    h.embed = () => ({ 'acc-goals-001': [0.5, 0.25, -0.1, 0.0], 'saf-goals-001': [0.1] });
    const r = await updateNodeEmbeddings([input('acc-goals-001', 'accelerationist'), input('saf-goals-001', 'safetyist')]);
    expect(r.staleNodeIds).toEqual(['saf-goals-001']);
  });
});
