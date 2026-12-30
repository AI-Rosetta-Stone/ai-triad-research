// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3729: `debateGenerateText` asks an Ollama model for JSON, and sends every other backend's request as it was given.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ generateText: vi.fn() }));
vi.mock('@bridge', () => ({ api: { generateText: h.generateText }, isElectronMode: () => true }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));

const { debateGenerateText } = await import('./rateLimitRetry');

describe('debateGenerateText and JSON mode (t/3729)', () => {
  beforeEach(() => { h.generateText.mockReset().mockResolvedValue({ text: '{}' }); });

  it('asks an Ollama model for JSON and keeps the other options', async () => {
    await debateGenerateText('debate title', 'prompt', 'ollama-gemma4-e4b-it-q4-k-m', 1000, 0.2, { maxTokens: 50 });
    expect(h.generateText.mock.calls[0]).toEqual(['prompt', 'ollama-gemma4-e4b-it-q4-k-m', 1000, 0.2, { maxTokens: 50, jsonMode: true }]);
  });

  it('sends another backend exactly what it was given', async () => {
    await debateGenerateText('claim extraction', 'prompt', 'gemini-3.5-flash-lite');
    expect(h.generateText.mock.calls[0]).toEqual(['prompt', 'gemini-3.5-flash-lite']);
  });
});
