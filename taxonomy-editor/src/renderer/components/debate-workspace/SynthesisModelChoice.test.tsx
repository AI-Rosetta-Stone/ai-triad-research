// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3745 (Design t/3744#2): what the failed-synthesis banner offers, and what someone on the free key sees instead.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';

const h = vi.hoisted(() => ({
  tier: null as null | { level: string; serverProvidedKey?: boolean; allowedBackends: string[] },
  anonymous: false,
  keys: ['gemini', 'claude'] as string[],
  local: [] as { value: string; label: string }[],
  requestSynthesis: vi.fn(),
  setError: vi.fn(),
}));

vi.mock('@bridge', () => ({ api: { hasApiKey: (b: string) => Promise.resolve(h.keys.includes(b)) } }));
vi.mock('../../hooks/useDebateStore', () => ({ useDebateStore: { getState: () => ({ requestSynthesis: h.requestSynthesis, setError: h.setError }) } }));
vi.mock('../../hooks/useTaxonomyStore', () => ({
  AI_BACKENDS: [{ value: 'gemini', label: 'Gemini' }, { value: 'claude', label: 'Claude' }],
  MODELS_BY_BACKEND: {
    gemini: [{ value: 'gemini-flash-latest', label: 'Flash' }],
    claude: [{ value: 'claude-sonnet-5-6', label: 'Sonnet' }],
    groq: [{ value: 'groq-llama', label: 'Llama' }],
    ollama: [{ value: 'ollama-llama3.1-8b', label: 'Not installed' }],
  },
}));
vi.mock('../../hooks/useAvailableModels', () => ({ useAvailableModels: () => ({ models: [{ value: 'ollama-llama3.1-8b', label: 'Not installed' }, ...h.local] }) }));
vi.mock('../../hooks/useTierInfo', () => ({ useTierInfo: () => ({ tier: h.tier, loading: false }) }));
vi.mock('../../hooks/useAuthStatus', () => ({ useAuthStatus: () => ({ anonymous: h.anonymous }) }));

import { SynthesisModelChoice, FREE_KEY_LINE_SIGNED_IN, FREE_KEY_LINE_SIGNED_OUT, CUT_OFF_WITH_CHOICE, CUT_OFF_NO_CHOICE } from './SynthesisModelChoice';
import { SynthesisWriterLine } from './SynthesisWriterLine';

const failure = { debateId: 'd', model: 'gemini-flash-latest', chosen: false, cutOff: false, message: 'Synthesis failed: x' };
const show = (over: Partial<typeof failure> = {}, paused = false) => render(<SynthesisModelChoice failure={{ ...failure, ...over }} paused={paused} disabled={false} />);
const opener = () => screen.findByRole('button', { name: 'Use another model…' });
const offered = () => screen.getAllByRole('option').map(o => o.getAttribute('value'));

beforeEach(() => { h.tier = null; h.anonymous = false; h.keys = ['gemini', 'claude']; h.local = []; h.requestSynthesis.mockReset(); h.setError.mockReset(); });
afterEach(cleanup);

describe('choosing another model after a failed synthesis', () => {
  it('offers only models with a saved key, plus installed local ones, without the one that failed', async () => {
    h.local = [{ value: 'ollama:abc:qwen:7b', label: 'qwen:7b' }];
    show();
    fireEvent.click(await opener());
    expect(offered()).toEqual(['', 'claude-sonnet-5-6', 'ollama:abc:qwen:7b']);
    expect(screen.queryByRole('button', { name: /^Run with/ })).toBeNull(); // nothing preselected
  });

  it("keeps to the tier's allowed backends", async () => {
    h.keys = ['gemini', 'claude', 'groq'];
    h.tier = { level: 'byok', allowedBackends: ['gemini', 'groq'] };
    show();
    fireEvent.click(await opener());
    expect(offered()).toEqual(['', 'groq-llama']);
  });

  it('names the model and whose key pays before it runs, then runs that model only', async () => {
    show();
    fireEvent.click(await opener());
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'claude-sonnet-5-6' } });
    expect(screen.getByText('Uses your own Claude key. Starts again from the first step.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Run with .*Sonnet/ }));
    expect(h.setError).toHaveBeenCalledWith(null);
    expect(h.requestSynthesis).toHaveBeenCalledWith({ model: 'claude-sonnet-5-6' });
  });

  it("says a local model runs on the user's Ollama server, which need not be this computer", async () => {
    h.local = [{ value: 'ollama:abc:qwen:7b', label: 'qwen:7b' }];
    show();
    fireEvent.click(await opener());
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'ollama:abc:qwen:7b' } });
    expect(screen.getByText('Runs on your Ollama server. Starts again from the first step.')).toBeTruthy();
  });

  it('Escape closes the row and returns focus to the button', async () => {
    show();
    const button = await opener();
    fireEvent.click(button);
    expect(document.activeElement).toBe(screen.getByRole('combobox'));
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Escape' });
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it('says where to go after a cut-off reply, with and without a choice', async () => {
    show({ cutOff: true });
    expect(await screen.findByText(CUT_OFF_WITH_CHOICE)).toBeTruthy();
    cleanup();
    h.keys = [];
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
