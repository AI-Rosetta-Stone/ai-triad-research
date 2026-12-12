// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2105: the exploration-model list ClarificationPanel offers, checked against the REAL bundled registry. It used to be the 10 models
// matched by /flash|haiku|llama/i (git history: the commit before). It is now the registry's debateTiers.basic: one model per backend
// (TL ruling t/2105#2), labelled "<picker label without a trailing (default)> (<backend>)" (Design). The expectation is DERIVED from the
// registry here, not pinned as a literal, so a registry change (a picker entry added for a basic model) does not break it. The
// fixture-based rules (strip, saved choice, fallback) live in explorationModels.test.ts.

import { describe, it, expect } from 'vitest';
import aiModelsRegistry from '../../../../../ai-models.json';
import { deriveModelsByBackend } from '../../hooks/useTaxonomyStore/slices/settingsSlice';
import { explorationModelOptions } from './explorationModels';

const registry = aiModelsRegistry as unknown as { debateTiers: { basic: Record<string, string> } };

describe('the exploration-model list from the real registry (t/2105)', () => {
  const models = deriveModelsByBackend(aiModelsRegistry as never);
  const options = explorationModelOptions(models, registry, null);
  const basicIds = new Set(Object.values(registry.debateTiers.basic));
  const picked = Object.entries(models).flatMap(([backend, list]) => list.filter(m => basicIds.has(m.value)).map(m => ({ ...m, backend })));

  it('is exactly the debateTiers.basic models that have a picker entry, in registry order (derived, not pinned)', () => {
    expect(options.map(m => m.value)).toEqual(picked.map(m => m.value));
    expect(options.length).toBeGreaterThan(0);
  });
  it('labels each "<picker label, trailing (default) removed> (<backend>)"', () => {
    expect(options.map(m => m.label)).toEqual(picked.map(m => `${m.label.replace(/ \(default\)$/, '')} (${m.backend})`));
    expect(options.some(m => m.label.includes('(default)'))).toBe(false);
  });
  it('holds only models that exist in the picker lists, at most one per backend, every one a basic-tier id', () => {
    const known = new Set(Object.values(models).flat().map(m => m.value));
    expect(options.every(m => known.has(m.value) && basicIds.has(m.value))).toBe(true);
    const backends = options.map(m => m.backend);
    expect(new Set(backends).size).toBe(backends.length);
  });
  it('no longer carries the ollama quirk: no ollama model unless it is the basic one', () => {
    expect(options.filter(m => m.backend === 'ollama').every(m => m.value === registry.debateTiers.basic.ollama)).toBe(true);
  });
});
