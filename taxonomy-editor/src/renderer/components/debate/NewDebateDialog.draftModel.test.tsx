// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3868: Test my draft starts only on a model the registry marks for it; other debates are unaffected.

import { renderWithTopic } from '../../topic/testing';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn(), setEventContext: vi.fn() }) }));
vi.mock('../../hooks/useGeminiOnboarding', () => ({
  useGeminiOnboarding: () => ({ modalProps: { open: false, onClose: () => {} }, checkAndShow: vi.fn() }),
}));
const server = vi.hoisted(() => ({ level: null as string | null, access: undefined as 'untested' | undefined }));
// The registry's marks change as models are added (D-344), so these tests fix their own: Sonnet 5.6 alone.
vi.mock('@lib/debate/draftTest/host', async importOriginal => ({
  ...await importOriginal<typeof import('@lib/debate/draftTest/host')>(),
  draftModelAccess: (model: string) => server.access ?? (model === 'claude-sonnet-5-6' ? 'passed' : 'off'),
}));
vi.mock('../../bridge/web-bridge', () => ({ bridgeGet: vi.fn() }));
vi.mock('../../hooks/useTierInfo', () => ({
  useTierInfo: () => ({ tier: server.level ? { level: server.level, allowedBackends: [] } : null, usage: null, loading: false, refresh: vi.fn() }),
  isFreeTier: () => false,
}));
vi.mock('./draftParts.flag', () => ({ DRAFT_PARTS_ENABLED: true }));

const chosen = vi.hoisted(() => ({ model: 'gemini-3.5-flash-lite', keys: { gemini: true, claude: true } as Record<string, boolean> }));
const mockCreateDebate = vi.hoisted(() => vi.fn().mockResolvedValue('deb-1'));

vi.mock('../../hooks/useDebateStore', () => {
  const hook = () => ({ createDebate: mockCreateDebate, loadDebate: vi.fn() });
  hook.getState = () => ({ updatePhase: vi.fn(), saveDebate: vi.fn().mockResolvedValue(undefined) });
  return { useDebateStore: hook };
});

vi.mock('../../hooks/useTaxonomyStore', () => {
  const hook = () => ({ aiBackend: 'gemini', geminiModel: chosen.model, situations: [] });
  hook.getState = () => ({});
  return {
    useTaxonomyStore: hook,
    MODELS_BY_BACKEND: { gemini: [{ value: 'gemini-3.5-flash-lite', label: 'Flash Lite' }] },
    AI_BACKENDS: [{ value: 'gemini', label: 'Gemini' }, { value: 'claude', label: 'Claude' }],
    DEBATE_TIERS: {},
    FALLBACK_CHAINS: {},
    initAIModels: vi.fn().mockResolvedValue(undefined),
    backendForModel: () => 'gemini',
    backendForModelWithFallback: (m: string) => (m.startsWith('claude') ? 'claude' : 'gemini'),
  };
});

vi.mock('@bridge', () => ({
  api: {
    hasApiKey: vi.fn(async (backend: string) => chosen.keys[backend] === true),
    getAvailableBackends: vi.fn().mockResolvedValue([]),
    refreshAIModels: vi.fn().mockResolvedValue(undefined),
    generateText: vi.fn().mockResolvedValue({ text: '' }),
    pickDocumentFile: vi.fn(),
    fetchUrlContent: vi.fn(),
    openDebateWindow: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock('../settings/GeminiOnboardingModal', () => ({ GeminiOnboardingModal: () => null }));
vi.mock('../../hooks/useAuthStatus', () => ({ useAuthStatus: () => ({ anonymous: false }), useUserProfile: () => null }));

Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn().mockImplementation((query: string) => ({
    matches: false, media: query, onchange: null,
    addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn(),
  })),
});

const { NewDebateDialog } = await import('./NewDebateDialog');

const start = () => screen.getByRole('button', { name: 'Next: check the passages' });
const openDraft = () => {
  renderWithTopic(<NewDebateDialog onClose={() => {}} initialUse="test_draft" />);
  fireEvent.change(screen.getByLabelText(/Your draft or proposal/), { target: { value: 'My plan.' } });
};

beforeEach(() => {
  vi.clearAllMocks();
  mockCreateDebate.mockResolvedValue('deb-1');
  chosen.model = 'gemini-3.5-flash-lite';
  chosen.keys = { gemini: true, claude: true };
  server.level = null;
  server.access = undefined;
  vi.unstubAllEnvs();
});

describe('NewDebateDialog and the model rule (t/3868)', () => {
  it.each(['gemini-3.5-flash-lite', 'ollama:found-on-my-server'])('does not start on %s, and says so by Start', async (model) => {
    chosen.model = model;
    openDraft();
    expect(start()).toHaveAttribute('aria-disabled', 'true');
    expect(start()).toHaveAccessibleDescription(/Test my draft is turned off for/);
    fireEvent.click(start());
    await new Promise(r => setTimeout(r, 0));
    expect(mockCreateDebate).not.toHaveBeenCalled();
  });

  it('offers a switch to an allowed model, naming the company the draft would go to instead, and then starts', async () => {
    openDraft();
    const button = await screen.findByRole('button', { name: /^Switch to .*Sonnet 5\.6/ });
    expect(screen.getByText(/Switching sends your draft to Anthropic Claude instead\./)).toBeInTheDocument();
    fireEvent.click(button);
    expect(screen.queryByText(/Test my draft is turned off/)).not.toBeInTheDocument();
    await vi.waitFor(() => expect(start()).toBeEnabled());
    fireEvent.click(start());
    await vi.waitFor(() => expect(mockCreateDebate).toHaveBeenCalled());
    expect(mockCreateDebate.mock.calls[0][6]).toBe('claude-sonnet-5-6');
  });

  it('with no key for an allowed model, says which company\u2019s key to add', async () => {
    chosen.keys = { gemini: true };
    openDraft();
    expect(await screen.findByText(/To use it, add an Anthropic Claude key\./)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add a key' })).toBeInTheDocument();
  });

  it('shows the untested note, and starts', async () => {
    server.access = 'untested';
    openDraft();
    expect(screen.getByText(/we haven\u2019t tested Test my draft with .*so it may miss problems/)).toBeInTheDocument();
    await vi.waitFor(() => expect(start()).toBeEnabled());
    expect(start()).not.toHaveAttribute('aria-disabled');
  });

  it('shows only the free-tier line when that applies too', () => {
    vi.stubEnv('VITE_TARGET', 'web');
    server.level = 'free';
    renderWithTopic(<NewDebateDialog onClose={() => {}} initialUse="test_draft" />);
    expect(screen.queryByText(/Test my draft is turned off/)).not.toBeInTheDocument();
  });

  it('leaves other debates alone', () => {
    renderWithTopic(<NewDebateDialog onClose={() => {}} initialTopic="Does X cause Y?" />);
    expect(screen.getByRole('button', { name: 'Start debate' })).not.toHaveAttribute('aria-disabled');
    expect(screen.queryByText(/Test my draft is turned off/)).not.toBeInTheDocument();
  });
});
