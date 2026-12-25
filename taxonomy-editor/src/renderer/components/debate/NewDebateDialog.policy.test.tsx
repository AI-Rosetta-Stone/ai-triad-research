// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3304: a debate started from a policy opens with the background filled but not focused, stores the policy id as its source, and says when it was created.

import { renderWithTopic } from '../../topic/testing';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';

vi.mock('../../hooks/useGeminiOnboarding', () => ({
  useGeminiOnboarding: () => ({ modalProps: { open: false, onClose: () => {} }, checkAndShow: vi.fn() }),
}));

vi.mock('../../hooks/useTierInfo', () => ({
  useTierInfo: () => ({ tier: null, usage: null, loading: false, refresh: vi.fn() }),
  isFreeTier: () => false,
}));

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
    AI_BACKENDS: [{ value: 'gemini', label: 'Gemini' }, { value: 'claude', label: 'Claude' }],
    DEBATE_TIERS: { basic: { gemini: 'gemini-flash', claude: 'claude-haiku' } },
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
vi.mock('../../hooks/useAuthStatus', () => ({ useAuthStatus: () => ({ anonymous: false }), useUserProfile: () => null }));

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

describe('NewDebateDialog from a policy (t/3304)', () => {
  beforeEach(() => { vi.clearAllMocks(); mockCreateDebate.mockResolvedValue('deb-1'); });
  afterEach(() => { vi.restoreAllMocks(); });

  it('opens the background filled and unfocused, and sends it with the policy id', async () => {
    const onCreated = vi.fn();
    renderWithTopic(<NewDebateDialog onClose={() => {}} onCreated={onCreated} initialTopic="Should we adopt this policy: X?" initialBackground="Ideas that mention it" policyId="pol-007" />);
    const box = screen.getByLabelText('Background context');
    expect(box).toHaveValue('Ideas that mention it');
    expect(document.activeElement).not.toBe(box);

    fireEvent.click(screen.getByRole('button', { name: /start debate/i }));
    await vi.waitFor(() => expect(onCreated).toHaveBeenCalled());
    const call = mockCreateDebate.mock.calls[0]!;
    expect([call[3], call[4]]).toEqual(['topic', 'pol-007']);
    expect(call[10]).toMatchObject({ background: 'Ideas that mention it' });
  });

  it('leaves the background closed when the policy has none', () => {
    renderWithTopic(<NewDebateDialog onClose={() => {}} initialTopic="Should we adopt this policy: X?" initialBackground="" policyId="pol-007" />);
    expect(screen.queryByLabelText('Background context')).toBeNull();
  });
});
