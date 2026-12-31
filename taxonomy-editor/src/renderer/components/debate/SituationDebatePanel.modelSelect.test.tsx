// @vitest-environment jsdom
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3893: the situation debate's "Custom model" is a company, then a model, with Ollama listed; what Start passes as effectiveModel.

import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({
  create: vi.fn(),
  tier: null as null | { level: string; serverProvidedKey?: boolean; allowedBackends: string[] },
  keys: ['gemini', 'claude'] as string[],
  local: [] as string[],
  tierLoading: false,
  anonymous: false,
  keysPending: false,
}));

const reg = vi.hoisted(() => {
  const AI_BACKENDS = [{ value: 'gemini', label: 'Gemini' }, { value: 'claude', label: 'Claude' }, { value: 'groq', label: 'Groq' }, { value: 'ollama', label: 'Ollama' }];
  const MODELS_BY_BACKEND = {
    gemini: [{ value: 'gemini-flash', label: 'Gemini Flash' }],
    claude: [{ value: 'claude-haiku', label: 'Claude Haiku' }],
    groq: [{ value: 'groq-llama', label: 'Llama' }],
    ollama: [],
  };
  const DEFAULT_MODELS = { gemini: 'gemini-flash', claude: 'claude-haiku', groq: 'groq-llama' };
  return { AI_BACKENDS, MODELS_BY_BACKEND, DEFAULT_MODELS, initAIModels: () => Promise.resolve() };
});
const entry = vi.hoisted(() => (name: string) => ({ id: `ollama:abc:${name}`, apiModelId: name, backend: 'ollama' as const, baseUrl: 'http://localhost:11434', label: name, supportsTools: false as const, contextWindow: 8192 }));

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('@bridge', () => ({ api: {
  openDebateWindow: () => Promise.resolve(undefined),
  hasApiKey: (b: string) => (h.keysPending ? new Promise<boolean>(() => {}) : Promise.resolve(h.keys.includes(b))),
  listOllamaModels: () => Promise.resolve({ models: h.local.map(entry) }),
  getPreferences: () => Promise.resolve({}),
  refreshAIModels: () => Promise.resolve(),
} }));
vi.mock('../../hooks/useDebateStore', () => {
  const useDebateStore = (selector: (s: Record<string, unknown>) => unknown) => selector({ loadDebate: vi.fn(), createSituationDebate: h.create, activeDebate: null });
  useDebateStore.getState = () => ({ activeDebate: null });
  useDebateStore.subscribe = () => () => {};
  return { useDebateStore };
});
vi.mock('../../hooks/useTaxonomyStore', () => ({ ...reg, useTaxonomyStore: () => ({ geminiModel: 'claude-haiku', setActiveTab: vi.fn() }) }));
vi.mock('../../hooks/useTaxonomyStore/slices/settingsSlice', () => reg);
vi.mock('../../hooks/useSettingsDialog', () => ({ useSettingsDialog: (pick: (s: unknown) => unknown) => pick({ open: vi.fn() }) }));
vi.mock('../../hooks/useTierInfo', () => ({ useTierInfo: () => ({ tier: h.tier, loading: h.tierLoading, refresh: vi.fn() }) }));
vi.mock('../../hooks/useAuthStatus', () => ({ useAuthStatus: () => ({ anonymous: h.anonymous }) }));
vi.mock('../../hooks/useAnonDebatesOff', () => ({ useAnonDebatesOff: () => false }));

import { clearOllamaModelsCache } from '../../hooks/useAvailableModels';
import { topicWrapper } from '../../topic/testing';
import { SituationDebatePanel } from './SituationDebatePanel';
import { NO_CHOICES } from './SituationModelChoice';
import { FREE_KEY_LINE_SIGNED_IN, FREE_KEY_LINE_SIGNED_OUT } from '../debate-workspace/SynthesisModelChoice';
import type { SituationNode } from '../../types/taxonomy';

const node = { id: 'sit-007', label: 'Test situation', debate_refs: [] } as unknown as SituationNode;
const show = () => render(<SituationDebatePanel node={node} />, { wrapper: topicWrapper() });
const box = () => screen.getByLabelText('Custom model');
const select = (name: 'Company' | 'Model') => screen.getByRole('combobox', { name }) as HTMLSelectElement;
const pick = (name: 'Company' | 'Model', value: string) => fireEvent.change(select(name), { target: { value } });
const start = () => screen.getByRole('button', { name: 'Start Situation Debate' });
const started = () => waitFor(() => expect(h.create).toHaveBeenCalled()).then(() => h.create.mock.calls.at(-1)![1] as { effectiveModel?: string });
const open = async () => { show(); fireEvent.click(box()); await screen.findByRole('combobox', { name: 'Company' }); };

beforeEach(() => { h.tierLoading = false; h.anonymous = false; h.keysPending = false; h.tier = null; h.keys = ['gemini', 'claude']; h.local = []; h.create.mockReset(); h.create.mockResolvedValue(undefined); clearOllamaModelsCache(); });
afterEach(() => { cleanup(); vi.unstubAllEnvs(); });

describe('SituationDebatePanel custom model (t/3893)', () => {
  it('shows the current model as text, and no picker, until Custom model is checked', () => {
    show();
    expect(screen.queryByRole('combobox', { name: 'Company' })).toBeNull();
    expect(document.querySelector('.sit-debate-model-current')?.textContent).toBe('claude-haiku');
  });

  it('lists companies with a saved key and Ollama, opening on the current model', async () => {
    await open();
    expect([...select('Company').options].map(o => o.value)).toEqual(['gemini', 'claude', 'ollama']);
    expect(select('Company').value).toBe('claude');
    expect(select('Model').value).toBe('claude-haiku');
    expect(screen.getByText('Runs on your own Claude key.')).toBeTruthy();
  });

  it('Start runs the chosen model, and no override once the box is unticked; ticking again keeps the choice', async () => {
    await open();
    pick('Company', 'gemini');
    await waitFor(() => expect(select('Model').value).toBe('gemini-flash'));
    fireEvent.click(start());
    expect((await started()).effectiveModel).toBe('gemini-flash');

    cleanup();
    h.create.mockClear();
    await open();
    pick('Company', 'gemini');
    fireEvent.click(box());
    fireEvent.click(start());
    expect((await started()).effectiveModel).toBeUndefined();
    fireEvent.click(box());
    await waitFor(() => expect(select('Company').value).toBe('gemini'));
  });

  it('runs an installed Ollama model by its own id', async () => {
    h.local = ['qwen:7b'];
    await open();
    pick('Company', 'ollama');
    await waitFor(() => expect(start()).toBeEnabled());
    expect(screen.getByText('Runs on your Ollama server.')).toBeTruthy();
    fireEvent.click(start());
    expect((await started()).effectiveModel).toBe('ollama:abc:qwen:7b');
  });

  it('holds Start while Ollama has no model to run', async () => {
    await open();
    pick('Company', 'ollama');
    await waitFor(() => expect(start()).toBeDisabled());
    expect(start().getAttribute('aria-describedby')).toBe('sit-debate-model-state');
  });

  it('holds Start and says why when there is no company to offer', async () => {
    h.keys = [];
    vi.stubEnv('VITE_TARGET', 'web'); // no Ollama there
    show();
    fireEvent.click(box());
    expect(await screen.findByText(NO_CHOICES)).toBeTruthy();
    expect(start()).toBeDisabled();
  });

  it('on the free key, says so and starts without an override', async () => {
    h.tier = { level: 'free', serverProvidedKey: true, allowedBackends: ['gemini'] };
    show();
    fireEvent.click(box());
    expect(screen.getByText((_, el) => el?.tagName === 'P' && !!el.textContent?.includes(FREE_KEY_LINE_SIGNED_IN.split('.')[0]))).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: 'Company' })).toBeNull();
    fireEvent.click(start());
    expect((await started()).effectiveModel).toBeUndefined();
  });

  it('holds Start while the account check is still loading', () => {
    h.tierLoading = true;
    show();
    fireEvent.click(box());
    expect(screen.queryByRole('combobox', { name: 'Company' })).toBeNull();
    expect(start()).toBeDisabled();
  });

  it('holds Start, and says it is checking, while the key check is unanswered', async () => {
    h.keysPending = true;
    show();
    fireEvent.click(box());
    expect(await screen.findByText('Checking which models you can use…')).toBeTruthy();
    expect(start()).toBeDisabled();
    expect(start().getAttribute('aria-describedby')).toBe('sit-debate-model-state');
  });

  it('does not list a company outside the allowed backends, even with its key saved', async () => {
    h.keys = ['gemini', 'claude', 'groq'];
    h.tier = { level: 'byok', allowedBackends: ['claude', 'groq'] };
    await open();
    expect([...select('Company').options].map(o => o.value)).toEqual(['claude', 'groq', 'ollama']);
  });

  it('shows a visitor the signed-out line, and does not hold Start', async () => {
    h.anonymous = true;
    show();
    fireEvent.click(box());
    expect(screen.getByText((_, el) => el?.tagName === 'P' && !!el.textContent?.includes(FREE_KEY_LINE_SIGNED_OUT.split('.')[0]))).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: 'Company' })).toBeNull();
    expect(start()).toBeEnabled();
    fireEvent.click(start());
    expect((await started()).effectiveModel).toBeUndefined();
  });
});
