// @vitest-environment jsdom
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3745 (Design t/3744#2): what the failed-synthesis banner offers, and what someone on the free key sees instead.

import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({
  tier: null as null | { level: string; serverProvidedKey?: boolean; allowedBackends: string[] },
  anonymous: false,
  keys: ['gemini', 'claude'] as string[],
  local: [] as string[],
  requestSynthesis: vi.fn(),
  setError: vi.fn(),
  /** The companies a draft in force allows, by model prefix; null when no draft is. */
  draft: null as string[] | null,
}));

vi.mock('../../bridge/draftConfinement', async original => ({
  ...(await original<Record<string, unknown>>()),
  isDraftConfined: () => h.draft !== null,
  draftMayCall: (m?: string) => h.draft === null || h.draft.some(company => !!m?.startsWith(company)),
}));

const reg = vi.hoisted(() => {
  const AI_BACKENDS = [{ value: 'gemini', label: 'Gemini' }, { value: 'claude', label: 'Claude' }, { value: 'groq', label: 'Groq' }, { value: 'ollama', label: 'Ollama' }];
  const MODELS_BY_BACKEND = {
    gemini: [{ value: 'gemini-flash-latest', label: 'Flash' }],
    claude: [{ value: 'claude-sonnet-5-6', label: 'Sonnet' }],
    groq: [{ value: 'groq-llama', label: 'Llama' }],
    ollama: [],
  };
  const DEFAULT_MODELS = { gemini: 'gemini-flash-latest', claude: 'claude-sonnet-5-6', groq: 'groq-llama' };
  return { AI_BACKENDS, MODELS_BY_BACKEND, DEFAULT_MODELS, initAIModels: () => Promise.resolve() };
});
const entry = vi.hoisted(() => (name: string) => ({ id: `ollama:abc:${name}`, apiModelId: name, backend: 'ollama' as const, baseUrl: 'http://localhost:11434', label: name, supportsTools: false as const, contextWindow: 8192 }));

vi.mock('@bridge', () => ({ api: {
  hasApiKey: (b: string) => Promise.resolve(h.keys.includes(b)),
  listOllamaModels: () => Promise.resolve({ models: h.local.map(entry) }),
  getPreferences: () => Promise.resolve({}),
  refreshAIModels: () => Promise.resolve(),
} }));
vi.mock('../../hooks/useDebateStore', () => ({ useDebateStore: { getState: () => ({ requestSynthesis: h.requestSynthesis, setError: h.setError, activeDebate: null }) } }));
vi.mock('../../hooks/useTaxonomyStore', () => reg);
vi.mock('../../hooks/useTaxonomyStore/slices/settingsSlice', () => reg);
vi.mock('../../hooks/useSettingsDialog', () => ({ useSettingsDialog: (pick: (s: unknown) => unknown) => pick({ open: vi.fn() }) }));
vi.mock('../../hooks/useTierInfo', () => ({ useTierInfo: () => ({ tier: h.tier, loading: false }) }));
vi.mock('../../hooks/useAuthStatus', () => ({ useAuthStatus: () => ({ anonymous: h.anonymous }) }));

import { clearOllamaModelsCache } from '../../hooks/useAvailableModels';
import { SynthesisModelChoice, FREE_KEY_LINE_SIGNED_IN, FREE_KEY_LINE_SIGNED_OUT, CUT_OFF_WITH_CHOICE, CUT_OFF_NO_CHOICE } from './SynthesisModelChoice';
import { SynthesisWriterLine } from './SynthesisWriterLine';

const failure = { debateId: 'd', model: 'gemini-flash-latest', chosen: false, cutOff: false, message: 'Synthesis failed: x' };
const show = (over: Partial<typeof failure> = {}, paused = false) => render(<SynthesisModelChoice failure={{ ...failure, ...over }} paused={paused} disabled={false} />);
const opener = () => screen.findByRole('button', { name: 'Use another model…' });
const select = (name: 'Company' | 'Model') => screen.getByRole('combobox', { name });
const optionsOf = (name: 'Company' | 'Model') => [...select(name).querySelectorAll('option')].map(o => o.getAttribute('value'));
const company = (value: string) => fireEvent.change(select('Company'), { target: { value } });
const run = () => screen.getByRole('button', { name: /^Run with/ });
const open = async () => { show(); fireEvent.click(await opener()); };

beforeEach(() => { h.tier = null; h.anonymous = false; h.keys = ['gemini', 'claude']; h.local = []; h.draft = null; h.requestSynthesis.mockReset(); h.setError.mockReset(); clearOllamaModelsCache(); });
afterEach(() => { cleanup(); vi.unstubAllEnvs(); });

describe('choosing another model after a failed synthesis', () => {
  it('lists companies with a saved key, never the failed model, and Ollama even with nothing on it', async () => {
    await open();
    expect(optionsOf('Company')).toEqual(['claude', 'ollama']); // gemini's only model is the one that failed
    expect(select('Model')).toHaveValue('claude-sonnet-5-6');
    expect(h.requestSynthesis).not.toHaveBeenCalled();
  });

  it('on a draft, lists only the chosen company (t/3938)', async () => {
    h.keys = ['gemini', 'claude', 'groq']; h.draft = ['groq'];
    await open();
    expect(optionsOf('Company')).toEqual(['groq']);
  });

  it("keeps to the tier's allowed backends", async () => {
    h.keys = ['gemini', 'claude', 'groq'];
    h.tier = { level: 'byok', allowedBackends: ['gemini', 'groq'] };
    await open();
    expect(optionsOf('Company')).toEqual(['groq', 'ollama']);
  });

  it('names the model and whose key pays before it runs, then runs that model only', async () => {
    await open();
    expect(screen.getByText('Uses your own Claude key. Starts again from the first step.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Run with .*Sonnet/ }));
    expect(h.setError).toHaveBeenCalledWith(null);
    expect(h.requestSynthesis).toHaveBeenCalledWith({ model: 'claude-sonnet-5-6' });
  });

  it("runs an Ollama model by its own id, and says it runs on the user's Ollama server, which need not be this computer", async () => {
    h.local = ['qwen:7b'];
    await open();
    company('ollama');
    await waitFor(() => expect(run()).toBeEnabled());
    expect(screen.getByText('Runs on your Ollama server. Starts again from the first step.')).toBeTruthy();
    fireEvent.click(run());
    expect(h.requestSynthesis).toHaveBeenCalledWith({ model: 'ollama:abc:qwen:7b' });
  });

  it('Escape closes the row and returns focus to the button', async () => {
    show();
    const button = await opener();
    fireEvent.click(button);
    expect(document.activeElement).toBe(select('Company'));
    fireEvent.keyDown(select('Company'), { key: 'Escape' });
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it('says where to go after a cut-off reply, with and without a choice', async () => {
    show({ cutOff: true });
    expect(await screen.findByText(CUT_OFF_WITH_CHOICE)).toBeTruthy();
    cleanup();
    h.keys = [];
    vi.stubEnv('VITE_TARGET', 'web'); // no Ollama there, so no company is left
    show({ cutOff: true });
    expect(await screen.findByText(CUT_OFF_NO_CHOICE)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Use another model…' })).toBeNull();
  });
});

describe('on the free key there is no picker', () => {
  it.each([
    ['signed in', false, { level: 'free', serverProvidedKey: true, allowedBackends: ['gemini'] }, FREE_KEY_LINE_SIGNED_IN],
    ['signed out', true, { level: 'anonymous', serverProvidedKey: true, allowedBackends: ['gemini'] }, FREE_KEY_LINE_SIGNED_OUT],
  ])('%s', async (_who, anonymous, tier, line) => {
    h.anonymous = anonymous; h.tier = tier;
    const { container } = show();
    expect(container.textContent).toBe(line);
    expect(screen.queryByRole('button', { name: 'Use another model…' })).toBeNull();
  });

  it('says nothing more on a spent-pool or daily-limit banner', () => {
    h.tier = { level: 'free', serverProvidedKey: true, allowedBackends: ['gemini'] };
    expect(show({}, true).container.textContent).toBe('');
  });
});

describe('which model wrote a finished synthesis', () => {
  it('shows the line only when a model was recorded, and a removed local model by its own name', () => {
    expect(render(<SynthesisWriterLine metadata={{ synthesis: {} }} />).container.textContent).toBe('');
    expect(render(<SynthesisWriterLine metadata={{ synthesis_model: 'ollama:abc:qwen:7b' }} />).container.textContent).toBe('Synthesis written by qwen:7b.');
  });
});
