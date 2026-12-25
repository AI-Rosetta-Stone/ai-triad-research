// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3433: a debate stage call asks Ollama models for JSON, and leaves every other backend's request as it was.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ generateText: vi.fn() }));
vi.mock('@bridge', () => ({ api: { generateText: h.generateText, onGenerateTextProgress: () => () => {} }, setActiveDebateId: vi.fn(), isElectronMode: () => true }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));

const { makeStageGenerate } = await import('./generation');
const { registerDynamicModels, clearDynamicModels } = await import('@lib/ai-client/registry');

const optionsSentFor = async (model: string) => {
  await makeStageGenerate(vi.fn(), model)('prompt', model, {}, 'Skeptic brief');
  return h.generateText.mock.calls[0][4] as Record<string, unknown>;
};

describe('makeStageGenerate and JSON mode (t/3433)', () => {
  beforeEach(() => { h.generateText.mockReset(); h.generateText.mockResolvedValue({ text: '{}' }); });

  it('asks an Ollama model for JSON', async () => {
    expect((await optionsSentFor('ollama-gemma4-e4b-it-q4-k-m')).jsonMode).toBe(true);
  });

  it('asks a discovered Ollama model (ollama:<host>:<name>) for JSON', async () => {
    const [found] = registerDynamicModels('ollama', [{ name: 'llama3.1:8b' }], { baseUrl: 'http://127.0.0.1:11434' });
    try {
      expect((await optionsSentFor(found.id)).jsonMode).toBe(true);
    } finally {
      clearDynamicModels('ollama');
    }
  });

  it('leaves a Gemini request without the field', async () => {
    expect(await optionsSentFor('gemini-3.5-flash-lite')).not.toHaveProperty('jsonMode');
  });
});
