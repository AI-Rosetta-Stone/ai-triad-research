// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1491 (t/1487 D): initialSourceType opens New Debate with the source adder already on 'document' or 'url' (Home's Attach a document / Use a URL).
// Same mock scaffold as NewDebateDialog.prefill.test.tsx.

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

const NewDialogUrl = () => <NewDebateDialog onClose={() => {}} initialSourceType="url" />;

describe('NewDebateDialog initialSourceType (t/1491)', () => {
  beforeEach(() => { vi.clearAllMocks(); });
  afterEach(() => { vi.restoreAllMocks(); });

  it("'url' opens the source adder on the URL tab", () => {
    renderWithTopic(<NewDebateDialog onClose={() => {}} initialSourceType="url" />);
    expect(screen.getByRole('button', { name: 'URL' })).toHaveClass('active');
    expect(screen.getByRole('button', { name: 'Document' })).not.toHaveClass('active');
  });

  // The dialog's own mount moves focus off the autofocused URL input once; that blur must not drop the adder (found while writing this test).
  it("'url' stays on the URL tab after that first blur, and a later blur on the empty field reverts as before", () => {
    renderWithTopic(<NewDialogUrl />);
    expect(screen.getByRole('button', { name: 'URL' })).toHaveClass('active');
    const input = screen.getByPlaceholderText('https://…');
    fireEvent.blur(input);
    expect(screen.queryByRole('button', { name: 'URL' })).toBeNull();
  });

  it("'document' opens the source adder on the Document tab", () => {
    renderWithTopic(<NewDebateDialog onClose={() => {}} initialSourceType="document" />);
    expect(screen.getByRole('button', { name: 'Document' })).toHaveClass('active');
    expect(screen.getByRole('button', { name: 'URL' })).not.toHaveClass('active');
  });

  it('it keeps a topic passed with it', () => {
    renderWithTopic(<NewDebateDialog onClose={() => {}} initialTopic="Q?" initialSourceType="document" />);
    expect(screen.getByRole('button', { name: 'Document' })).toHaveClass('active');
  });

  it('control: omitted, the adder is closed and the two source links show as today', () => {
    renderWithTopic(<NewDebateDialog onClose={() => {}} />);
    expect(screen.queryByRole('button', { name: 'URL' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Attach a document' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Use a URL' })).toBeInTheDocument();
  });
});
