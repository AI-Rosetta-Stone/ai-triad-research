// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1515: characterisation of the "Exploration model" select in the Debate options popover (taken on the code before it
// moved onto the shared flat model select). The options are the "cheap" models of every backend: a model is cheap when
// "<label> (<backend>)" matches /flash|haiku|llama/i (so every model of an "ollama" backend matches through its backend name,
// a quirk kept as is); with none matching, the first three models of all; labels carry the "(backend)" suffix; no title attribute.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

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
  it('lists the flash/haiku/llama models of every backend in registry order with the backend suffix, and no title', () => {
    setModels({
      gemini: [{ value: 'gemini-flash', label: 'Gemini Flash', title: 'fast' }, { value: 'gemini-pro', label: 'Gemini Pro' }],
      claude: [{ value: 'claude-opus', label: 'Claude Opus' }, { value: 'claude-haiku', label: 'Claude Haiku' }],
      groq: [{ value: 'llama-70b', label: 'Llama 70B' }],
    });
    render(<ClarificationActions />);
    const s = openSelect();
    expect(pairs(s)).toEqual([
      ['gemini-flash', 'Gemini Flash (gemini)'],
      ['claude-haiku', 'Claude Haiku (claude)'],
      ['llama-70b', 'Llama 70B (groq)'],
    ]);
    expect(Array.from(s.options).every(o => !o.hasAttribute('title'))).toBe(true);
    expect(s.className).toBe('');
    expect(s.hasAttribute('id')).toBe(false);
  });

  it('matches on the label WITH the backend suffix: every model of an ollama backend counts as cheap', () => {
    setModels({
      claude: [{ value: 'claude-opus', label: 'Claude Opus' }],
      ollama: [{ value: 'qwen', label: 'Qwen' }, { value: 'mistral', label: 'Mistral' }],
    });
    render(<ClarificationActions />);
    expect(pairs(openSelect())).toEqual([['qwen', 'Qwen (ollama)'], ['mistral', 'Mistral (ollama)']]);
  });

  it('is case-insensitive on the match', () => {
    setModels({ x: [{ value: 'a', label: 'FLASH Lite' }, { value: 'b', label: 'Plain' }] });
    render(<ClarificationActions />);
    expect(pairs(openSelect())).toEqual([['a', 'FLASH Lite (x)']]);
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
    setModels({ gemini: [{ value: 'g1', label: 'Flash A' }, { value: 'g2', label: 'Flash B' }] });
    render(<ClarificationActions />);
    const s = openSelect();
    expect(s.value).toBe('g1');
    fireEvent.change(s, { target: { value: 'g2' } });
    expect(h.setExplorationModel).toHaveBeenCalledWith('g2');
  });

  it('the stored model is the selected one, and the summary names it without its backend', () => {
    h.exploration = 'g2';
    setModels({ gemini: [{ value: 'g1', label: 'Flash A' }, { value: 'g2', label: 'Flash B' }] });
    render(<ClarificationActions />);
    expect(screen.getByRole('button', { name: /Debate options/i }).textContent).toContain('Flash B');
    expect(screen.getByRole('button', { name: /Debate options/i }).textContent).not.toContain('(gemini)');
    expect(openSelect().value).toBe('g2');
  });
});
