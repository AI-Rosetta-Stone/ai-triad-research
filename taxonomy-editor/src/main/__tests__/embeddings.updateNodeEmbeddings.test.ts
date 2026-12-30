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

const h = vi.hoisted(() => ({ dir: '', writes: 0, failRename: false, embed: (_items: { id: string; text: string }[]) => ({}) as Record<string, number[]> }));

vi.mock('electron', () => ({ net: { fetch: vi.fn() }, app: { getPath: vi.fn(() => h.dir), getAppPath: () => process.cwd(), isPackaged: false } }));
vi.mock('../fileIO.js', async () => {
  const fs = await import('fs'); // the safe path itself is tested in packDataFiles.test.ts
  return {
    PROJECT_ROOT: '/fake/root',
    resolveDataPath: (sub: string) => path.join(h.dir, sub),
  };
});
vi.mock('../servedTopic.js', () => ({ assertTopicServed: () => {}, servedTopic: () => ({ kind: 'ai' }) }));
vi.mock('../embeddingsWriteRunner.js', async () => {
  const { writeEmbeddings } = await import('../embeddingsWrite.js');
  return { runEmbeddingsWrite: async (job: Parameters<typeof writeEmbeddings>[0]) => { h.writes++; return writeEmbeddings(job); } };
});
vi.mock('../../../../lib/debate/persistence.js', async (orig) => {
  const real = await orig<typeof import('../../../../lib/debate/persistence.js')>();
  return { ...real, renameSyncWithRetry: (from: string, to: string) => { if (h.failRename) throw new Error('killed before the rename'); real.renameSyncWithRetry(from, to); } };
});
vi.mock('../apiKeyStore.js', () => ({ loadApiKey: vi.fn(() => 'unused'), hasApiKey: vi.fn(() => false) }));
// No local model, so the update takes the Python path stubbed below (t/3713).
vi.mock('../embeddingModel.js', () => ({ embedWithLocalModel: async () => { throw new Error('no model'); }, localModelInfo: () => ({ backend: 'python' }), stopLocalModel: () => {} }));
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
      return { stdin: { write: (chunk: string) => { input += chunk; }, end: () => { try { cb(null, JSON.stringify(h.embed(JSON.parse(input))), ''); } catch (err) { cb(err as Error, '', 'boom'); } } } };
    },
  };
});

import { guardedFs } from '../../../../lib/electron-shared/__tests__/tempRootGuard.js';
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
  h.writes = 0; h.failRename = false;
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

describe('updates are merged, and only changed text is embedded (t/3709)', () => {
  const VEC: Record<string, number[]> = { 'acc-goals-001': [0.9, 0, 0, 0], 'saf-goals-001': [0, 0.9, 0, 0], 'skp-goals-001': [0, 0, 0.9, 0] };
  let asked: string[][];
  const embedAll = (items: { id: string }[]) => { asked.push(items.map(i => i.id)); return Object.fromEntries(items.map(i => [i.id, VEC[i.id]])); };
  const nodes = () => (JSON.parse(fs.readFileSync(file(), 'utf-8')) as EmbeddingsFile).nodes;
  beforeEach(() => { asked = []; h.embed = embedAll; });

  it('calls made while one runs share the next write, and all of them end up on disk', async () => {
    const first = updateNodeEmbeddings([input('acc-goals-001', 'accelerationist')]);
    await Promise.resolve(); await Promise.resolve(); // the first run has started
    const rest = [updateNodeEmbeddings([input('saf-goals-001', 'safetyist')]), updateNodeEmbeddings([input('skp-goals-001', 'skeptic')])];
    expect(await Promise.all([first, ...rest])).toEqual([{ staleNodeIds: [] }, { staleNodeIds: [] }, { staleNodeIds: [] }]);
    expect(asked).toEqual([['acc-goals-001'], ['saf-goals-001', 'skp-goals-001']]);
    expect(h.writes).toBe(2);
    expect(nodes()['saf-goals-001'].vector).toEqual(VEC['saf-goals-001']);
    expect(nodes()['skp-goals-001'].vector).toEqual(VEC['skp-goals-001']);
  });

  it('an unchanged idea is not embedded again; a new text is', async () => {
    const node = input('acc-goals-001', 'accelerationist');
    await updateNodeEmbeddings([node]);
    expect(await updateNodeEmbeddings([node])).toEqual({ staleNodeIds: [] });
    expect(asked).toHaveLength(1);
    await updateNodeEmbeddings([{ ...node, text: 'edited' }]);
    expect(asked).toHaveLength(2);
  });

  it('once something else writes the file, the same text is embedded again', async () => {
    const node = input('acc-goals-001', 'accelerationist');
    await updateNodeEmbeddings([node]);
    guardedFs(h.dir).writeFileSync(file(), serializeEmbeddingsFile(stored), 'utf-8'); // e.g. a data update
    fs.utimesSync(file(), OLD, OLD);
    await updateNodeEmbeddings([node]);
    expect(asked).toHaveLength(2);
    expect(nodes()['acc-goals-001'].vector).toEqual(VEC['acc-goals-001']);
  });

  it('a failed embedding run leaves the file alone, reports every id of that run, and the next one works', async () => {
    const before = fs.readFileSync(file(), 'utf-8');
    h.embed = () => { throw new Error('GPU out of memory'); };
    const calls = [updateNodeEmbeddings([input('acc-goals-001', 'accelerationist')]), updateNodeEmbeddings([input('saf-goals-001', 'safetyist')])];
    expect(await Promise.all(calls)).toEqual([{ staleNodeIds: ['acc-goals-001'] }, { staleNodeIds: ['saf-goals-001'] }]);
    expect(fs.readFileSync(file(), 'utf-8')).toBe(before);
    h.embed = embedAll;
    expect(await updateNodeEmbeddings([input('acc-goals-001', 'accelerationist')])).toEqual({ staleNodeIds: [] });
  });

  it('a write that dies before the rename rejects, leaves the old file and no temporary, and is not remembered', async () => {
    const before = fs.readFileSync(file(), 'utf-8');
    h.failRename = true;
    await expect(updateNodeEmbeddings([input('acc-goals-001', 'accelerationist')])).rejects.toThrow('Failed to write embeddings.json');
    expect(fs.readFileSync(file(), 'utf-8')).toBe(before);
    expect(fs.readdirSync(path.dirname(file()))).toEqual(['embeddings.json']);
    h.failRename = false;
    await updateNodeEmbeddings([input('acc-goals-001', 'accelerationist')]);
    expect(nodes()['acc-goals-001'].vector).toEqual(VEC['acc-goals-001']);
  });
  it('the next write removes a temporary file an earlier stopped write left, and no other file', async () => {
    const dir = path.dirname(file());
    const [stale, recent, other] = ['embeddings.json.0123456789ab.tmp', 'embeddings.json.ba9876543210.tmp', 'embeddings.json.keep.tmp'].map(n => path.join(dir, n));
    for (const f of [stale, recent, other]) guardedFs(h.dir).writeFileSync(f, 'x', 'utf-8');
    fs.utimesSync(stale, OLD, OLD);
    fs.utimesSync(other, OLD, OLD);
    await updateNodeEmbeddings([input('acc-goals-001', 'accelerationist')]);
    expect(fs.readdirSync(dir).sort()).toEqual(['embeddings.json', path.basename(recent), path.basename(other)].sort());
  });
});
