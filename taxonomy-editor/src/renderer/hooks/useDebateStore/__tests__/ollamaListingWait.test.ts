// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3762, t/3763: a debate call clicked before the Ollama server's models are listed waits for the listing, so it asks for
// JSON, and the listed model keeps the "thinks first" fact that gives it the longer time floor.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Harness FIRST so its hoisted vi.mock registrations run before the store imports.
import { resetStore, mockApi } from './storeTestHarness';
import {
  clearDynamicModels, dynamicModelId, getModelMinTimeout,
  DYNAMIC_MODEL_MIN_TIMEOUT_MS, DYNAMIC_THINKING_MODEL_MIN_TIMEOUT_MS,
} from '@lib/ai-client/registry';
import { clearOllamaModelsCache, registerSavedOllamaModels } from '../../useAvailableModels';
import { debateGenerateText } from '../shared/rateLimitRetry';
import { cancelAndResetAbort, newAbortController } from '../shared/guards';

const BASE = 'http://ollama.example:11434';
const id = dynamicModelId(BASE, 'qwen4:35b');
const plainId = dynamicModelId(BASE, 'tiny:7b');

describe('a debate call on a model that is still being listed', () => {
  let answerListing: () => void;

  beforeEach(() => {
    resetStore();
    clearOllamaModelsCache();
    const listed = new Promise<void>((resolve) => { answerListing = resolve; });
    Object.assign(mockApi, {
      listOllamaModels: vi.fn(async () => {
        await listed;
        return { models: [
          { id, apiModelId: 'qwen4:35b', backend: 'ollama', baseUrl: BASE, thinks_by_default: true },
          { id: plainId, apiModelId: 'tiny:7b', backend: 'ollama', baseUrl: BASE },
        ] };
      }),
    });
    mockApi.generateText.mockReset().mockResolvedValue({ text: '{}' });
  });

  afterEach(() => {
    clearDynamicModels();
    clearOllamaModelsCache();
    vi.clearAllMocks();
  });

  it('is not sent until the listing ends, and then asks for JSON', async () => {
    const call = debateGenerateText('test', 'prompt', id);
    await new Promise((r) => setTimeout(r, 20));
    expect(mockApi.generateText).not.toHaveBeenCalled();
    answerListing();
    await call;
    expect(mockApi.generateText.mock.calls[0][4]).toMatchObject({ jsonMode: true });
  });

  it('is not sent at all when the debate is cancelled during the wait', async () => {
    newAbortController(); // a run in progress
    const call = debateGenerateText('test', 'prompt', id);
    cancelAndResetAbort();
    answerListing();
    await expect(call).rejects.toMatchObject({ name: 'AbortError' });
    expect(mockApi.generateText).not.toHaveBeenCalled();
  });

  it('keeps the longer time floor for a model that thinks first, and the usual one for any other', async () => {
    answerListing();
    await registerSavedOllamaModels();
    expect(getModelMinTimeout(id, null)).toBe(DYNAMIC_THINKING_MODEL_MIN_TIMEOUT_MS);
    expect(getModelMinTimeout(plainId, null)).toBe(DYNAMIC_MODEL_MIN_TIMEOUT_MS);
  });
});
