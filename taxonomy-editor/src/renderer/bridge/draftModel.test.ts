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

  it('prefers the model\u2019s own company to one listed earlier', () => {
    expect(draftModelRemedy('gemini-small', { claude: true, gemini: true })).toMatchObject({ model: 'gemini-c' });
  });

  it('keeps an existing debate with its company', () => {
    expect(existingDraftRemedy('gemini-small', { claude: true })).toEqual({ kind: 'key', companies: 'Gemini' });
    expect(existingDraftRemedy('ollama:mine', { claude: true })).toEqual({ kind: 'new-debate', companies: 'Claude, OpenAI or Gemini' });
  });

  it('names no new company when the switch stays with the same one', () => {
    expect(draftModelRemedy('gemini-small', { gemini: true })).toEqual({ kind: 'switch', model: 'gemini-c', label: 'Gemini C' });
  });
});
