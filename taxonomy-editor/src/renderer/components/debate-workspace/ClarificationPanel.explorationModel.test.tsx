// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1515: characterisation of the "Exploration model" select in the Debate options popover (taken on the code before it
// moved onto the shared flat model select). The options are the models of the registry's debateTiers.basic (t/2105; it was the
// models matching /flash|haiku|llama/i over "<label> (<backend>)" before); with none of them listed, the first three models of all;
// labels carry the "(backend)" suffix; no title attribute.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { renderWithTopic as render } from '../../topic/testing';

const h = vi.hoisted(() => ({
  models: {} as Record<string, Array<{ value: string; label: string; title?: string }>>,
  setExplorationModel: vi.fn(),
  exploration: '' as string,
}));

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../../hooks/useAnonDebatesOff', () => ({ useAnonDebatesOff: () => false }));
vi.mock('react-markdown', () => ({ default: ({ children }: { children: string }) => <div>{children}</div> }));
vi.mock('remark-gfm', () => ({ default: {} }));
vi.mock('./utils', () => ({ speakerLabel: (s: string) => s, fixMarkdownLinks: (s: string) => s }));
vi.mock('./TopicCritique', () => ({ TopicCritiqueCard: () => null, DIMENSION_LABELS: {}, RATING_COLORS: {} }));
vi.mock('../../utils/lineageMatcher', () => ({ lineageMarkdownComponents: {} }));
vi.mock('zustand/react/shallow', () => ({ useShallow: (fn: unknown) => fn }));
vi.mock('../../hooks/useTaxonomyStore', () => ({
  MODELS_BY_BACKEND: h.models,
  useTaxonomyStore: (sel: (s: Record<string, unknown>) => unknown) => sel({ getLabelForId: (i: string) => i }),
}));

const debate = {
  id: 'd1', phase: 'clarification', transcript: [], topic: { original: 'T', final: 'T', refined: null, background: '' },
  active_povers: ['safetyist'], user_is_pover: false, source_type: 'topic', source_ref: '', source_content: '', audience: 'policymakers',
  adaptive_staging: {},
};
const mockStore = (): Record<string, unknown> => ({
  activeDebate: debate, debateGenerating: null, debateError: null, topicCritiqueLoading: false,
  runClarification: vi.fn(), beginDebate: vi.fn(), runOpeningStatements: vi.fn(),
  initialCrossRespondRounds: 1, setInitialCrossRespondRounds: vi.fn(), openingOrder: [], setOpeningOrder: vi.fn(),
  toggleStepMode: vi.fn(), explorationModel: h.exploration, setExplorationModel: h.setExplorationModel, runTopicCritique: vi.fn(),
  reEvaluateSuggestedTopic: vi.fn(), updateTopic: vi.fn(),
  createDebate: vi.fn(), loadDebate: vi.fn(), updatePhase: vi.fn(), saveDebate: vi.fn(),
});
vi.mock('../../hooks/useDebateStore', () => ({
  useDebateStore: Object.assign((sel: (s: unknown) => unknown) => sel(mockStore()), { getState: () => mockStore() }),
}));
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });

import { ClarificationActions } from './ClarificationPanel';

function setModels(m: typeof h.models): void {
  for (const k of Object.keys(h.models)) delete h.models[k];
  Object.assign(h.models, m);
}
function openSelect(): HTMLSelectElement {
  fireEvent.click(screen.getByRole('button', { name: /Debate options/i }));
  const section = screen.getByText('Exploration model').closest('.debate-options-section') as HTMLElement;
  return section.querySelector('select') as HTMLSelectElement;
}
const pairs = (s: HTMLSelectElement) => Array.from(s.options).map(o => [o.value, o.textContent]);

beforeEach(() => { vi.clearAllMocks(); h.exploration = ''; });

describe('ClarificationPanel exploration model select (characterisation, t/1515)', () => {
  it('lists the debateTiers.basic models of every backend in registry order with the backend suffix, and no title (t/2105)', () => {
    setModels({
      gemini: [{ value: 'gemini-3.5-flash-lite', label: 'Gemini Flash', title: 'fast' }, { value: 'gemini-pro', label: 'Gemini Pro' }],
      claude: [{ value: 'claude-opus', label: 'Claude Opus' }, { value: 'claude-haiku-4-5', label: 'Claude Haiku' }],
      groq: [{ value: 'llama-70b', label: 'Llama 70B' }],
    });
    render(<ClarificationActions />);
    const s = openSelect();
    expect(pairs(s)).toEqual([
      ['gemini-3.5-flash-lite', 'Gemini Flash (gemini)'],
      ['claude-haiku-4-5', 'Claude Haiku (claude)'],
    ]);
    expect(Array.from(s.options).every(o => !o.hasAttribute('title'))).toBe(true);
    expect(s.className).toBe('');
    expect(s.hasAttribute('id')).toBe(false);
  });

  it('no longer matches text: a flash/haiku/llama label or an ollama backend name does not make a model cheap (t/2105)', () => {
    setModels({
      claude: [{ value: 'claude-opus', label: 'Claude Opus' }],
      gemini: [{ value: 'gemini-3.5-flash-lite', label: 'Flash Lite' }, { value: 'gemini-3.8-flash', label: 'Flash' }],
      ollama: [{ value: 'ollama-gemma4-e4b-it-q4-k-m', label: 'Gemma' }, { value: 'qwen', label: 'Qwen' }, { value: 'mistral', label: 'Mistral' }],
    });
    render(<ClarificationActions />);
    expect(pairs(openSelect())).toEqual([['gemini-3.5-flash-lite', 'Flash Lite (gemini)'], ['ollama-gemma4-e4b-it-q4-k-m', 'Gemma (ollama)']]);
  });

  it('a saved model that is not in the list stays selected and shown, and nothing is switched (t/2105)', () => {
    h.exploration = 'gemini-3.8-flash';
    setModels({ gemini: [{ value: 'gemini-3.5-flash-lite', label: 'Flash Lite' }, { value: 'gemini-3.8-flash', label: '3.8 Flash' }] });
    render(<ClarificationActions />);
    const s = openSelect();
    expect(pairs(s)).toEqual([['gemini-3.5-flash-lite', 'Flash Lite (gemini)'], ['gemini-3.8-flash', '3.8 Flash (gemini) (saved choice)']]);
    expect(s.value).toBe('gemini-3.8-flash');
    expect(h.setExplorationModel).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /Debate options/i }).textContent).toContain('3.8 Flash');
  });

  it('a model saved later (the store changes after the first render) is added to the list too', () => {
    setModels({ gemini: [{ value: 'gemini-3.5-flash-lite', label: 'Flash Lite' }, { value: 'gemini-3.8-flash', label: '3.8 Flash' }] });
    const { rerender } = render(<ClarificationActions />);
    expect(pairs(openSelect())).toEqual([['gemini-3.5-flash-lite', 'Flash Lite (gemini)']]);
    h.exploration = 'gemini-3.8-flash';
    rerender(<ClarificationActions />);
    const s = (screen.getByText('Exploration model').closest('.debate-options-section') as HTMLElement).querySelector('select') as HTMLSelectElement;
    expect(s.value).toBe('gemini-3.8-flash');
    expect(pairs(s).map(p => p[0])).toEqual(['gemini-3.5-flash-lite', 'gemini-3.8-flash']);
  });

  it('with nothing saved the first basic-tier model is selected', () => {
    setModels({ claude: [{ value: 'claude-haiku-4-5', label: 'Haiku' }], gemini: [{ value: 'gemini-3.5-flash-lite', label: 'Flash Lite' }] });
    render(<ClarificationActions />);
    expect(openSelect().value).toBe('claude-haiku-4-5');
  });

  it('falls back to the first three models of all backends when none is cheap', () => {
    setModels({
      claude: [{ value: 'opus', label: 'Opus' }, { value: 'sonnet', label: 'Sonnet' }],
      gemini: [{ value: 'pro', label: 'Pro' }, { value: 'ultra', label: 'Ultra' }],
    });
    render(<ClarificationActions />);
    expect(pairs(openSelect())).toEqual([['opus', 'Opus (claude)'], ['sonnet', 'Sonnet (claude)'], ['pro', 'Pro (gemini)']]);
  });

  it('shows the stored exploration model, else the first option, and a change calls setExplorationModel', () => {
    setModels({ gemini: [{ value: 'gemini-3.5-flash-lite', label: 'Flash A' }, { value: 'claude-haiku-4-5', label: 'Flash B' }] });
    render(<ClarificationActions />);
    const s = openSelect();
    expect(s.value).toBe('gemini-3.5-flash-lite');
    fireEvent.change(s, { target: { value: 'claude-haiku-4-5' } });
    expect(h.setExplorationModel).toHaveBeenCalledWith('claude-haiku-4-5');
  });

  it('the stored model is the selected one, and the summary names it without its backend', () => {
    h.exploration = 'claude-haiku-4-5';
    setModels({ gemini: [{ value: 'gemini-3.5-flash-lite', label: 'Flash A' }, { value: 'claude-haiku-4-5', label: 'Flash B' }] });
    render(<ClarificationActions />);
    expect(screen.getByRole('button', { name: /Debate options/i }).textContent).toContain('Flash B');
    expect(screen.getByRole('button', { name: /Debate options/i }).textContent).not.toContain('(gemini)');
    expect(openSelect().value).toBe('claude-haiku-4-5');
  });
});
