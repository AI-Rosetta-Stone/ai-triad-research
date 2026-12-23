// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1393 (Design D-36 A): the Voices panel shows each perspective's one-line 'how they argue' text and a 'Profile' link that opens
// the profile without changing the choice. Mock scaffold copied from NewDebateDialog.settingsOrder.test.tsx.

import { renderWithTopic } from '../../topic/testing';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, fireEvent, act } from '@testing-library/react';

vi.mock('../../hooks/useGeminiOnboarding', () => ({
  useGeminiOnboarding: () => ({ modalProps: { open: false, onClose: () => {} }, checkAndShow: vi.fn() }),
}));

vi.mock('../../hooks/useTierInfo', () => ({
  useTierInfo: () => ({ tier: null, usage: null, loading: false, refresh: vi.fn() }),
  isFreeTier: () => false,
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
  GeminiOnboardingModal: () => null,
}));

vi.mock('../../hooks/useAuthStatus', () => ({
  useAuthStatus: () => ({ anonymous: false }),
  useUserProfile: () => null,
}));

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

const { PerspectiveProfileHost } = await import('../perspectiveProfile/PerspectiveProfileHost');
const { closePerspectiveProfile } = await import('../perspectiveProfile/openPerspectiveProfile');
const { getPerspectiveProfile } = await import('@lib/electron-shared/perspectiveProfiles/index');

describe('NewDebateDialog voices panel — perspective profiles (t/1393)', () => {
  beforeEach(() => { vi.clearAllMocks(); });
  afterEach(() => { act(() => closePerspectiveProfile()); vi.restoreAllMocks(); });

  const openVoices = () => fireEvent.click(screen.getByRole('button', { name: /change voices/i }));

  it('each of the three perspectives shows its one-line "how they argue" text and a Profile link', () => {
    renderWithTopic(<NewDebateDialog onClose={() => {}} />);
    openVoices();
    for (const camp of ['accelerationist', 'safetyist', 'skeptic'] as const) {
      expect(screen.getByText(getPerspectiveProfile(camp).howTheyArgueLine)).toBeTruthy();
    }
    expect(screen.getAllByRole('button').filter(b => /^Profile: /.test(b.getAttribute('aria-label') ?? ''))).toHaveLength(3);
  });

  it('Profile opens the camp profile and leaves the debater checkbox as it was', () => {
    renderWithTopic(<><NewDebateDialog onClose={() => {}} /><PerspectiveProfileHost /></>);
    openVoices();
    const boxes = () => (screen.getAllByRole('checkbox') as HTMLInputElement[]).map(b => b.checked);
    const before = boxes();
    fireEvent.click(screen.getByRole('button', { name: 'Profile: Safetyist' }));
    expect(screen.getByRole('dialog', { name: 'Safetyist perspective profile' })).toBeTruthy();
    expect(boxes()).toEqual(before);
  });
});
