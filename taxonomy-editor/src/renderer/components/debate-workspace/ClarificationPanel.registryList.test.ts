// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2105: characterisation, from the REAL bundled registry, of the exploration-model list ClarificationPanel offers TODAY (the
// "cheap" models picked by /flash|haiku|llama/i over "<label> (<backend>)"). Taken before the list moved onto the registry's
// debateTiers.basic; the next commit replaces this expectation with the new list (a deliberate change, TL t/2105#2).

import { describe, it, expect } from 'vitest';
import aiModelsRegistry from '../../../../../ai-models.json';
import { deriveModelsByBackend } from '../../hooks/useTaxonomyStore/slices/settingsSlice';
import { flatModelOptions } from '../shared/ModelPickerFlat';

describe('the exploration-model list from the real registry, before t/2105', () => {
  it('is the regex-picked set (ids in registry order)', () => {
    const models = deriveModelsByBackend(aiModelsRegistry as never);
    const cheap = flatModelOptions(models, m => /flash|haiku|llama/i.test(m.label));
    expect(cheap.map(m => m.value)).toEqual(EXPECTED_BEFORE.map(e => e[0]));
    expect(cheap.map(m => m.label)).toEqual(EXPECTED_BEFORE.map(e => e[1]));
  });
});

const EXPECTED_BEFORE: Array<[string, string]> = [
  ['gemini-3.5-flash-lite', '3.5 Flash Lite (default) (gemini)'],
  ['gemini-3.8-flash', '3.8 Flash (gemini)'],
  ['gemini-3.6-flash', '3.6 Flash (gemini)'],
  ['gemini-3.1-flash-lite', '3.1 Flash Lite (gemini)'],
  ['gemini-2.5-flash-lite', '2.5 Flash Lite (gemini)'],
  ['claude-haiku-5-5', 'Fastest · Haiku 5.5 (claude)'],
  ['claude-haiku-4-5', 'Haiku 4.5 (claude)'],
  ['deepseek-deepseek-v4.1-flash', 'V4.1 Flash (default) (deepseek)'],
  ['zai-glm-5-3-flash', 'GLM 5.3 Flash (zai)'],
  ['ollama-gemma4-e4b-it-q4-k-m', 'Gemma 4 E4B (default) (ollama)'],
];
