// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2105: the exploration-model options come from the registry's debateTiers.basic, never from label or id text.

import { describe, it, expect } from 'vitest';
import { basicTierModelIds, explorationModelOptions, stripDefaultMark } from './explorationModels';

const registry = { debateTiers: { basic: { gemini: 'g-fast', claude: 'c-fast', ollama: 'o-small' }, advanced: { gemini: 'g-pro' } } };
const models = {
  gemini: [{ value: 'g-pro', label: 'Pro' }, { value: 'g-fast', label: 'Fast' }, { value: 'g-flash', label: 'Flash Extra' }],
  claude: [{ value: 'c-fast', label: 'Haiku' }, { value: 'c-big', label: 'Opus' }],
  ollama: [{ value: 'o-small', label: 'Small' }, { value: 'o-coder', label: 'Coder' }],
};

describe('basicTierModelIds', () => {
  it('is the values of debateTiers.basic (not the advanced tier, not the keys)', () => {
    expect([...basicTierModelIds(registry)].sort()).toEqual(['c-fast', 'g-fast', 'o-small']);
  });
  it('is empty when the registry has no basic tier, and skips empty or non-string ids', () => {
    expect(basicTierModelIds({}).size).toBe(0);
    expect(basicTierModelIds({ debateTiers: {} }).size).toBe(0);
    expect(basicTierModelIds({ debateTiers: { basic: { a: '', b: 7 as never, c: 'x' } } })).toEqual(new Set(['x']));
  });
});

describe('explorationModelOptions', () => {
  it('lists exactly the basic-tier models, one per backend, in registry order, labelled with the backend', () => {
    expect(explorationModelOptions(models, registry, null).map(o => [o.value, o.label])).toEqual([
      ['g-fast', 'Fast (gemini)'], ['c-fast', 'Haiku (claude)'], ['o-small', 'Small (ollama)'],
    ]);
  });
  it('does not pick by text: a "flash" label or an ollama backend name no longer qualifies a model', () => {
    const values = explorationModelOptions(models, registry, null).map(o => o.value);
    expect(values).not.toContain('g-flash');
    expect(values).not.toContain('o-coder');
  });
  it('falls back to the first three models when no basic model is in the lists', () => {
    expect(explorationModelOptions(models, { debateTiers: { basic: { gemini: 'nope' } } }, null).map(o => o.value)).toEqual(['g-pro', 'g-fast', 'g-flash']);
    expect(explorationModelOptions(models, {}, null)).toHaveLength(3);
  });
  it('a single basic model in the lists is the whole list (no fallback to the first three)', () => {
    expect(explorationModelOptions(models, { debateTiers: { basic: { claude: 'c-fast' } } }, null).map(o => o.value)).toEqual(['c-fast']);
  });
  it('keeps a saved model that is not in the list: appended, with its registry label when it has one', () => {
    expect(explorationModelOptions(models, registry, 'c-big').map(o => [o.value, o.label])).toEqual([
      ['g-fast', 'Fast (gemini)'], ['c-fast', 'Haiku (claude)'], ['o-small', 'Small (ollama)'], ['c-big', 'Opus (claude) (saved choice)'],
    ]);
  });
  it('a saved model known to the registry keeps its backend on the option; an unknown one has none', () => {
    expect(explorationModelOptions(models, registry, 'c-big').at(-1)?.backend).toBe('claude');
    expect(explorationModelOptions(models, registry, 'retired-model').at(-1)?.backend).toBe('');
  });
  it('shows a saved model unknown to the registry by its id', () => {
    const last = explorationModelOptions(models, registry, 'retired-model').at(-1);
    expect(last).toMatchObject({ value: 'retired-model', label: 'retired-model (saved choice)' });
  });
  it('adds nothing when the saved model is already in the list or nothing is saved', () => {
    expect(explorationModelOptions(models, registry, 'c-fast')).toHaveLength(3);
    expect(explorationModelOptions(models, registry, '')).toHaveLength(3);
  });
});

describe('stripDefaultMark (t/2105, Design)', () => {
  it('removes a trailing " (default)"', () => {
    expect(stripDefaultMark('3.5 Flash Lite (default)')).toBe('3.5 Flash Lite');
  });
  it('leaves a label without it alone', () => {
    expect(stripDefaultMark('Haiku 4.5')).toBe('Haiku 4.5');
  });
  it('does not touch "(default)" in the middle of a label', () => {
    expect(stripDefaultMark('Default (default) edition')).toBe('Default (default) edition');
    expect(stripDefaultMark('A (default) B (default)')).toBe('A (default) B');
  });
  it('is applied to the options only: the option label has no "(default)" before the backend', () => {
    const labelled = { gemini: [{ value: 'g-fast', label: '3.5 Flash Lite (default)' }] };
    expect(explorationModelOptions(labelled, { debateTiers: { basic: { gemini: 'g-fast' } } }, null)[0].label).toBe('3.5 Flash Lite (gemini)');
  });
  it('a saved model whose label carries the mark loses it too, then gets the suffix', () => {
    const labelled = { gemini: [{ value: 'g-fast', label: 'Fast' }, { value: 'g-old', label: 'Old (default)' }] };
    expect(explorationModelOptions(labelled, { debateTiers: { basic: { gemini: 'g-fast' } } }, 'g-old').at(-1)?.label).toBe('Old (gemini) (saved choice)');
  });
});
