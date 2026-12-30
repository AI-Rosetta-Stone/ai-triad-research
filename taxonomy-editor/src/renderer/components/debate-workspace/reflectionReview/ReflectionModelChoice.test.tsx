// @vitest-environment jsdom
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  requestReflections: vi.fn(),
  tier: { tier: null as null | { level: string; serverProvidedKey: boolean }, loading: false },
  choices: [{ value: 'claude-x', label: 'Claude X (claude)', backend: 'claude' }, { value: 'ollama:q', label: 'Q (ollama)', backend: 'ollama' }],
}));

vi.mock('../../../hooks/useDebateStore', () => ({
  useDebateStore: (pick: (s: unknown) => unknown) => pick({ debateGenerating: null, requestReflections: h.requestReflections }),
}));
vi.mock('../../../hooks/useTaxonomyStore', () => ({ AI_BACKENDS: [{ value: 'claude', label: 'Anthropic' }] }));
vi.mock('../../../hooks/useTierInfo', () => ({ useTierInfo: () => h.tier }));
vi.mock('../../../hooks/useAuthStatus', () => ({ useAuthStatus: () => null }));
vi.mock('../SynthesisModelChoice', () => ({ useModelChoices: () => h.choices }));

import { FREE_KEY_REFLECTIONS, ReflectionModelChoice } from './ReflectionModelChoice';

const open = (hasResults = true) => {
  render(<ReflectionModelChoice hasResults={hasResults} />);
  fireEvent.click(screen.getByRole('button', { name: 'Write with another model…' }));
};
const pick = (value: string) => fireEvent.change(screen.getByRole('combobox'), { target: { value } });

beforeEach(() => { h.requestReflections.mockClear(); h.tier = { tier: null, loading: false }; });
afterEach(cleanup);

describe('ReflectionModelChoice (t/3827)', () => {
  it('runs nothing until a model is picked and confirmed, and says what is sent and replaced', () => {
    open();
    expect(screen.queryByRole('button', { name: /^Write with claude/i })).toBeNull();
    pick('claude-x');
    expect(screen.getByText(/to Anthropic, on your own key\. Replaces the suggestions you haven’t applied/)).toBeInTheDocument();
    expect(h.requestReflections).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /^Write with (?!another)/ }));
    expect(h.requestReflections).toHaveBeenCalledWith({ caller: 'panel-model', instructions: 'classic', writerModel: 'claude-x' });
    expect(screen.queryByRole('combobox')).toBeNull();
  });
  it('a local model sends nothing away, and with no results there is nothing to replace', () => {
    open(false);
    pick('ollama:q');
    expect(screen.getByText('Runs on your Ollama server.')).toBeInTheDocument();
  });
  it('offers no choice on a free key', () => {
    h.tier = { tier: { level: 'free', serverProvidedKey: true }, loading: false };
    open();
    expect(screen.getByText(FREE_KEY_REFLECTIONS)).toBeInTheDocument();
    expect(screen.queryByRole('combobox')).toBeNull();
  });
});
