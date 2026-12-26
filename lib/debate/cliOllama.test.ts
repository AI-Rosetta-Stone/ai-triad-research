// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3489: a command-line config names a remote Ollama server and its models.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { useRemoteOllama, type OllamaModelFields } from './cliOllama.js';
import { registerDynamicModels, clearDynamicModels } from '../ai-client/registry.js';

const URL = 'http://ollama.test:11434';
const discover = vi.fn(async (baseUrl: string) => registerDynamicModels('ollama', [{ name: 'qwen4:35b' }, { name: 'mistral:latest' }], { baseUrl }));

describe('useRemoteOllama', () => {
  afterEach(() => { clearDynamicModels(); discover.mockClear(); });

  it('replaces every ollama: name with the id that carries the server, and leaves other models alone', async () => {
    const config: OllamaModelFields = {
      ollamaBaseUrl: URL, model: 'ollama:qwen4:35b', evaluatorModel: 'gemini-3.5-flash-lite',
      speakerModels: { safetyist: 'ollama:mistral:latest' }, stageModels: { draft: 'ollama:qwen4:35b' }, utilityModels: { summary: 'claude-x' },
    };
    const explore = await useRemoteOllama(config, 'ollama:mistral:latest', discover);
    const [qwen, mistral] = await discover.mock.results[0].value;
    expect(qwen.baseUrl).toBe(URL);
    expect(config.model).toBe(qwen.id);
    expect(config.stageModels).toEqual({ draft: qwen.id });
    expect(config.speakerModels).toEqual({ safetyist: mistral.id });
    expect(explore).toBe(mistral.id);
    expect(config.evaluatorModel).toBe('gemini-3.5-flash-lite');
    expect(config.utilityModels).toEqual({ summary: 'claude-x' });
  });

  it('refuses a name the server does not list, saying what it does list', async () => {
    await expect(useRemoteOllama({ ollamaBaseUrl: URL, model: 'ollama:gpt-oss' }, undefined, discover))
      .rejects.toThrow(/does not list[\s\S]*ollama:qwen4:35b/);
  });

  it('does nothing without an address', async () => {
    const config = { model: 'ollama:qwen4:35b' };
    expect(await useRemoteOllama(config, 'x', discover)).toBe('x');
    expect(config.model).toBe('ollama:qwen4:35b');
    expect(discover).not.toHaveBeenCalled();
  });
});
