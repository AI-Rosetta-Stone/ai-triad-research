// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3487: the command line's stage calls ask an Ollama model for JSON, on both the text and the envelope path, and no one else.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { DebateEngine } from './debateEngine.js';
import { stageJsonMode } from './stageJsonMode.js';
import type { ModelRegistry } from '../ai-client/registry.js';

vi.mock('../flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn(), addContextContributor: vi.fn() }) }));
vi.mock('../embeddings/onnxEmbedding.js', () => ({ computeEmbedding: vi.fn(), computeEmbeddings: vi.fn(), tryWarmup: vi.fn().mockResolvedValue(false), isReady: vi.fn().mockReturnValue(false) }));

const registry = {
  backends: [{ id: 'ollama', label: 'Ollama' }, { id: 'gemini', label: 'Gemini' }],
  models: [
    { id: 'local', apiModelId: 'qwen4', label: 'Qwen', backend: 'ollama' },
    { id: 'cloud', apiModelId: 'gemini-x', label: 'Gemini', backend: 'gemini' },
  ],
  fallbackChains: {},
  contextWindows: { ollama: 8192 },
};
vi.mock('fs', async original => {
  const real = await original<typeof import('fs')>();
  const readFileSync = (path: unknown, ...rest: unknown[]) => String(path).endsWith('ai-models.json') ? JSON.stringify(registry) : (real.readFileSync as (...a: unknown[]) => unknown)(path, ...rest);
  const existsSync = (path: unknown) => String(path).endsWith('ai-models.json') || real.existsSync(path as string);
  return { ...real, default: { ...real, existsSync, readFileSync }, existsSync, readFileSync };
});

afterEach(() => { vi.unstubAllGlobals(); });

/** What the engine's stage call hands the adapter. */
async function stageOptions(model: string): Promise<unknown> {
  const generateText = vi.fn().mockResolvedValue('{}');
  const engine = { throttle: async () => {}, progress: () => {}, adapter: { generateText, registry }, apiCallCount: 0, totalResponseTimeMs: 0, _internal: {} };
  const stageGenerate = (DebateEngine.prototype as unknown as { stageGenerate: (...args: unknown[]) => Promise<string> }).stageGenerate;
  await stageGenerate.call(engine, 'p', model, { temperature: 0.4, timeoutMs: 5 }, 'x brief');
  return generateText.mock.calls[0][2];
}

/** The bodies sent for one envelope call (the cross-respond stages). */
async function envelopeBodies(model: string): Promise<string[]> {
  const bodies: string[] = [];
  vi.stubGlobal('fetch', async (url: unknown, init?: RequestInit) => {
    if (String(url).endsWith('/api/ps')) return new Response(JSON.stringify({ models: [] }));
    if (String(url).endsWith('/api/chat')) return new Response('404 page not found', { status: 404 });
    bodies.push(String(init?.body));
    return new Response(JSON.stringify(model === 'local'
      ? { choices: [{ message: { content: '{}' }, finish_reason: 'stop' }] }
      : { candidates: [{ content: { parts: [{ text: '{}' }] }, finishReason: 'STOP' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  });
  const { createCLIAdapter } = await import('./aiAdapter.js');
  await createCLIAdapter('/fake/root', 'AIza-test-key').generate!({ envelope: { layer1_static: 'a', layer2_persona: 'b', layer3_turn: 'c', layer4_variable: 'd' }, model, options: { temperature: 0.4 } });
  return bodies;
}

describe('stage calls on Ollama ask for JSON (t/3487)', () => {
  it('the rule follows the registry backend', () => {
    expect(stageJsonMode('local', registry as unknown as ModelRegistry)).toEqual({ jsonMode: true });
    expect(stageJsonMode('cloud', registry as unknown as ModelRegistry)).toEqual({});
    expect(stageJsonMode('no-such-model', registry as unknown as ModelRegistry)).toEqual({});
  });

  it('the engine adds it for an Ollama model and leaves every other call as it was', async () => {
    expect(await stageOptions('local')).toEqual({ temperature: 0.4, timeoutMs: 5, jsonMode: true });
    expect(await stageOptions('cloud')).toStrictEqual({ temperature: 0.4, timeoutMs: 5 });
  });

  it('the envelope path asks for JSON and turns thinking off on Ollama only', async () => {
    const [local] = await envelopeBodies('local');
    expect(JSON.parse(local)).toMatchObject({ response_format: { type: 'json_object' }, reasoning_effort: 'none' });
    const [cloud] = await envelopeBodies('cloud');
    expect(cloud).not.toMatch(/responseMimeType|response_format|jsonMode/);
  });
});
