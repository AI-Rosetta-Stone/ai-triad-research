// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// TL p/10#596 (#5918 ejected from the merge queue): settingsSlice builds MODELS_BY_BACKEND while the module is still
// initializing. Once the registry carries a model with picker.purpose, modelPickerLabel runs during that load; a top-level
// `const PURPOSE_LABEL` declared below the call threw 'Cannot access PURPOSE_LABEL before initialization' and failed 29
// suites at import. This imports the module with a registry that has purposes, so the load itself is the test.

import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../../../../ai-models.json', () => {
  const registry = {
    backends: [{ id: 'gemini', label: 'Gemini' }],
    models: [
      { id: 'gemini-fast', label: 'Gemini Fast', backend: 'gemini', picker: { label: 'Gemini Fast', order: 1, purpose: 'fastest' } },
      { id: 'gemini-mid', label: 'Gemini Mid', backend: 'gemini', picker: { label: 'Gemini Mid', order: 2, purpose: 'balanced' } },
      { id: 'gemini-best', label: 'Gemini Best', backend: 'gemini', picker: { label: 'Gemini Best', order: 3, purpose: 'best quality' } },
      { id: 'gemini-plain', label: 'Gemini Plain', backend: 'gemini', picker: { label: 'Gemini Plain', order: 4 } },
    ],
    defaults: { gemini: 'gemini-fast' },
  };
  return { default: registry, ...registry };
});

describe('settingsSlice loads with a registry that carries picker.purpose (#5918)', () => {
  it('imports without a temporal-dead-zone error and labels the purposes', async () => {
    const mod = await import('./settingsSlice');
    expect(mod.MODELS_BY_BACKEND.gemini.map((m: { label: string }) => m.label)).toEqual([
      'Fastest · Gemini Fast', 'Balanced · Gemini Mid', 'Best quality · Gemini Best', 'Gemini Plain',
    ]);
  });

  it('the purpose hover text is carried, and an unknown or missing purpose adds none', async () => {
    const mod = await import('./settingsSlice');
    expect(mod.modelPurposeTitle('fastest')).toBe('The quickest model this provider offers here.');
    expect(mod.modelPurposeTitle('best quality')).toBe('The most capable model this provider offers here.');
    expect(mod.modelPurposeTitle('nonsense')).toBeUndefined();
    expect(mod.modelPurposeTitle(undefined)).toBeUndefined();
    expect(mod.modelPickerLabel({ label: 'X', purpose: 'nonsense' })).toBe('X');
  });
});
