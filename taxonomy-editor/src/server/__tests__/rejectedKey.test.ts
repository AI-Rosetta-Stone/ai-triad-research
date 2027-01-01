// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3956: a rejected key is reported as rejected, even when a later model in the chain has no key.
import { describe, it, expect } from 'vitest';
import { rejectedKeyProvider } from '../ai/providerErrors.js';
import { chainLinkKeys } from '../ai/chainLinkKeys.js';

describe('rejectedKeyProvider', () => {
  it.each([
    ['OpenAI API error 401: {"error":"sk-x"}', 'OpenAI'],
    ['Claude API error 401: x', 'Claude'],
    ['Claude 401: x', 'Claude'],
    ['Azure OpenAI 401: x', 'Azure OpenAI'],
    ['Gemini 400: {"reason":"API_KEY_INVALID"}', 'Gemini'],
    ['API error 401: x', 'Gemini'],
    ['API error 400: {"reason":"API_KEY_INVALID"}', 'Gemini'],
  ])('%s', (problem, provider) => {
    expect(rejectedKeyProvider({ problem })).toBe(provider);
    expect(rejectedKeyProvider(new Error(problem))).toBe(provider);
  });

  it.each(['OpenAI API error 500: upstream said 401:', 'Gemini 400: bad schema', 'API error 400: bad schema', 'API error 500: x', 'No OpenAI API key is configured', 'socket hang up'])('is null for %s', (problem) => {
    expect(rejectedKeyProvider({ problem })).toBeNull();
  });
});

describe('chainLinkKeys: a keyless last link', () => {
  it('is skipped, so generateText can throw the earlier link\'s error', async () => {
    await expect(chainLinkKeys(['a', 'b'], 1, ['openai', 'gemini'], [])).resolves.toBeNull();
  });
});
