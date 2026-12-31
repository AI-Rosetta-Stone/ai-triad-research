// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi } from 'vitest';

const registry = vi.hoisted(() => ({
  backends: [{ id: 'claude', label: 'Claude' }, { id: 'openai', label: 'OpenAI' }, { id: 'gemini', label: 'Gemini' }],
  models: [
    { id: 'claude-a', label: 'Claude A', backend: 'claude', draft_test: 'passed', picker: {} },
    { id: 'openai-b', label: 'GPT B', backend: 'openai', draft_test: 'untested', picker: {} },
    { id: 'gemini-c', label: 'Gemini C', backend: 'gemini', draft_test: 'untested', picker: {} },
    { id: 'gemini-small', label: 'Small', backend: 'gemini', picker: {} },
  ],
}));
vi.mock('../../../../ai-models.json', () => ({ default: registry }));
vi.mock('../components/debate/draftParts.flag', () => ({ DRAFT_PARTS_ENABLED: true }));

const { draftModelOff, draftUntestedNote, draftModelRemedy, existingDraftRemedy } = await import('./draftModel');

function withModels(models: typeof registry.models, run: () => void): void {
  const before = registry.models;
  registry.models = models;
  try { run(); } finally { registry.models = before; }
}

describe('draftModel (t/3868)', () => {
  it('turns off a model with no mark and one the registry does not hold', () => {
    expect(['claude-a', 'openai-b', 'gemini-small', 'ollama:mine'].map(draftModelOff)).toEqual([false, false, true, true]);
  });

  it('notes an untested model, and only that', () => {
    expect(draftUntestedNote('openai-b')).toContain('tested Test my draft with GPT B');
    expect(draftUntestedNote('claude-a')).toBeUndefined();
  });

  it('names every company that has an allowed model', () => {
    expect(draftModelRemedy('gemini-small', {})).toEqual({ kind: 'key', companies: 'Claude, OpenAI or Gemini' });
  });

  it('names a company without the product name in brackets (t/3887)', () => {
    const before = registry.backends;
    registry.backends = before.map(b => (b.id === 'openai' ? { ...b, label: 'OpenAI (GPT)' } : b));
    try {
      expect(draftModelRemedy('gemini-small', {})).toEqual({ kind: 'key', companies: 'Claude, OpenAI or Gemini' });
    } finally { registry.backends = before; }
  });

  it('prefers the model\u2019s own company to one listed earlier', () => {
    expect(draftModelRemedy('gemini-small', { claude: true, gemini: true })).toMatchObject({ model: 'gemini-c' });
  });

  it('offers a tested model before an untested one listed earlier (t/3887)', () => {
    const passedLast = [...registry.models, { id: 'gemini-d', label: 'Gemini D', backend: 'gemini', draft_test: 'passed', picker: {} }];
    withModels(passedLast, () => {
      expect(draftModelRemedy('gemini-small', { gemini: true })).toMatchObject({ model: 'gemini-d' });
      expect(existingDraftRemedy('gemini-small', { gemini: true })).toMatchObject({ model: 'gemini-d' });
      // Across companies too: Claude A passed, GPT B is untested.
      expect(draftModelRemedy('ollama:mine', { openai: true, gemini: true })).toMatchObject({ model: 'gemini-d' });
    });
  });

  it.each(['moonshot', 'deepseek'])('never suggests moving a draft to %s from another company (t/3887)', (backend) => {
    withModels([{ id: 'far-a', label: 'Far A', backend, draft_test: 'untested', picker: {} }, ...registry.models], () => {
      expect(draftModelRemedy('gemini-small', { [backend]: true })).toEqual({ kind: 'key', companies: 'Claude, OpenAI or Gemini' });
      expect(draftModelRemedy('gemini-small', { [backend]: true, openai: true })).toMatchObject({ model: 'openai-b' });
      expect(existingDraftRemedy('ollama:mine', {})).toEqual({ kind: 'new-debate', companies: 'Claude, OpenAI or Gemini' });
    });
  });

  it.each(['moonshot', 'deepseek'])('offers a %s author an allowed model of that same company (t/3887)', (backend) => {
    withModels([
      { id: 'far-small', label: 'Far small', backend, picker: {} },
      { id: 'far-a', label: 'Far A', backend, draft_test: 'untested', picker: {} },
      ...registry.models,
    ], () => {
      expect(draftModelRemedy('far-small', { [backend]: true, claude: true })).toMatchObject({ model: 'far-a' });
      expect(existingDraftRemedy('far-small', { [backend]: true })).toMatchObject({ model: 'far-a' });
    });
  });

  it('keeps an existing debate with its company', () => {
    expect(existingDraftRemedy('gemini-small', { claude: true })).toEqual({ kind: 'key', companies: 'Gemini' });
    expect(existingDraftRemedy('ollama:mine', { claude: true })).toEqual({ kind: 'new-debate', companies: 'Claude, OpenAI or Gemini' });
  });

  it('names no new company when the switch stays with the same one', () => {
    expect(draftModelRemedy('gemini-small', { gemini: true })).toEqual({ kind: 'switch', model: 'gemini-c', label: 'Gemini C' });
  });
});
