// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1514 (t/1511 C, Design t/1518 §2-3): the picker's Ollama states, the live Refresh, and the debate/draft note.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const { listMock, prefsMock, refreshAIModelsMock, openSettingsMock } = vi.hoisted(() => ({
  listMock: vi.fn(), prefsMock: vi.fn(), refreshAIModelsMock: vi.fn(), openSettingsMock: vi.fn(),
}));

vi.mock('@bridge', () => ({ api: { listOllamaModels: listMock, getPreferences: prefsMock, refreshAIModels: refreshAIModelsMock } }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../../hooks/useSettingsDialog', () => ({ useSettingsDialog: (sel: (s: { open: typeof openSettingsMock }) => unknown) => sel({ open: openSettingsMock }) }));
const registryOllama = vi.hoisted(() => [] as { value: string; label: string }[]);
vi.mock('../../hooks/useTaxonomyStore/slices/settingsSlice', () => ({
  AI_BACKENDS: [{ value: 'claude', label: 'Claude' }, { value: 'ollama', label: 'Ollama' }],
  MODELS_BY_BACKEND: { claude: [{ value: 'claude-sonnet-5', label: 'Claude Sonnet 5' }], ollama: registryOllama },
  initAIModels: vi.fn(),
}));

const { ModelPicker } = await import('./ModelPicker');
const { clearOllamaModelsCache } = await import('../../hooks/useAvailableModels');

const entry = (name: string) => ({ id: `ollama:abc123:${name}`, apiModelId: name, backend: 'ollama' as const, baseUrl: 'http://192.168.1.20:11434', label: name, supportsTools: false as const, contextWindow: 8192 });

function renderPicker(props: Partial<React.ComponentProps<typeof ModelPicker>> = {}) {
  const onModelChange = vi.fn();
  render(<ModelPicker idPrefix="t" family="ollama" model="" onFamilyChange={vi.fn()} onModelChange={onModelChange} {...props} />);
  return { onModelChange };
}

beforeEach(() => {
  clearOllamaModelsCache();
  listMock.mockReset();
  prefsMock.mockReset().mockResolvedValue({ ollamaBaseUrl: 'http://192.168.1.20:11434' });
  refreshAIModelsMock.mockReset().mockResolvedValue(undefined);
  openSettingsMock.mockClear();
});
afterEach(() => { vi.unstubAllEnvs(); });

describe('ModelPicker with the Ollama family (t/1514)', () => {
  it('Loading: a disabled select with one option, and the status line, until the list arrives', async () => {
    listMock.mockReturnValue(new Promise(() => {}));
    renderPicker();
    expect(screen.getByRole('combobox', { name: 'Model' })).toBeDisabled();
    expect(screen.getByRole('option', { name: 'Loading models…' })).toBeInTheDocument();
    expect(await screen.findByRole('status')).toHaveTextContent('Reading models from 192.168.1.20:11434…');
    expect(screen.getByRole('button', { name: 'Refreshing…' })).toBeDisabled();
  });

  it('Loaded: the discovered models, sorted by name, with the parameter size when the tag has one; no state line', async () => {
    listMock.mockResolvedValue({ models: [entry('mistral:7b'), entry('llama3.1:70b'), entry('phi3')] });
    renderPicker({ model: 'ollama:abc123:phi3' });
    const modelSelect = screen.getByRole('combobox', { name: 'Model' });
    await screen.findByRole('option', { name: 'phi3' });
    const names = within(modelSelect).getAllByRole('option').map((o) => o.textContent);
    expect(names).toEqual(['llama3.1:70b · 70B', 'mistral:7b · 7B', 'phi3']);
    expect(screen.getByRole('combobox', { name: 'Model' })).toBeEnabled();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('Error: the reason, with the credentials stripped from the address, and a button that opens Settings > API Keys', async () => {
    listMock.mockResolvedValue({ models: [], error: "Can't reach Ollama at http://bob:secret@192.168.1.20:11434: connection refused" });
    renderPicker();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent("Can't reach Ollama at http://192.168.1.20:11434: connection refused");
    expect(alert.textContent).not.toMatch(/secret|bob/);
    expect(screen.getByRole('option', { name: "Ollama isn't reachable" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Set the server URL' }));
    expect(openSettingsMock).toHaveBeenCalledWith('apiKeys');
    expect(screen.getByRole('button', { name: 'Refresh models' })).toBeEnabled(); // the retry
  });

  it('Empty: tells the user how to pull a model', async () => {
    listMock.mockResolvedValue({ models: [] });
    renderPicker();
    expect(await screen.findByText(/No models on 192.168.1.20:11434\. Pull one with/)).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'No models installed' })).toBeInTheDocument();
  });

  it('a saved model that is not on this server stays shown, marked, with a line', async () => {
    listMock.mockResolvedValue({ models: [entry('llama3.1:70b')] });
    renderPicker({ model: 'ollama:zzz999:gone' });
    expect(await screen.findByRole('option', { name: 'ollama:zzz999:gone (not on this server)' })).toBeInTheDocument();
    expect(screen.getByText("That model isn't on 192.168.1.20:11434. Pick another.")).toBeInTheDocument();
  });

  it('switching to Ollama from another family moves the selection to the first live model once listed', async () => {
    listMock.mockResolvedValue({ models: [entry('b-model'), entry('a-model')] });
    const { onModelChange } = renderPicker({ model: 'claude-sonnet-5' });
    await waitFor(() => expect(onModelChange).toHaveBeenCalledWith('ollama:abc123:a-model'));
  });

  it('Refresh re-lists live (a second call) and never runs the registry dry run', async () => {
    listMock.mockResolvedValue({ models: [entry('a')] });
    renderPicker({ model: 'ollama:abc123:a' });
    await screen.findByRole('option', { name: 'a' });
    listMock.mockResolvedValue({ models: [entry('a'), entry('new-model')] });
    await userEvent.click(screen.getByRole('button', { name: 'Refresh models' }));
    expect(await screen.findByRole('option', { name: 'new-model' })).toBeInTheDocument();
    expect(listMock).toHaveBeenCalledTimes(2);
    expect(refreshAIModelsMock).not.toHaveBeenCalled();
  });

  it('the session cache: a second picker does not list again', async () => {
    listMock.mockResolvedValue({ models: [entry('a')] });
    const first = render(<ModelPicker idPrefix="x" family="ollama" model="ollama:abc123:a" onFamilyChange={vi.fn()} onModelChange={vi.fn()} />);
    await screen.findByRole('option', { name: 'a' });
    first.unmount();
    render(<ModelPicker idPrefix="y" family="ollama" model="ollama:abc123:a" onFamilyChange={vi.fn()} onModelChange={vi.fn()} />);
    expect(await screen.findByRole('option', { name: 'a' })).toBeInTheDocument();
    expect(listMock).toHaveBeenCalledTimes(1);
  });

  it('another family: no Ollama call, no state line (today\'s behaviour)', () => {
    renderPicker({ family: 'claude', model: 'claude-sonnet-5' });
    expect(listMock).not.toHaveBeenCalled();
    expect(prefsMock).not.toHaveBeenCalled();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('the hosted build never asks for the live list', async () => {
    vi.stubEnv('VITE_TARGET', 'web');
    renderPicker();
    await Promise.resolve();
    expect(listMock).not.toHaveBeenCalled();
    expect(screen.queryByText(/Reading models/)).toBeNull();
  });
});

describe('the structured-step note (t/1514, Design t/1518 §3)', () => {
  beforeEach(() => { listMock.mockResolvedValue({ models: [entry('a')] }); });

  it('debate: shown for an Ollama model, with a Note: label', async () => {
    renderPicker({ model: 'ollama:abc123:a', structuredNote: 'debate' });
    const note = await screen.findByText(/Local models can fail the structured steps\. If one does, the debate stops with a clear error\./);
    expect(note.closest('p')).toHaveTextContent(/^Note:/);
  });

  it('op-ed: says draft', async () => {
    renderPicker({ model: 'ollama:abc123:a', structuredNote: 'draft' });
    expect(await screen.findByText(/the draft stops with a clear error\./)).toBeInTheDocument();
  });

  it('not shown for another family, nor without the prop (Chat and Ask already allow Ollama)', async () => {
    renderPicker({ family: 'claude', model: 'claude-sonnet-5', structuredNote: 'debate' });
    expect(screen.queryByText(/structured steps/)).toBeNull();
  });
  it('not shown without the prop', async () => {
    renderPicker({ model: 'ollama:abc123:a' });
    await screen.findByRole('option', { name: 'a' });
    expect(screen.queryByText(/structured steps/)).toBeNull();
  });
});

describe('ModelPicker options for another picker\'s rules (t/3889)', () => {
  it('relabels the family control and lists only the families given', () => {
    renderPicker({ family: 'claude', model: 'claude-sonnet-5', familyLabel: 'Company', families: ['claude'] });
    const company = screen.getByRole('combobox', { name: 'Company' });
    expect(within(company).getAllByRole('option').map((o) => o.textContent)).toEqual(['Claude']);
  });

  it('never lists or moves to the excluded live model', async () => {
    listMock.mockResolvedValue({ models: [entry('alpha'), entry('beta')] });
    const { onModelChange } = renderPicker({ excludeModel: 'ollama:abc123:alpha' });
    await screen.findByRole('option', { name: 'beta' });
    expect(screen.queryByRole('option', { name: 'alpha' })).toBeNull();
    await waitFor(() => expect(onModelChange).toHaveBeenCalledWith('ollama:abc123:beta'));
  });

  it('never lists the excluded registry model', () => {
    renderPicker({ family: 'claude', model: '', excludeModel: 'claude-sonnet-5' });
    expect(screen.queryByRole('option', { name: 'Claude Sonnet 5' })).toBeNull();
  });

  it('reports the live list status, empty when the excluded model was its only one, and again after Refresh', async () => {
    const onOllamaStatus = vi.fn();
    listMock.mockResolvedValue({ models: [entry('alpha')] });
    renderPicker({ excludeModel: 'ollama:abc123:alpha', onOllamaStatus });
    await waitFor(() => expect(onOllamaStatus).toHaveBeenLastCalledWith('empty'));
    listMock.mockResolvedValue({ models: [entry('alpha'), entry('beta')] });
    await userEvent.click(screen.getByRole('button', { name: 'Refresh models' }));
    await waitFor(() => expect(onOllamaStatus).toHaveBeenLastCalledWith('loaded'));
  });
});

describe('ModelPicker with installed Ollama models only (t/3889)', () => {
  const registryId = 'ollama-gemma4-registry';
  beforeEach(() => { registryOllama.push({ value: registryId, label: 'Registry Gemma' }); });
  afterEach(() => { registryOllama.length = 0; });

  it('leaves the registry entry out and moves off it to the first installed model', async () => {
    listMock.mockResolvedValue({ models: [entry('qwen:7b')] });
    const { onModelChange } = renderPicker({ model: registryId, installedOnly: true });
    await waitFor(() => expect(onModelChange).toHaveBeenCalledWith('ollama:abc123:qwen:7b'));
    expect(screen.queryByRole('option', { name: 'Registry Gemma' })).toBeNull();
  });

  it('keeps an installed model that has gone, and reports it unlisted', async () => {
    const onModelListed = vi.fn();
    listMock.mockResolvedValue({ models: [entry('qwen:7b')] });
    const { onModelChange } = renderPicker({ model: 'ollama:abc123:gone', installedOnly: true, onModelListed });
    await screen.findByText(/That model isn't on/);
    expect(onModelListed).toHaveBeenLastCalledWith(false);
    expect(onModelChange).not.toHaveBeenCalled();
  });

  it('does not move to the registry default when the family is chosen', async () => {
    const { onModelChange } = renderPicker({ family: 'claude', model: 'claude-sonnet-5', installedOnly: true });
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Model family' }), 'ollama');
    expect(onModelChange).toHaveBeenCalledWith('claude-sonnet-5');
  });

  it('reads as empty when the server has nothing installed', async () => {
    const onOllamaStatus = vi.fn();
    listMock.mockResolvedValue({ models: [] });
    renderPicker({ model: registryId, installedOnly: true, onOllamaStatus });
    await waitFor(() => expect(onOllamaStatus).toHaveBeenLastCalledWith('empty'));
  });
});
