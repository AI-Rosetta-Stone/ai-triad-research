// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1612 (Quality's survivors on #6343): SettingsModelRow must hand the picker the store's notOllama flag, and the state
// line's class must carry the tone the picker chose. Rendered for real on the server renderer (no DOM needed; effects do
// not run), from the real store, so removing either pass-through changes the markup.

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The server renderer reads a zustand store's INITIAL state, so the store's state is stood in for here (only the store:
// the row's own pass-through of notOllama and the picker's tone is what is under test).
const ollamaState = vi.hoisted(() => ({ current: { status: 'idle', baseUrl: '', models: [], error: null, notOllama: false } as Record<string, unknown> }));
vi.mock('../store/ollamaModels', () => {
  const hook = () => ollamaState.current;
  hook.getState = () => ({ ensureLoaded: () => Promise.resolve() });
  return { useOllamaModels: hook };
});
import SettingsModelRow from './SettingsModelRow';
const setOllama = (state: Record<string, unknown>): void => { ollamaState.current = { models: [], error: null, notOllama: false, baseUrl: '', ...state }; };

const render = (): string =>
  renderToStaticMarkup(createElement(SettingsModelRow, {
    aiBackend: 'ollama', aiModel: 'gemini-3.6-flash' as never, onModelChange: () => undefined, refreshing: false, onRefresh: () => undefined,
  }));

describe('SettingsModelRow state line (t/1612)', () => {
  beforeEach(() => {
    setOllama({ status: 'idle' });
  });

  it('a server that answered but is not Ollama: "Not an Ollama server" in the select, the sentence in a danger-tone alert', () => {
    setOllama({ status: 'error', baseUrl: 'http://192.168.1.20:11434', models: [], error: 'x', notOllama: true });
    const html = render();
    expect(html).toContain('Not an Ollama server');
    expect(html).toContain('settings-state-line--danger');
    expect(html).toContain('role="alert"');
    expect(html).toContain('answered, but it doesn&#x27;t look like Ollama');
    expect(html).toContain('Set the server URL');
  });

  it('the same error without the notOllama flag reads "Ollama isn\'t reachable"', () => {
    setOllama({ status: 'error', baseUrl: 'http://192.168.1.20:11434', models: [], error: "Can't reach Ollama at 192.168.1.20:11434: refused", notOllama: false });
    const html = render();
    expect(html).toContain('Ollama isn&#x27;t reachable');
    expect(html).not.toContain('Not an Ollama server');
  });

  it('a muted line keeps the muted tone class (loading)', () => {
    setOllama({ status: 'loading', baseUrl: 'http://192.168.1.20:11434' });
    const html = render();
    expect(html).toContain('settings-state-line--muted');
    expect(html).not.toContain('settings-state-line--danger');
  });
});
