// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1514 (HLD §2.4 item 3): the Settings > AI default model row uses the live Ollama list; other families keep the provider refresh.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const { listMock, prefsMock } = vi.hoisted(() => ({ listMock: vi.fn(), prefsMock: vi.fn() }));
vi.mock('@bridge', () => ({ api: { listOllamaModels: listMock, getPreferences: prefsMock } }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../../hooks/useTaxonomyStore/slices/settingsSlice', () => ({
  MODELS_BY_BACKEND: { claude: [{ value: 'claude-sonnet-5', label: 'Claude Sonnet 5' }], ollama: [] },
}));

const { SettingsModelRow } = await import('./SettingsModelRow');
const { clearOllamaModelsCache } = await import('../../hooks/useAvailableModels');

const entry = (name: string) => ({ id: `ollama:abc123:${name}`, apiModelId: name, backend: 'ollama' as const, baseUrl: 'http://192.168.1.20:11434', label: name, supportsTools: false as const, contextWindow: 8192 });

beforeEach(() => {
  clearOllamaModelsCache();
  listMock.mockReset();
  prefsMock.mockReset().mockResolvedValue({ ollamaBaseUrl: 'http://192.168.1.20:11434' });
});

describe('SettingsModelRow', () => {
  it('Ollama: lists the live models, and Refresh re-lists them (not the provider refresh)', async () => {
    listMock.mockResolvedValue({ models: [entry('b'), entry('a')] });
    const onProviderRefresh = vi.fn();
    render(<SettingsModelRow backend="ollama" model="ollama:abc123:a" onModelChange={vi.fn()} refreshing={false} onProviderRefresh={onProviderRefresh} />);
    const select = screen.getByRole('combobox');
    await screen.findByRole('option', { name: 'a' });
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['a', 'b']);
    listMock.mockResolvedValue({ models: [entry('a'), entry('b'), entry('c')] });
    await userEvent.click(screen.getByRole('button', { name: 'Refresh models' }));
    expect(await screen.findByRole('option', { name: 'c' })).toBeInTheDocument();
    expect(onProviderRefresh).not.toHaveBeenCalled();
  });

  it('Ollama unreachable: the select shows the state and the line carries the reason', async () => {
    listMock.mockResolvedValue({ models: [], error: "Can't reach Ollama at http://192.168.1.20:11434: connection refused" });
    render(<SettingsModelRow backend="ollama" model="" onModelChange={vi.fn()} refreshing={false} onProviderRefresh={vi.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent("Can't reach Ollama at http://192.168.1.20:11434: connection refused");
    expect(screen.getByRole('combobox')).toBeDisabled();
  });

  it('another family: the registry list, no Ollama call, and Refresh Models is the provider refresh', async () => {
    const onProviderRefresh = vi.fn();
    render(<SettingsModelRow backend="claude" model="claude-sonnet-5" onModelChange={vi.fn()} refreshing={false} onProviderRefresh={onProviderRefresh} />);
    expect(screen.getByRole('option', { name: 'Claude Sonnet 5' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Refresh Models' }));
    expect(onProviderRefresh).toHaveBeenCalledTimes(1);
    expect(listMock).not.toHaveBeenCalled();
  });
});
