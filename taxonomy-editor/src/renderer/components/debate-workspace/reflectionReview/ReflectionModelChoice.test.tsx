// @vitest-environment jsdom
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  requestReflections: vi.fn(),
  tier: { tier: null as null | { level: string; serverProvidedKey: boolean }, loading: false },
  keys: [] as string[],
  list: vi.fn(),
  debateModel: 'claude-x' as string | null,
  appModel: 'groq-x',
  /** The usual reflections writer, when it isn't the debate's own model. */
  writer: null as string | null,
  /** The companies a draft in force allows, by model prefix; null when no draft is. */
  draft: null as string[] | null,
}));
vi.mock('../../../bridge/draftConfinement', async original => ({
  ...(await original<Record<string, unknown>>()),
  isDraftConfined: () => h.draft !== null,
  draftMayCall: (m?: string) => h.draft === null || h.draft.some(company => !!m?.startsWith(company)),
}));
const reg = vi.hoisted(() => {
  const AI_BACKENDS = [{ value: 'claude', label: 'Anthropic' }, { value: 'groq', label: 'Groq' }, { value: 'ollama', label: 'Ollama' }];
  const MODELS_BY_BACKEND = { claude: [{ value: 'claude-x', label: 'Claude X' }], groq: [{ value: 'groq-x', label: 'Groq X' }, { value: 'groq-y', label: 'Groq Y' }], ollama: [{ value: 'ollama-gemma', label: 'Gemma' }] };
  const DEFAULT_MODELS = { claude: 'claude-x', groq: 'groq-x', ollama: 'ollama-gemma' };
  const useTaxonomyStore = Object.assign(() => undefined, { getState: () => ({ geminiModel: h.appModel }) });
  return { AI_BACKENDS, MODELS_BY_BACKEND, DEFAULT_MODELS, useTaxonomyStore, initAIModels: () => Promise.resolve() };
});

vi.mock('@bridge', () => ({ api: {
  hasApiKey: (b: string) => Promise.resolve(h.keys.includes(b)),
  listOllamaModels: h.list,
  getPreferences: () => Promise.resolve({}),
  refreshAIModels: () => Promise.resolve(),
} }));
vi.mock('../../../hooks/useDebateStore', () => {
  const state = () => ({ debateGenerating: null, requestReflections: h.requestReflections, debateModel: h.debateModel, activeDebate: { debate_model: h.debateModel } });
  return { useDebateStore: Object.assign((pick: (s: unknown) => unknown) => pick(state()), { getState: state }) };
});
vi.mock('../../../hooks/useDebateStore/shared/reflectionModel', () => ({ reflectionWriterModel: (m: string) => h.writer ?? (m === 'claude-lite' ? 'claude-x' : m) }));
vi.mock('../../../hooks/useTaxonomyStore', () => reg);
vi.mock('../../../hooks/useTaxonomyStore/slices/settingsSlice', () => reg);
vi.mock('../../../hooks/useSettingsDialog', () => ({ useSettingsDialog: (pick: (s: unknown) => unknown) => pick({ open: vi.fn() }) }));
vi.mock('../../../hooks/useTierInfo', () => ({ useTierInfo: () => h.tier }));
vi.mock('../../../hooks/useAuthStatus', () => ({ useAuthStatus: () => null }));

import { clearOllamaModelsCache } from '../../../hooks/useAvailableModels';
import { FREE_KEY_REFLECTIONS, ReflectionModelChoice } from './ReflectionModelChoice';

const entry = (name: string) => ({ id: `ollama:abc:${name}`, apiModelId: name, backend: 'ollama' as const, baseUrl: 'http://localhost:11434', label: name, supportsTools: false as const, contextWindow: 8192 });
const open = async (hasResults = true) => {
  render(<ReflectionModelChoice hasResults={hasResults} />);
  fireEvent.click(screen.getByRole('button', { name: 'Write with another model…' }));
  return screen.findByRole('combobox', { name: 'Company' });
};
const company = (value: string) => fireEvent.change(screen.getByRole('combobox', { name: 'Company' }), { target: { value } });
const write = () => screen.getByRole('button', { name: /^Write with (?!another)/ });
const companies = () => [...screen.getByRole('combobox', { name: 'Company' }).querySelectorAll('option')].map(o => o.textContent);

beforeEach(() => {
  h.requestReflections.mockClear(); h.tier = { tier: null, loading: false }; h.keys = ['claude']; h.debateModel = 'claude-x';
  h.list.mockReset().mockResolvedValue({ models: [entry('qwen:7b')] });
  clearOllamaModelsCache();
  h.draft = null;
  h.writer = null;
});
afterEach(cleanup);

describe('ReflectionModelChoice (t/3827, t/3889)', () => {
  it('opens on the model that would be used, runs nothing until confirmed, and says what is sent and replaced', async () => {
    await open();
    expect(screen.getByRole('combobox', { name: 'Model' })).toHaveValue('claude-x');
    expect(screen.getByText(/to Anthropic, on your own key\. Replaces the suggestions you haven’t applied/)).toBeInTheDocument();
    expect(h.requestReflections).not.toHaveBeenCalled();
    fireEvent.click(write());
    expect(h.requestReflections).toHaveBeenCalledWith({ caller: 'panel-model', instructions: 'classic', writerModel: 'claude-x' });
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it('on a draft, lists only the chosen company and opens on the debate model when the usual writer is another company (t/3938)', async () => {
    h.keys = ['claude', 'groq']; h.draft = ['groq']; h.debateModel = 'groq-y'; h.writer = 'claude-x';
    await open();
    expect(companies()).toEqual(['Groq']);
    expect(screen.getByRole('combobox', { name: 'Model' })).toHaveValue('groq-y');
  });

  it('lists companies with a key, and Ollama without one', async () => {
    await open();
    expect(companies()).toEqual(['Anthropic', 'Ollama']);
  });

  it('runs an Ollama model by its own id, and says nothing is sent away', async () => {
    await open(false);
    company('ollama');
    await waitFor(() => expect(write()).toBeEnabled());
    expect(screen.getByText('Runs on your Ollama server.')).toBeInTheDocument();
    fireEvent.click(write());
    expect(h.requestReflections).toHaveBeenCalledWith({ caller: 'panel-model', instructions: 'classic', writerModel: 'ollama:abc:qwen:7b' });
  });

  it.each([
    ['still reading', () => new Promise(() => {}), /Reading models from/],
    ['unreachable', () => Promise.resolve({ models: [], error: "Can't reach Ollama at http://localhost:11434: connection refused" }), /connection refused/],
    ['empty', () => Promise.resolve({ models: [] }), /ollama pull|no models/i],
  ])('keeps Ollama offered when it is %s, says why, and will not run', async (_state, answer, message) => {
    h.list.mockImplementation(answer);
    await open();
    company('ollama');
    await waitFor(() => expect(document.getElementById('rp-writer-model-state')).toHaveTextContent(message));
    expect(companies()).toContain('Ollama');
    expect(write()).toBeDisabled();
    expect(write()).toHaveTextContent('Write with Ollama'); // never the cloud model left behind
    expect(write()).toHaveAccessibleDescription(message);
  });

  it('Refresh after an error brings the models in', async () => {
    h.list.mockResolvedValueOnce({ models: [], error: 'down' }).mockResolvedValue({ models: [entry('qwen:7b')] });
    await open();
    company('ollama');
    fireEvent.click(await screen.findByRole('button', { name: 'Refresh models' }));
    await waitFor(() => expect(write()).toBeEnabled());
    expect(screen.getByRole('option', { name: /qwen:7b/ })).toBeInTheDocument();
  });

  it('opens on the debate’s model, not the app’s, and on the stronger writer after a Flash-Lite debate', async () => {
    h.keys = ['claude', 'groq'];
    await open();
    expect(screen.getByRole('combobox', { name: 'Model' })).toHaveValue('claude-x');
    cleanup();
    h.debateModel = 'claude-lite';
    await open();
    expect(screen.getByRole('combobox', { name: 'Model' })).toHaveValue('claude-x');
  });

  it.each([
    ['still being read', () => new Promise(() => {}), /Reading models from/],
    ['unreachable', () => Promise.resolve({ models: [], error: 'down' }), /down/],
    ['without it', () => Promise.resolve({ models: [entry('qwen:7b')] }), /isn't on/],
  ])('will not run a saved Ollama model while the server is %s', async (_state, answer, message) => {
    h.debateModel = 'ollama:abc:gone:7b';
    h.list.mockImplementation(answer);
    await open();
    await waitFor(() => expect(document.getElementById('rp-writer-model-state')).toHaveTextContent(message));
    expect(write()).toBeDisabled();
    expect(write()).toHaveAccessibleDescription(message);
    expect(write()).toHaveTextContent(/^Write with Ollama$/); // a model that cannot run is never handed to the button
  });

  it('selects the first installed model for Ollama, never a registry one that may not be there', async () => {
    await open();
    company('ollama');
    await waitFor(() => expect(write()).toBeEnabled());
    const model = screen.getByRole('combobox', { name: 'Model' });
    expect(model).toHaveValue('ollama:abc:qwen:7b');
    expect([...model.querySelectorAll('option')].map(o => o.value)).toEqual(['ollama:abc:qwen:7b']);
  });

  it('offers no choice on a free key', () => {
    h.tier = { tier: { level: 'free', serverProvidedKey: true }, loading: false };
    render(<ReflectionModelChoice hasResults />);
    fireEvent.click(screen.getByRole('button', { name: 'Write with another model…' }));
    expect(screen.getByText(FREE_KEY_REFLECTIONS)).toBeInTheDocument();
    expect(screen.queryByRole('combobox')).toBeNull();
  });
});
