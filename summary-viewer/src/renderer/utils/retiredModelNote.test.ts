// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3880: the visible note for a saved retired model id. Design's wording (p/426): display names with the
// id as fallback, and a company line only when the replacement changes provider.
import { describe, expect, it } from 'vitest';
import { buildRetiredModelNote, type RetiredNoteCatalog } from './retiredModelNote';

function makeCatalog(over: Partial<RetiredNoteCatalog> = {}): RetiredNoteCatalog {
  return {
    models: [
      { id: 'openai-gpt-6.1-terra', label: 'GPT-6.1 Terra', backend: 'openai' },
      { id: 'moonshot-kimi-k3.1-pro', label: 'Kimi K3.1 Pro', backend: 'moonshot' },
    ],
    backends: [
      { id: 'openai', label: 'OpenAI' },
      { id: 'moonshot', label: 'Moonshot (Kimi)' },
    ],
    retiredModels: {
      'openai-gpt-4.1': 'openai-gpt-6.1-terra',
      'openai-gpt-4.1-mini': 'moonshot-kimi-k3.1-pro',
    },
    knownIds: new Set(['openai-gpt-6.1-terra', 'moonshot-kimi-k3.1-pro']),
    ...over,
  };
}

describe('t/3880 buildRetiredModelNote', () => {
  it('says nothing when the saved id is still known', () => {
    expect(buildRetiredModelNote('openai-gpt-6.1-terra', 'openai', makeCatalog())).toBeNull();
  });

  it('says nothing when the catalog names no replacement (the field predates it)', () => {
    expect(buildRetiredModelNote('openai-gpt-4.1', 'openai', makeCatalog({ retiredModels: {} }))).toBeNull();
  });

  it('says nothing when the named replacement is not in the catalog', () => {
    const catalog = makeCatalog();
    catalog.retiredModels['openai-gpt-4.1'] = 'some-model-that-came-back-wrong';
    expect(buildRetiredModelNote('openai-gpt-4.1', 'openai', catalog)).toBeNull();
  });

  it('says nothing with no saved model', () => {
    expect(buildRetiredModelNote(null, 'openai', makeCatalog())).toBeNull();
  });

  it('names both models by display name and adds no company line within one provider', () => {
    const catalog = makeCatalog({ retiredModels: { 'openai-gpt-4.1': 'openai-gpt-6.1-terra' } });
    // The retired id has no display name left in the catalog, so it falls back to the id; the replacement keeps its label.
    expect(buildRetiredModelNote('openai-gpt-4.1', 'openai', catalog))
      .toBe('openai-gpt-4.1 has been retired. Using GPT-6.1 Terra instead.');
  });

  it('falls back to the id for a display name the catalog no longer carries', () => {
    const catalog = makeCatalog({ retiredModels: { 'openai-gpt-4.1-mini': 'openai-gpt-6.1-terra' } });
    expect(buildRetiredModelNote('openai-gpt-4.1-mini', 'openai', catalog))
      .toBe('openai-gpt-4.1-mini has been retired. Using GPT-6.1 Terra instead.');
  });

  it('keeps the old display name when the store kept the retired label (t/3880)', () => {
    // Quality review on #9238: the real registry keeps retired entries for names and prices, but the
    // picker list drops them - the store carries their display names so the note still names the old model.
    const catalog = makeCatalog({
      retiredModels: { 'openai-gpt-4.1': 'openai-gpt-6.1-terra' },
      retiredLabels: { 'openai-gpt-4.1': 'GPT 4.1' },
    });
    expect(buildRetiredModelNote('openai-gpt-4.1', 'openai', catalog))
      .toBe('GPT 4.1 has been retired. Using GPT-6.1 Terra instead.');
  });

  it('adds the company line when the replacement changes provider', () => {
    const catalog = makeCatalog({ retiredModels: { 'openai-gpt-4.1-mini': 'moonshot-kimi-k3.1-pro' } });
    expect(buildRetiredModelNote('openai-gpt-4.1-mini', 'openai', catalog))
      .toBe('openai-gpt-4.1-mini has been retired. Using Kimi K3.1 Pro instead. Your text now goes to Moonshot.');
  });
});