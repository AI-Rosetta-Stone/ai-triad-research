// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2105: the exploration-model list ClarificationPanel offers, from the REAL bundled registry. It used to be the 10 models
// matched by /flash|haiku|llama/i (git history: the commit before). It is now the registry's debateTiers.basic: one model per
// backend (TL ruling t/2105#2). This is the deliberate UX change: the extra flash/haiku models and the ollama quirk drop out.

import { describe, it, expect } from 'vitest';
import aiModelsRegistry from '../../../../../ai-models.json';
import { deriveModelsByBackend } from '../../hooks/useTaxonomyStore/slices/settingsSlice';
import { explorationModelOptions } from './explorationModels';

describe('the exploration-model list from the real registry (t/2105)', () => {
  const models = deriveModelsByBackend(aiModelsRegistry as never);
  const options = explorationModelOptions(models, aiModelsRegistry, null);

  it('is the debateTiers.basic models that have a picker entry, in registry order', () => {
    expect(options.map(m => [m.value, m.label])).toEqual(EXPECTED_AFTER);
  });
  it('has at most one model per backend, and every one is a basic-tier id', () => {
    const basic = new Set(Object.values((aiModelsRegistry as { debateTiers: { basic: Record<string, string> } }).debateTiers.basic));
    expect(options.every(m => basic.has(m.value))).toBe(true);
    const backends = options.map(m => m.backend);
    expect(new Set(backends).size).toBe(backends.length);
  });
  it('no longer carries the ollama quirk: only the one basic ollama model', () => {
    expect(options.filter(m => m.backend === 'ollama').map(m => m.value)).toEqual(['ollama-gemma4-e4b-it-q4-k-m']);
  });
});

// Groq's and OpenAI's basic models (groq-openai-gpt-oss-20b, openai-gpt-4.1-mini) have no `picker` entry in ai-models.json, so no
// picker list holds them and they do not appear; only the six below do.
const EXPECTED_AFTER: Array<[string, string]> = [
  ['gemini-3.5-flash-lite', '3.5 Flash Lite (default) (gemini)'],
  ['claude-haiku-4-5', 'Haiku 4.5 (claude)'],
  ['deepseek-deepseek-v4.1-flash', 'V4.1 Flash (default) (deepseek)'],
  ['azure-gpt-4o-mini', 'GPT-4o Mini (azure)'],
  ['zai-glm-5-3-flash', 'GLM 5.3 Flash (zai)'],
  ['ollama-gemma4-e4b-it-q4-k-m', 'Gemma 4 E4B (default) (ollama)'],
];
