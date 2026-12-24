// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1515: characterisation of the "Custom model" select (taken on the code before it moved onto the shared flat model select):
// the options are every backend's models in registry order, each labelled "<label> (<backend>)", with no title attribute; the
// select starts on the store's model; choosing one is what Start passes as effectiveModel; unchecked it shows the current model text.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { SituationDebatePanel } from './SituationDebatePanel';
import type { SituationNode } from '../../types/taxonomy';
import { topicWrapper } from '../../topic/testing';

const h = vi.hoisted(() => ({
  create: vi.fn(),
  setActiveTab: vi.fn(),
  open: vi.fn(),
  models: {
    gemini: [{ value: 'gemini-flash', label: 'Gemini Flash', title: 'fast one' }, { value: 'gemini-pro', label: 'Gemini Pro' }],
    claude: [{ value: 'claude-haiku', label: 'Claude Haiku' }],
    ollama: [],
    groq: [{ value: 'llama-70b', label: 'Llama 70B' }],
  } as Record<string, Array<{ value: string; label: string; title?: string }>>,
}));

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../../hooks/useDebateStore', () => {
  const useDebateStore = (selector: (s: Record<string, unknown>) => unknown) => selector({ loadDebate: vi.fn(), createSituationDebate: h.create, activeDebate: null });
  useDebateStore.getState = () => ({ activeDebate: null });
  useDebateStore.subscribe = () => () => {};
  return { useDebateStore };
});
vi.mock('../../hooks/useTaxonomyStore', () => ({
  MODELS_BY_BACKEND: h.models,
  useTaxonomyStore: () => ({ geminiModel: 'claude-haiku', setActiveTab: h.setActiveTab }),
}));
vi.mock('../../hooks/useAnonDebatesOff', () => ({ useAnonDebatesOff: () => false }));
vi.mock('@bridge', () => ({ api: { openDebateWindow: h.open } }));

const node = { id: 'sit-007', label: 'Test situation', debate_refs: [] } as unknown as SituationNode;

function customSelect(): HTMLSelectElement {
  fireEvent.click(screen.getByLabelText('Custom model'));
  return document.querySelector('select.sit-debate-model-select') as HTMLSelectElement;
}

describe('SituationDebatePanel custom model select (characterisation, t/1515)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.create.mockResolvedValue(undefined);
    h.open.mockResolvedValue(undefined);
  });

  it('shows the current model as text and no select until Custom model is checked', () => {
    render(<SituationDebatePanel node={node} />, { wrapper: topicWrapper() });
    expect(document.querySelector('select.sit-debate-model-select')).toBeNull();
    expect(document.querySelector('.sit-debate-model-current')?.textContent).toBe('claude-haiku');
  });

  it('lists every backend\'s models in registry order, labelled with the backend, with no title attribute', () => {
    render(<SituationDebatePanel node={node} />, { wrapper: topicWrapper() });
    const select = customSelect();
    const opts = Array.from(select.options);
    expect(opts.map(o => [o.value, o.textContent])).toEqual([
      ['gemini-flash', 'Gemini Flash (gemini)'],
      ['gemini-pro', 'Gemini Pro (gemini)'],
      ['claude-haiku', 'Claude Haiku (claude)'],
      ['llama-70b', 'Llama 70B (groq)'],
    ]);
    expect(opts.every(o => !o.hasAttribute('title'))).toBe(true);
    expect(select.hasAttribute('id')).toBe(false);
    expect(select.className).toBe('sit-debate-model-select');
  });

  it('starts on the store model and the checkbox hides the current-model text', () => {
    render(<SituationDebatePanel node={node} />, { wrapper: topicWrapper() });
    const select = customSelect();
    expect(select.value).toBe('claude-haiku');
    expect(document.querySelector('.sit-debate-model-current')).toBeNull();
  });

  it('Start passes the chosen model as effectiveModel, and undefined when Custom model is off', async () => {
    render(<SituationDebatePanel node={node} />, { wrapper: topicWrapper() });
    const select = customSelect();
    fireEvent.change(select, { target: { value: 'llama-70b' } });
    expect(select.value).toBe('llama-70b');
    fireEvent.click(screen.getByText('Start Situation Debate'));
    await waitFor(() => expect(h.create).toHaveBeenCalledWith('sit-007', expect.objectContaining({ effectiveModel: 'llama-70b' })));

    h.create.mockClear();
    fireEvent.click(screen.getByLabelText('Custom model'));
    fireEvent.click(screen.getByText('Start Situation Debate'));
    await waitFor(() => expect(h.create).toHaveBeenCalledWith('sit-007', expect.objectContaining({ effectiveModel: undefined })));
  });
});
