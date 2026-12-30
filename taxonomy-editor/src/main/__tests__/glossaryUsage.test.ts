// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1530: the main process calls the synthesis.glossary usage id through the real usage registry and the
// real provider, with only the network (Electron net.fetch), the key store and PROJECT_ROOT faked.

import path from 'path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  fetch: vi.fn(),
  key: 'test-key-123' as string | null,
}));

vi.mock('../fileIO.js', () => ({ PROJECT_ROOT: path.resolve(__dirname, '../../../..') }));
vi.mock('../apiKeyStore.js', () => ({ loadApiKey: vi.fn(() => h.key) }));
vi.mock('../embeddings.js', () => ({ ensureModelListed: vi.fn(), electronFetch: (...a: unknown[]) => h.fetch(...a) }));

import { generateViaGlossaryUsage, glossaryUsageModel, GLOSSARY_USAGE_ID } from '../glossaryUsage.js';

beforeEach(() => {
  h.key = 'test-key-123';
  h.fetch.mockReset();
  h.fetch.mockResolvedValue(new Response(JSON.stringify({
    candidates: [{ content: { parts: [{ text: '{"definition":"D.","source_turns":[1]}' }] }, finishReason: 'STOP' }],
  }), { status: 200, headers: { 'content-type': 'application/json' } }));
});

describe('glossaryUsage (t/1530)', () => {
  it('knows the usage id and takes the model from ai-usages.json', () => {
    expect(GLOSSARY_USAGE_ID).toBe('synthesis.glossary');
    expect(glossaryUsageModel()).toMatch(/gemini/);
  });

  it('sends the prompt through the usage id with the stored key and returns the text', async () => {
    const text = await generateViaGlossaryUsage('define the merged design');
    expect(text).toContain('"definition":"D."');
    expect(h.fetch).toHaveBeenCalledTimes(1);
    const [url, init] = h.fetch.mock.calls[0] as [string, RequestInit];
    expect(String(url)).toMatch(/generativelanguage|gemini/);
    expect(JSON.stringify(init)).toContain('define the merged design');
    expect(JSON.stringify([url, init])).toContain('test-key-123');
  });

  it('refuses with an ActionableError when no key is stored, before any request', async () => {
    h.key = null;
    await expect(generateViaGlossaryUsage('x')).rejects.toThrow(/No gemini API key/);
    expect(h.fetch).not.toHaveBeenCalled();
  });
});
