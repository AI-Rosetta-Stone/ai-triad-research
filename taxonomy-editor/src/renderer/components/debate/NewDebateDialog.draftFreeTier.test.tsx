// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3859: on the website without a key of their own, nobody starts a Test my draft debate: the draft would go to a free service that may train on it.

import { renderWithTopic } from '../../topic/testing';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';

const { record } = vi.hoisted(() => ({ record: vi.fn() }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record, setEventContext: vi.fn() }) }));

vi.mock('../../hooks/useGeminiOnboarding', () => ({
  useGeminiOnboarding: () => ({ modalProps: { open: false, onClose: () => {} }, checkAndShow: vi.fn() }),
}));

/** `shown` is the tier the page holds; `now` is what the server answers at Start. */
const server = vi.hoisted(() => ({ shown: null as { level: string } | null, loading: false, now: vi.fn(), anonymous: false }));
vi.mock('../../hooks/useTierInfo', () => ({
  useTierInfo: () => ({ tier: server.shown, usage: null, loading: server.loading, refresh: vi.fn() }),
  isFreeTier: () => server.shown?.level === 'free',
}));
vi.mock('../../bridge/web-bridge', () => ({ bridgeGet: server.now }));

const parts = vi.hoisted(() => ({ on: true }));
vi.mock('./draftParts.flag', () => ({ get DRAFT_PARTS_ENABLED() { return parts.on; } }));

// These tests are about something else, on made-up model ids: the model rule (t/3868) has its own.
vi.mock('@lib/debate/draftTest/host', async importOriginal => ({ ...await importOriginal<typeof import('@lib/debate/draftTest/host')>(), draftModelAccess: () => 'passed' }));

const mockCreateDebate = vi.hoisted(() => vi.fn().mockResolvedValue('deb-1'));

vi.mock('../../hooks/useDebateStore', () => {
  const hook = () => ({ createDebate: mockCreateDebate, loadDebate: vi.fn() });
  hook.getState = () => ({ updatePhase: vi.fn(), saveDebate: vi.fn().mockResolvedValue(undefined) });
  return { useDebateStore: hook };
});

vi.mock('../../hooks/useTaxonomyStore', () => {
  const hook = () => ({ aiBackend: 'gemini', geminiModel: 'gemini-flash', situations: [] });
  hook.getState = () => ({});
  return {
    useTaxonomyStore: hook,
    MODELS_BY_BACKEND: { gemini: [{ value: 'gemini-flash', label: 'Flash' }] },
    AI_BACKENDS: [{ value: 'gemini', label: 'Gemini' }],
    DEBATE_TIERS: { basic: { gemini: 'gemini-flash' } },
    FALLBACK_CHAINS: {},
    initAIModels: vi.fn().mockResolvedValue(undefined),
    backendForModel: () => 'gemini',
    backendForModelWithFallback: () => 'gemini',
  };
});

vi.mock('@bridge', () => ({
  api: {
    hasApiKey: vi.fn().mockResolvedValue(true),
    getAvailableBackends: vi.fn().mockResolvedValue([{ id: 'gemini', available: true }]),
    refreshAIModels: vi.fn().mockResolvedValue(undefined),
    generateText: vi.fn().mockResolvedValue({ text: '' }),
    pickDocumentFile: vi.fn(),
    fetchUrlContent: vi.fn(),
    openDebateWindow: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock('../settings/GeminiOnboardingModal', () => ({ GeminiOnboardingModal: () => null }));
vi.mock('../../hooks/useAuthStatus', () => ({ useAuthStatus: () => ({ anonymous: server.anonymous }), useUserProfile: () => null }));

Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
});

const { NewDebateDialog } = await import('./NewDebateDialog');
const { DRAFT_CHECKING, DRAFT_NEEDS_KEY } = await import('../../bridge/draftFreeTier');

const openDraft = () => {
  renderWithTopic(<NewDebateDialog onClose={() => {}} initialUse="test_draft" />);
  fireEvent.change(screen.getByLabelText(/Your draft or proposal/), { target: { value: 'Require audits.' } });
};
const start = () => screen.getByRole('button', { name: 'Next: check the passages' });
const choice = () => screen.getByRole('button', { name: 'Test my draft' });

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('VITE_TARGET', 'web');
  parts.on = true;
  Object.assign(server, { shown: { level: 'byok' }, loading: false, anonymous: false });
  server.now.mockResolvedValue({ level: 'byok' });
});
afterEach(() => vi.unstubAllEnvs());

describe('Test my draft on the website without your own key (t/3859)', () => {
  it('is visible but off for a signed-in person on the free tier, and says why with a way to add a key', () => {
    server.shown = { level: 'free' };
    openDraft();
    expect(choice()).toHaveAttribute('aria-disabled', 'true');
    expect(choice()).toHaveAccessibleDescription(new RegExp(DRAFT_NEEDS_KEY));
    expect(screen.getByRole('button', { name: 'Add a key' })).toBeInTheDocument();
    expect(start()).toBeDisabled();
  });

  it('asks a visitor to sign in', () => {
    Object.assign(server, { shown: { level: 'free' }, anonymous: true });
    openDraft();
    expect(document.getElementById('ndd-draft-off')).toContainElement(screen.getAllByRole('link', { name: 'Sign in with GitHub' })[0]);
    expect(start()).toBeDisabled();
  });

  it.each([['the tier is still loading', true, DRAFT_CHECKING], ['the tier check failed', false, DRAFT_NEEDS_KEY]])('stays closed while %s', (_case, loading, line) => {
    Object.assign(server, { shown: null, loading });
    openDraft();
    expect(choice()).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText(line, { exact: false })).toBeInTheDocument();
    expect(start()).toBeDisabled();
  });

  it('cannot be chosen from another use', () => {
    server.shown = { level: 'free' };
    renderWithTopic(<NewDebateDialog onClose={() => {}} />);
    fireEvent.click(choice());
    expect(choice()).toHaveAttribute('aria-pressed', 'false');
  });

  it('starts with your own key', async () => {
    openDraft();
    expect(screen.queryByText(DRAFT_NEEDS_KEY, { exact: false })).toBeNull();
    fireEvent.click(start());
    await vi.waitFor(() => expect(mockCreateDebate).toHaveBeenCalled());
  });

  it.each([['lost the key', () => server.now.mockResolvedValue({ level: 'free' })], ['cannot be checked', () => server.now.mockRejectedValue(new Error('offline'))]])(
    'does not start when the reader has %s since the dialog opened', async (_case, change) => {
      change();
      openDraft();
      fireEvent.click(start());
      await vi.waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(DRAFT_NEEDS_KEY));
      expect(mockCreateDebate).not.toHaveBeenCalled();
    });

  it('does not send to Google when only the free service would take it, whatever other key the reader has', async () => {
    server.now.mockResolvedValue({ level: 'byok', helperStepsUseFreeKey: true });
    openDraft();
    fireEvent.click(start());
    await vi.waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(DRAFT_NEEDS_KEY));
    expect(mockCreateDebate).not.toHaveBeenCalled();
  });

  it('makes one debate when Start is clicked twice while the server is being asked', async () => {
    let answer: (tier: { level: string }) => void = () => {};
    server.now.mockReturnValue(new Promise(resolve => { answer = resolve; }));
    openDraft();
    fireEvent.click(start());
    fireEvent.click(start());
    answer({ level: 'byok' });
    await vi.waitFor(() => expect(mockCreateDebate).toHaveBeenCalled());
    expect(server.now).toHaveBeenCalledOnce();
    expect(mockCreateDebate).toHaveBeenCalledOnce();
  });

  it('is not listed on the website while the switch is off (t/3831)', () => {
    parts.on = false;
    server.shown = { level: 'free' };
    renderWithTopic(<NewDebateDialog onClose={() => {}} />);
    expect(screen.queryByRole('button', { name: 'Test my draft' })).toBeNull();
    expect(screen.queryByText(DRAFT_NEEDS_KEY, { exact: false })).toBeNull();
  });

  it('stays in the desktop app while the switch is off', () => {
    parts.on = false;
    vi.stubEnv('VITE_TARGET', 'electron');
    renderWithTopic(<NewDebateDialog onClose={() => {}} />);
    expect(screen.getByRole('button', { name: 'Test my draft' })).toBeTruthy();
  });

  it('leaves the desktop app alone', async () => {
    vi.stubEnv('VITE_TARGET', 'electron');
    Object.assign(server, { shown: null });
    openDraft();
    fireEvent.click(start());
    await vi.waitFor(() => expect(mockCreateDebate).toHaveBeenCalled());
    expect(server.now).not.toHaveBeenCalled();
  });
});
