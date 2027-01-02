// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4019: a draft with no key for any company gets one message, which says what to add, and nothing about who receives it.

import { renderWithTopic } from '../../topic/testing';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, screen, fireEvent, waitFor } from '@testing-library/react';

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
const { useSettingsDialog } = await import('../../hooks/useSettingsDialog');

const start = () => screen.getByRole('button', { name: 'Next: check the passages' });
const openDraft = () => {
  renderWithTopic(<NewDebateDialog onClose={() => {}} initialUse="test_draft" />);
  fireEvent.change(screen.getByLabelText(/Your draft or proposal/), { target: { value: 'My plan.' } });
};
const NO_KEY = /^To test a draft, add /;

beforeEach(() => {
  vi.clearAllMocks();
  chosen.model = 'gemini-3.5-flash-lite';
  chosen.keys = {};
  server.level = null;
  server.access = undefined;
  useSettingsDialog.getState().close();
});

describe('Test my draft with no key at all (t/4019)', () => {
  it('says once what to add, keeps Next off, and says nothing of who would receive the draft', async () => {
    openDraft();
    const line = await screen.findByText(NO_KEY);
    expect(line.textContent).toMatch(/^To test a draft, add (a|an) .*key.*\. Add a key$/);
    expect(start().hasAttribute('disabled')).toBe(true);
    expect(document.getElementById(start().getAttribute('aria-describedby')!)).toBe(line);
    expect(screen.queryByText(/turned off for/)).toBeNull();
    expect(screen.queryByText(/No API key for this model/)).toBeNull();
    expect(screen.queryByText('Who will receive your draft')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Add a key' }));
    expect(useSettingsDialog.getState().isOpen).toBe(true);
  });

  it('reads a key added from here once Settings closes, and then says why the model is off', async () => {
    openDraft();
    await screen.findByText(NO_KEY);
    act(() => useSettingsDialog.getState().open('apiKeys'));
    chosen.keys = { gemini: true };
    act(() => useSettingsDialog.getState().close());
    await waitFor(() => expect(screen.queryByText(NO_KEY)).toBeNull());
    expect(screen.getByText(/turned off for Flash Lite|turned off for/)).toBeTruthy();
    expect(screen.getByText('Who will receive your draft')).toBeTruthy();
  });

  it('leaves other debates with their own line', async () => {
    renderWithTopic(<NewDebateDialog onClose={() => {}} />);
    await act(async () => {});
    expect(screen.queryByText(NO_KEY)).toBeNull();
  });
});
