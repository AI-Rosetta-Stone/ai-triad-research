// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3960: a purpose model is a model we use, so every gate that looks at the other selection paths looks at it too.

import { describe, expect, it } from 'vitest';
import { findDanglingRefs } from '../ai-config/validate.js';
import { referenceSlots } from '../electron-shared/refreshPolicy.js';
import realRegistry from '../../ai-models.json';
import { findRetiredModelViolations, forEachReachableReference, validateModelConfig, type ModelRegistry } from './registry.js';

const registry: ModelRegistry = {
  backends: [],
  models: [{ id: 'gemini-a', backend: 'gemini', apiModelId: 'gemini-a', label: 'A' }],
  defaults: {},
  purposeModels: { job: 'gemini-gone' },
};

describe('purposeModels', () => {
  it('counts as a reachable model, by job name', () => {
    const seen: string[] = [];
    forEachReachableReference(registry, (id, site) => seen.push(`${site}=${String(id)}`));
    expect(seen).toEqual(['purposeModels.job=gemini-gone']);
  });

  it('is refused when it names no registered model', () => {
    expect(findDanglingRefs({ ...registry, defaults: {} })).toEqual(['gemini-gone']);
  });

  it('is reported by validateModelConfig when unknown, with its site', () => {
    expect(validateModelConfig(registry).map((i) => i.referenceSite)).toContain('purposeModels.job');
  });

  // Refresh Models never repoints a purpose model, so this gate is what stops a job from staying on a retired id.
  it('refuses a retired id that a purpose model still names', () => {
    const retired: ModelRegistry = { ...registry, retiredModels: { 'gemini-gone': 'gemini-a' } };
    expect(findRetiredModelViolations(retired)).toEqual([expect.stringContaining('retiredModels.gemini-gone')]);
    expect(findRetiredModelViolations({ ...retired, purposeModels: { job: 'gemini-a' } })).toEqual([]);
  });

  it('is pinned against a Refresh Models run', () => {
    expect(referenceSlots(registry).get('gemini-gone')).toEqual(['purposeModels.job']);
  });

  it('the committed file names the summary fidelity model', () => {
    expect((realRegistry as unknown as ModelRegistry).purposeModels?.['summaryFidelityCheck']).toBe('gemini-3.8-flash');
  });
});
