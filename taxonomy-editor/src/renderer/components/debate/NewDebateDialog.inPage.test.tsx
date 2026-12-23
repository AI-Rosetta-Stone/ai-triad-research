// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { renderWithTopic } from '../../topic/testing';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';

// t/1188: Start debate opens the new debate in this page and never opens a second window. The pop-out is a choice
// (the library row's button, covered by openInWindow.test.ts), not something Start does for the user.

const checkAndShow = vi.fn(async () => true);
const h = vi.hoisted(() => ({ createDebate: vi.fn(), loadDebate: vi.fn(), openDebateWindow: vi.fn() }));

const tierValue: any = { level: 'byok', pinnedModel: null, allowedBackends: ['gemini'], limits: { requestsPerMinute: 60, tokensPerDay: 1_000_000 } };

vi.mock('../../hooks/useGeminiOnboarding', () => ({
  useGeminiOnboarding: () => ({ modalProps: { open: false, onClose: () => {} }, checkAndShow }),
}));

vi.mock('../../hooks/useTierInfo', () => ({
  useTierInfo: () => ({ tier: tierValue, usage: null, loading: false, refresh: vi.fn() }),
    isFreeTier: (t: any) => t?.level === 'free',
}));

vi.mock('../../hooks/useDebateStore', () => {
  const hook = () => ({ createDebate: h.createDebate, loadDebate: h.loadDebate });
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
    DEBATE_TIERS: [],
    FALLBACK_CHAINS: {},
    initAIModels: vi.fn().mockResolvedValue(undefined),
    backendForModel: () => 'gemini',
    backendForModelWithFallback: () => 'gemini',
  };
});

vi.mock('@bridge', () => ({
  api: {
    hasApiKey: vi.fn().mockResolvedValue(true),
    getAvailableBackends: vi.fn().mockResolvedValue([]),
    refreshAIModels: vi.fn().mockResolvedValue(undefined),
    generateText: vi.fn().mockResolvedValue({ text: '' }),
    pickDocumentFile: vi.fn(),
    fetchUrlContent: vi.fn(),
    openDebateWindow: h.openDebateWindow,
  },
}));

vi.mock('../settings/GeminiOnboardingModal', () => ({
  GeminiOnboardingModal: ({ open }: { open: boolean }) => (open ? <div data-testid="gemini-modal" /> : null),
}));

vi.mock('../settings/geminiOnboardingState', () => ({
  shouldShowGeminiOnboarding: () => true,
  clearSessionDismiss: () => {},
}));

vi.mock('../../lib/clientConfig', () => ({
  getClientConfig: () => ({
    debate: { defaultConfrontationRounds: 2, defaultArgumentationRounds: 2, defaultConcludingRounds: 1 },
  }),
}));

const { NewDebateDialog } = await import('./NewDebateDialog');
const { api } = await import('@bridge');

describe('NewDebateDialog — a new debate opens in the same page (t/1188)', () => {
  beforeEach(() => { vi.clearAllMocks(); h.createDebate.mockResolvedValue('deb-1'); h.loadDebate.mockResolvedValue(undefined); });
  afterEach(() => { vi.restoreAllMocks(); });

  it('creates and loads the debate, closes the dialog, and opens no second window', async () => {
    const onClose = vi.fn();
    renderWithTopic(<NewDebateDialog onClose={onClose} />);
    const topic = await screen.findByPlaceholderText(/what should the ai debate/i);
    fireEvent.change(topic, { target: { value: 'Should we pause frontier training?' } });
    const startBtn = screen.getByRole('button', { name: /start debate/i });
    await waitFor(() => expect(startBtn).not.toBeDisabled());
    fireEvent.click(startBtn);

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(h.createDebate).toHaveBeenCalledTimes(1);
    expect(h.loadDebate).toHaveBeenCalledWith('deb-1'); // the active debate: the tab renders it in place
    expect(h.openDebateWindow).not.toHaveBeenCalled();
  });

  it('makes no title model call of its own (t/2149): the saved title is drafted from the source by createDebate, never from the Discuss: topic', async () => {
    renderWithTopic(<NewDebateDialog onClose={vi.fn()} />);
    const topic = await screen.findByPlaceholderText(/what should the ai debate/i);
    fireEvent.change(topic, { target: { value: 'Should we pause frontier training?' } });
    const startBtn = screen.getByRole('button', { name: /start debate/i });
    await waitFor(() => expect(startBtn).not.toBeDisabled());
    fireEvent.click(startBtn);
    await waitFor(() => expect(h.createDebate).toHaveBeenCalled());
    await new Promise(r => setTimeout(r, 0));
    expect(api.generateText).not.toHaveBeenCalled();
  });
});
