// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { renderWithTopic } from '../../topic/testing';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';

// t/1479: handleStart() must thread the locally-computed `freeTier` into the
// Gemini onboarding check so free-tier/anonymous sessions (which use the server
// key, not BYOK) are never prompted for a Gemini key. This guards the *wiring* —
// the hook's own free-tier short-circuit is covered in t/1478's scope.

// A never-resolving promise blocks handleStart's create path right after the
// onboarding check, so we assert the call without driving createDebate et al.
const checkAndShow = vi.fn(() => new Promise<boolean>(() => {}));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let tierValue: any;

vi.mock('../../hooks/useGeminiOnboarding', () => ({
  useGeminiOnboarding: () => ({ modalProps: { open: false, onClose: () => {} }, checkAndShow }),
}));

vi.mock('../../hooks/useTierInfo', () => ({
  useTierInfo: () => ({ tier: tierValue, usage: null, loading: false, refresh: vi.fn() }),
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  isFreeTier: (t: any) => t?.level === 'free',
}));

vi.mock('../../hooks/useDebateStore', () => {
  const hook = () => ({ createDebate: vi.fn().mockResolvedValue('deb-1'), loadDebate: vi.fn() });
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
    openDebateWindow: vi.fn().mockResolvedValue(undefined),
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

const freeTier = {
  level: 'free',
  pinnedModel: 'gemini-flash',
  allowedBackends: ['gemini'],
  limits: { requestsPerMinute: 5, tokensPerDay: 100_000 },
};
const byokTier = {
  level: 'byok',
  pinnedModel: null,
  allowedBackends: ['gemini'],
  limits: { requestsPerMinute: 60, tokensPerDay: 1_000_000 },
};

const { NewDebateDialog } = await import('./NewDebateDialog');

async function fillTopicAndStart() {
  const topic = await screen.findByPlaceholderText(/what should the ai debate/i);
  fireEvent.change(topic, { target: { value: 'Should we pause frontier training?' } });
  const startBtn = screen.getByRole('button', { name: /start debate/i });
  await waitFor(() => expect(startBtn).not.toBeDisabled());
  fireEvent.click(startBtn);
}

describe('NewDebateDialog — free-tier Gemini onboarding (t/1479)', () => {
  beforeEach(() => { vi.clearAllMocks(); });
  afterEach(() => { vi.restoreAllMocks(); });

  it('passes freeTier=true into the onboarding check on a free-tier session (no BYOK prompt)', async () => {
    tierValue = freeTier;
    renderWithTopic(<NewDebateDialog onClose={() => {}} />);
    await fillTopicAndStart();

    await waitFor(() => expect(checkAndShow).toHaveBeenCalledWith({ freeTier: true }));
    expect(screen.queryByTestId('gemini-modal')).not.toBeInTheDocument();
  });

  it('passes freeTier=false on a non-free (BYOK) session so the check still runs', async () => {
    tierValue = byokTier;
    renderWithTopic(<NewDebateDialog onClose={() => {}} />);
    await fillTopicAndStart();

    await waitFor(() => expect(checkAndShow).toHaveBeenCalledWith({ freeTier: false }));
  });
});

// t/3698: a signed-in user with no key of their own, on our free key. The server's `freeDebate` decides.
describe('NewDebateDialog — signed-in user on the free key (t/3698)', () => {
  beforeEach(() => { vi.clearAllMocks(); });
  const onFreeKey = (over: Record<string, unknown> = {}) => ({ ...freeTier, serverProvidedKey: true, freeDebate: { available: true, reason: null, model: 'gemini-flash', remaining: 2, quickTakeOnly: true, ...over } });
  const open = async () => {
    renderWithTopic(<NewDebateDialog onClose={() => {}} />);
    fireEvent.change(await screen.findByPlaceholderText(/what should the ai debate/i), { target: { value: 'Should we pause?' } });
  };

  it('says our key and model will be used, locks the other presets and lets them start', async () => {
    tierValue = onFreeKey();
    await open();
    expect(screen.getByText(/This debate will use our free key and Flash\./)).toBeInTheDocument();
    expect(screen.getAllByText('Needs your own key')).toHaveLength(2);
    expect(screen.getByText(/On our free key, you can run Quick take debates\./)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: /start debate/i })).not.toBeDisabled());
  });

  it.each([
    ['daily_limit', /No free debates left for today\./],
    ['address_limit', /No free debates left for today\./],
    ['region', /isn't available where you are/],
    ['off', /Free debates are off right now\./],
  ])('shows the reason and keeps Start off when the server says %s', async (reason, line) => {
    tierValue = onFreeKey({ available: false, reason });
    await open();
    expect(screen.getByText(line)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /start debate/i })).toBeDisabled();
    expect(screen.queryByText(/No API key/)).not.toBeInTheDocument();
  });

  it('leaves someone using their own key unlocked', async () => {
    tierValue = { ...byokTier, freeDebate: onFreeKey().freeDebate };
    await open();
    expect(screen.queryByText('Needs your own key')).not.toBeInTheDocument();
    expect(screen.queryByText(/our free key/)).not.toBeInTheDocument();
  });
});
