// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3713: what each desktop embedding call falls back to when the local model cannot load, with a WARN, and the
 * lookup of stored vectors, which runs here through the real reader on a temp data folder.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const h = vi.hoisted(() => ({ dir: '', loads: false, pythonFails: false, sent: 0, python: [] as string[], warnings: [] as string[], recorded: [] as unknown[] }));

vi.mock('electron', () => ({
  net: { fetch: vi.fn(async (_url: string, init: { body: Buffer }) => {
    h.sent++;
    const many = JSON.parse(init.body.toString('utf-8')).requests as unknown[] | undefined;
    const values = [9, 9];
    return new Response(JSON.stringify(many ? { embeddings: many.map(() => ({ values })) } : { embedding: { values } }), { status: 200 });
  }) },
  app: { getPath: () => h.dir, getAppPath: () => process.cwd(), isPackaged: false },
}));
vi.mock('../fileIO.js', () => ({ PROJECT_ROOT: '/fake/root', resolveDataPath: (sub: string) => path.join(h.dir, sub) }));
vi.mock('../servedTopic.js', () => ({ assertTopicServed: () => {}, servedTopic: () => ({ kind: 'ai' }) }));
vi.mock('../embeddingModel.js', () => ({
  embedWithLocalModel: async (texts: string[]) => {
    if (!h.loads) throw new Error('no model');
    return texts.map(() => [1, 1]);
  },
  localModelInfo: () => ({ backend: 'python' }),
}));
vi.mock('../embeddingsWriteRunner.js', async () => {
  const { readStoredVectors } = await import('../embeddingsWrite.js');
  return { runEmbeddingsRead: async (job: Parameters<typeof readStoredVectors>[0]) => readStoredVectors(job), runEmbeddingsWrite: vi.fn() };
});
vi.mock('../apiKeyStore.js', () => ({ loadApiKey: vi.fn(() => 'unused'), hasApiKey: vi.fn(() => true) }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({
  getGlobalRecorder: () => ({ record: (e: { level: string; message: string }) => { h.recorded.push(e); if (e.level === 'warn') h.warnings.push(e.message); } }),
}));
vi.mock('../modelConfigCache.js', () => ({ resolveModelEntry: vi.fn(), getMainRegistry: vi.fn(), resetModelMapCache: vi.fn(), resolveDebateTierModel: vi.fn() }));
vi.mock('../../../../lib/search/tavily.js', () => ({ tavilySearch: vi.fn(), buildSearchAugmentedPrompt: vi.fn() }));
// Python: `encode <text>` for a query, `batch-encode` with {id,text}[] on stdin for a batch.
vi.mock('child_process', async (orig) => {
  const real = await orig<typeof import('child_process')>();
  return {
    ...real,
    execFile: (_cmd: string, args: string[], _opts: unknown, cb: (err: Error | null, stdout: string, stderr: string) => void) => {
      h.python.push(args[1]);
      if (args[1] === 'encode') {
        // A failed run's real message carries the command line, so the text on it.
        cb(h.pythonFails ? new Error(`Command failed: python ${args.join(' ')}`) : null, '[2,2]', '');
        return {};
      }
      let input = '';
      return { stdin: {
        write: (chunk: string) => { input += chunk; },
        end: () => (h.pythonFails
          ? cb(Object.assign(new Error(`Command failed: batch-encode\n${input}`), { code: 1 }), '', input)
          : cb(null, JSON.stringify(Object.fromEntries((JSON.parse(input) as { id: string }[]).map((i) => [i.id, [2, 2]]))), '')),
      } };
    },
  };
});

import { guardedFs } from '../../../../lib/electron-shared/__tests__/tempRootGuard.js';
import { computeEmbeddings, computeQueryEmbedding, embedItems } from '../embeddings.js';

beforeEach(() => {
  h.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-model-'));
  h.loads = false; h.pythonFails = false; h.sent = 0; h.python = []; h.warnings = []; h.recorded = [];
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); guardedFs(h.dir).rmSync(h.dir, { recursive: true, force: true }); });

function storeVectors(): void {
  const disk = guardedFs(h.dir);
  const dir = path.join(h.dir, 'taxonomy', 'Origin');
  disk.mkdirSync(dir, { recursive: true });
  disk.writeFileSync(path.join(dir, 'embeddings.json'), JSON.stringify({ nodes: { 'acc-goals-001': { pov: 'accelerationist', vector: [5, 5] } } }));
}

describe('the local model cannot load (t/3713)', () => {
  it('a query goes to Python, with a warning', async () => {
    await expect(computeQueryEmbedding('a question')).resolves.toEqual([2, 2]);
    expect(h.python).toEqual(['encode']);
    expect(h.warnings).toContain('ONNX embedding failed, trying Python fallback');
  });

  it('a list goes to the Gemini API, not Python, with a warning', async () => {
    await expect(computeEmbeddings(['one', 'two'])).resolves.toEqual([[9, 9], [9, 9]]);
    expect(h.python).toEqual([]);
    expect(h.warnings).toContain('Embedding fallback "onnx" failed, trying next');
  });

  it('an idea update goes to Python, with a warning', async () => {
    await expect(embedItems([{ id: 'a', text: 'one' }])).resolves.toEqual({ a: [2, 2] });
    expect(h.python).toEqual(['batch-encode']);
    expect(h.warnings).toContain('embedItems: the local model cannot run, using Python');
  });
});

describe('stored vectors (t/3713)', () => {
  it('are returned for the ids the file has; only the rest are computed', async () => {
    storeVectors();
    h.loads = true;
    await expect(computeEmbeddings(['stored', 'new', 'odd'], ['acc-goals-001', 'acc-goals-002', '__proto__'])).resolves.toEqual([[5, 5], [1, 1], [1, 1]]);
    expect(h.warnings).toEqual([]);
  });

  it('a file written since the last lookup is read again', async () => {
    storeVectors();
    h.loads = true;
    await computeEmbeddings(['stored'], ['acc-goals-001']);
    guardedFs(h.dir).writeFileSync(path.join(h.dir, 'taxonomy', 'Origin', 'embeddings.json'), JSON.stringify({ nodes: { 'acc-goals-001': { pov: 'accelerationist', vector: [6, 6] } } }));
    await expect(computeEmbeddings(['stored'], ['acc-goals-001'])).resolves.toEqual([[6, 6]]);
  });

  it('with no file everything is computed, with a warning', async () => {
    h.loads = true;
    await expect(computeEmbeddings(['one'], ['acc-goals-001'])).resolves.toEqual([[1, 1]]);
    expect(h.warnings).toContain('No embeddings.json; computing every vector');
  });
});

describe('localOnly: the text never leaves this computer (t/3817)', () => {
  const DRAFT = 'a sentence from my unpublished draft';
  const calls = {
    computeQueryEmbedding: () => computeQueryEmbedding(DRAFT, { localOnly: true }),
    computeEmbeddings: () => computeEmbeddings([DRAFT], undefined, { localOnly: true }),
  };

  for (const [name, call] of Object.entries(calls)) {
    it(`${name}: both local ways fail — nothing is sent, and neither the error nor the logs carry the text`, async () => {
      h.pythonFails = true;
      const err = await call().then(() => { throw new Error('resolved'); }, (e: Error) => e);
      expect(err.message).toContain('Your draft was not sent anywhere');
      expect(err.message).not.toContain('Gemini');
      expect(h.sent).toBe(0);
      const logged = JSON.stringify(h.recorded) + JSON.stringify(vi.mocked(console.warn).mock.calls) + err.message + String(err.stack);
      expect(logged).not.toContain('unpublished');
    });
  }

  it('the local model cannot load: Python takes the text on stdin, not the command line', async () => {
    await expect(calls.computeQueryEmbedding()).resolves.toEqual([2, 2]);
    await expect(calls.computeEmbeddings()).resolves.toEqual([[2, 2]]);
    expect(h.python).toEqual(['batch-encode', 'batch-encode']);
    expect(h.sent).toBe(0);
  });

  it('without the option a query still ends at Gemini when both local ways fail', async () => {
    h.pythonFails = true;
    await expect(computeQueryEmbedding(DRAFT)).resolves.toEqual([9, 9]);
    expect(h.sent).toBe(1);
  });
});
