// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1514 (Design t/1518 §1): the Settings Ollama row: save on blur and Enter, the scheme check, Test and its result lines.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const { getPrefs, setPrefs, listMock } = vi.hoisted(() => ({ getPrefs: vi.fn(), setPrefs: vi.fn(), listMock: vi.fn() }));
vi.mock('@bridge', () => ({ api: { getPreferences: getPrefs, setPreferences: setPrefs, listOllamaModels: listMock } }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../../hooks/useTaxonomyStore/slices/settingsSlice', () => ({ MODELS_BY_BACKEND: {} }));

const { OllamaServerRow, parseOllamaUrlInput, OLLAMA_URL_FORMAT_ERROR } = await import('./OllamaServerRow');

beforeEach(() => {
  getPrefs.mockReset().mockResolvedValue({ viewMode: 'simple', other: 1 });
  setPrefs.mockReset().mockResolvedValue(undefined);
  listMock.mockReset();
});

const field = () => screen.getByRole('textbox', { name: 'Ollama server URL' });

describe('parseOllamaUrlInput', () => {
  it('trims, treats empty as the default, and accepts only http(s) addresses', () => {
    expect(parseOllamaUrlInput('  http://192.168.1.20:11434  ')).toBe('http://192.168.1.20:11434');
    expect(parseOllamaUrlInput('')).toBe('');
    expect(parseOllamaUrlInput('   ')).toBe('');
    expect(parseOllamaUrlInput('HTTPS://box.local')).toBe('HTTPS://box.local');
    for (const bad of ['192.168.1.20:11434', 'ftp://x', 'localhost', 'http://', 'http://a b']) expect(parseOllamaUrlInput(bad)).toBeNull();
  });
});

describe('OllamaServerRow', () => {
  it('shows the saved URL, the placeholder default, and the helper line', async () => {
    getPrefs.mockResolvedValue({ viewMode: 'simple', ollamaBaseUrl: 'http://10.0.0.5:11434' });
    render(<OllamaServerRow />);
    await waitFor(() => expect(field()).toHaveValue('http://10.0.0.5:11434'));
    expect(field()).toHaveAttribute('placeholder', 'http://localhost:11434');
    expect(screen.getByText(/Models are read from this server each time you open a model list/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Use default' })).toBeInTheDocument();
  });

  it('saves on Enter, keeping the other preferences, and shows no confirmation', async () => {
    render(<OllamaServerRow />);
    await userEvent.type(field(), 'http://192.168.1.20:11434{Enter}');
    await waitFor(() => expect(setPrefs).toHaveBeenCalledWith({ viewMode: 'simple', other: 1, ollamaBaseUrl: 'http://192.168.1.20:11434' }));
    expect(screen.getByRole('status')).toHaveTextContent('');
  });

  it('saves on blur', async () => {
    render(<OllamaServerRow />);
    await userEvent.type(field(), 'http://box:11434');
    await userEvent.tab();
    await waitFor(() => expect(setPrefs).toHaveBeenCalledTimes(1));
  });

  it('refuses an address without http(s):// with the inline error, and saves nothing', async () => {
    render(<OllamaServerRow />);
    await userEvent.type(field(), '192.168.1.20{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent(OLLAMA_URL_FORMAT_ERROR);
    expect(field()).toHaveAttribute('aria-invalid', 'true');
    expect(setPrefs).not.toHaveBeenCalled();
  });

  it('an empty field removes the preference (the default server)', async () => {
    getPrefs.mockResolvedValue({ viewMode: 'simple', ollamaBaseUrl: 'http://10.0.0.5:11434' });
    render(<OllamaServerRow />);
    await waitFor(() => expect(field()).toHaveValue('http://10.0.0.5:11434'));
    await userEvent.clear(field());
    await userEvent.tab();
    await waitFor(() => expect(setPrefs).toHaveBeenCalledWith({ viewMode: 'simple' }));
  });

  it('Use default clears the field and the saved value', async () => {
    getPrefs.mockResolvedValue({ viewMode: 'simple', ollamaBaseUrl: 'http://10.0.0.5:11434' });
    render(<OllamaServerRow />);
    await userEvent.click(await screen.findByRole('button', { name: 'Use default' }));
    expect(field()).toHaveValue('');
    await waitFor(() => expect(setPrefs).toHaveBeenCalledWith({ viewMode: 'simple' }));
  });
});

describe('OllamaServerRow Test button', () => {
  const m = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `ollama:h:m${i}`, apiModelId: `m${i}`, backend: 'ollama' as const, baseUrl: 'http://x', label: `m${i}`, supportsTools: false as const, contextWindow: 4096 }));

  it('OK: "Connected: 7 models." for the typed address', async () => {
    listMock.mockResolvedValue({ models: m(7) });
    render(<OllamaServerRow />);
    await userEvent.type(field(), 'http://192.168.1.20:11434');
    await userEvent.click(screen.getByRole('button', { name: 'Test' }));
    expect(await screen.findByText('Connected: 7 models.')).toBeInTheDocument();
    expect(listMock).toHaveBeenCalledWith('http://192.168.1.20:11434');
  });

  it('one model reads "1 model."; an empty field tests the default (no argument)', async () => {
    listMock.mockResolvedValue({ models: m(1) });
    render(<OllamaServerRow />);
    await userEvent.click(screen.getByRole('button', { name: 'Test' }));
    expect(await screen.findByText('Connected: 1 model.')).toBeInTheDocument();
    expect(listMock).toHaveBeenCalledWith(undefined);
  });

  it('OK, none: a warning line', async () => {
    listMock.mockResolvedValue({ models: [] });
    render(<OllamaServerRow />);
    await userEvent.click(screen.getByRole('button', { name: 'Test' }));
    expect(await screen.findByText('Connected, but no models are installed on this server.')).toBeInTheDocument();
  });

  it('unreachable: the reason, credentials stripped, plus the help sentence', async () => {
    listMock.mockResolvedValue({ models: [], error: "Can't reach Ollama at http://bob:secret@192.168.1.20:11434: connection refused" });
    render(<OllamaServerRow />);
    await userEvent.click(screen.getByRole('button', { name: 'Test' }));
    const line = await screen.findByText(/Can't reach Ollama at http:\/\/192\.168\.1\.20:11434: connection refused\./);
    expect(line).toHaveTextContent('Check the address, that Ollama is running, and that it listens on the network (OLLAMA_HOST=0.0.0.0).');
    expect(line.textContent).not.toMatch(/secret|bob/);
  });

  it('another error text (not Ollama, timeout) is shown as the bridge words it, never raw', async () => {
    listMock.mockResolvedValue({ models: [], error: "http://h:11434 answered, but it doesn't look like Ollama (no model list)." });
    render(<OllamaServerRow />);
    await userEvent.click(screen.getByRole('button', { name: 'Test' }));
    expect(await screen.findByText(/answered, but it doesn't look like Ollama/)).toBeInTheDocument();
  });

  it('a thrown error becomes the unreachable line, and the button comes back', async () => {
    listMock.mockRejectedValue(new Error('boom'));
    render(<OllamaServerRow />);
    await userEvent.click(screen.getByRole('button', { name: 'Test' }));
    expect(await screen.findByText(/Can't reach Ollama at http:\/\/localhost:11434\./)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Test' })).toBeEnabled();
  });

  it('while testing: "Testing http://host…" and the button is disabled', async () => {
    listMock.mockReturnValue(new Promise(() => {}));
    render(<OllamaServerRow />);
    await userEvent.type(field(), 'http://bob:secret@192.168.1.20:11434');
    await userEvent.click(screen.getByRole('button', { name: 'Test' }));
    expect(await screen.findByText('Testing http://192.168.1.20:11434…')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Testing…' })).toBeDisabled();
  });

  it('a bad address is not tested', async () => {
    render(<OllamaServerRow />);
    await userEvent.type(field(), 'nope');
    await userEvent.click(screen.getByRole('button', { name: 'Test' }));
    expect(listMock).not.toHaveBeenCalled();
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });
});
