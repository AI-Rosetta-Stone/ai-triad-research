// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3809, t/3839: with the switch on, Start names who receives the draft, and saves its parts with that choice.

import type { BackendId } from '@lib/ai-client/types';
import { renderWithTopic } from '../../topic/testing';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, screen, fireEvent } from '@testing-library/react';
import { DEFAULT_AUDIENCE } from '@lib/debate/types';

const { record } = vi.hoisted(() => ({ record: vi.fn() }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record, setEventContext: vi.fn() }) }));

vi.mock('../../hooks/useGeminiOnboarding', () => ({
  useGeminiOnboarding: () => ({ modalProps: { open: false, onClose: () => {} }, checkAndShow: vi.fn() }),
}));

const free = vi.hoisted(() => ({ tier: false }));
vi.mock('../../hooks/useTierInfo', () => ({
  useTierInfo: () => ({ tier: null, usage: null, loading: false, refresh: vi.fn() }),
  isFreeTier: () => free.tier,
}));

vi.mock('./draftParts.flag', () => ({ DRAFT_PARTS_ENABLED: true }));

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
const { DraftRecipientsNotice } = await import('./DraftRecipientsNotice');
const { api } = await import('@bridge');

const DRAFT = '## Section 1\n\nRequire audits.\n\nPublish the results.\n';
const AFTER = 'Nothing goes to an AI company until you have checked the passages.';
const keys = (claude: boolean) => vi.mocked(api.hasApiKey).mockImplementation(async (b: string) => b === 'gemini' || (claude && b === 'claude'));
const open = () => {
  renderWithTopic(<NewDebateDialog onClose={() => {}} initialUse="test_draft" />);
  fireEvent.change(screen.getByLabelText(/Your draft or proposal/), { target: { value: DRAFT } });
};
async function started() {
  fireEvent.click(screen.getByRole('button', { name: 'Next: check the passages' }));
  await vi.waitFor(() => expect(mockCreateDebate).toHaveBeenCalled());
  const call = mockCreateDebate.mock.calls[0];
  return { model: call[6] as string, draft: (call[10] as { draftTest: { parts: { id: string; text: string; after: string }[]; agenda: string[]; ai_companies: unknown } }).draftTest };
}

beforeEach(() => { vi.clearAllMocks(); mockCreateDebate.mockResolvedValue('deb-1'); keys(true); free.tier = false; });

describe('Start a draft cut into parts', () => {
  it('names both companies, preselected, and saves the parts with them and the model shown', async () => {
    open();
    expect(await screen.findByRole('radio', { name: 'Use both companies' })).toBeChecked();
    expect(screen.getByText(new RegExp(`runs the debate and .+ checks the list of problems\\. Both receive text from your draft, under their own terms\\. ${AFTER}`))).toBeInTheDocument();
    const { model, draft } = await started();
    expect(model).toBe('gemini-flash');
    expect(mockCreateDebate.mock.calls[0][8]).toBeUndefined(); // t/3936: no temperature is saved on a draft
    expect(draft.ai_companies).toEqual({ run: 'gemini', check: 'claude' });
    expect(draft.parts.map(p => p.text + p.after).join('')).toBe(DRAFT);
    expect(draft.agenda).toEqual(draft.parts.map(p => p.id));
    expect(api.generateText).not.toHaveBeenCalled();
  });

  it('saves only the first company when the author chooses it', async () => {
    open();
    fireEvent.click(await screen.findByRole('radio', { name: /^Use only / }));
    expect(screen.getByText(/receives your draft, under its terms\. Nothing goes to /)).toBeInTheDocument();
    expect((await started()).draft.ai_companies).toEqual({ run: 'gemini' });
  });

  it('offers no choice with one key', async () => {
    keys(false);
    open();
    await vi.waitFor(() => expect(api.hasApiKey).toHaveBeenCalledWith('claude'));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(screen.queryByRole('radio', { name: /companies/ })).toBeNull();
    expect((await started()).draft.ai_companies).toEqual({ run: 'gemini' });
  });

  it('on the free tier names only its one company, whatever other keys are stored', async () => {
    free.tier = true;
    open();
    await vi.waitFor(() => expect(api.hasApiKey).toHaveBeenCalledWith('claude'));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(screen.queryByRole('radio', { name: /companies/ })).toBeNull();
    expect((await started()).draft.ai_companies).toEqual({ run: 'gemini' });
  });

  it('leaves an ordinary debate whole, with its own model setting', async () => {
    renderWithTopic(<NewDebateDialog onClose={() => {}} initialTopic="Does X cause Y?" />);
    await vi.waitFor(() => expect(api.hasApiKey).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: 'Start debate' }));
    await vi.waitFor(() => expect(mockCreateDebate).toHaveBeenCalled());
    const call = mockCreateDebate.mock.calls[0];
    expect((call[10] as { draftTest?: unknown }).draftTest).toBeUndefined();
    expect(call[6]).toBeUndefined();
    expect(call[8]).toBeTypeOf('number');
  });

  it('offers no link draft, whose text could not be cut into parts here', () => {
    open();
    expect(screen.queryByRole('button', { name: 'Add from a link' })).toBeNull();
  });
});

describe('the words for a local model (t/3809#13)', () => {
  const show = (check: 'claude' | undefined, useBoth: boolean) =>
    renderWithTopic(<DraftRecipientsNotice companies={{ run: 'ollama', ...(check && { check }) }} useBoth={useBoth} onUseBoth={() => {}} />).container.querySelector('p')!.textContent;
  const LOCAL = 'Your draft goes to your own Ollama server, not to an AI company.';

  it('says nothing about a company when none is used', () => {
    expect(show(undefined, true)).toBe(LOCAL);
    expect(show('claude', false)).toBe(LOCAL);
  });

  it('uses the two-company words when a company checks', () => {
    expect(show('claude', true)).toMatch(/^Your Ollama server runs the debate and .+ checks the list of problems\./);
  });
});

describe('the Google key warning (t/3858)', () => {
  const shown = (companies: { run: BackendId; check?: BackendId }, useBoth: boolean) =>
    renderWithTopic(<DraftRecipientsNotice companies={companies} useBoth={useBoth} onUseBoth={() => {}} />).container.textContent ?? '';

  it.each([
    ['Google runs the debate', { run: 'gemini' as const }, false, true],
    ['Google is the second reader', { run: 'claude' as const, check: 'gemini' as const }, true, true],
    ['the second reader was turned down', { run: 'claude' as const, check: 'gemini' as const }, false, false],
    ['no Google', { run: 'claude' as const }, false, false],
  ])('%s', (_case, companies, useBoth, warned) => {
    expect(shown(companies, useBoth).includes('Note: if your Google key has no billing')).toBe(warned);
  });
});

describe('Temperature in the settings (t/3936)', () => {
  const modelSettings = () => {
    fireEvent.click(screen.getAllByRole('button', { name: /settings/i })[0]);
    fireEvent.click(screen.getByRole('button', { name: /^Model & providers/ }));
  };

  it('is not offered for a draft', async () => {
    open();
    await vi.waitFor(() => expect(api.hasApiKey).toHaveBeenCalled());
    modelSettings();
    expect(screen.getByRole('heading', { name: 'Model & providers' })).toBeInTheDocument();
    expect(screen.queryByLabelText(/temperature/i)).toBeNull();
  });

  it('is offered for an ordinary debate', async () => {
    renderWithTopic(<NewDebateDialog onClose={() => {}} initialTopic="Does X cause Y?" />);
    await vi.waitFor(() => expect(api.hasApiKey).toHaveBeenCalled());
    modelSettings();
    expect(screen.getAllByLabelText(/temperature/i).length).toBeGreaterThan(0);
  });
});

describe('depth and audience on the start form (t/4002, Design)', () => {
  beforeEach(() => { vi.clearAllMocks(); mockCreateDebate.mockResolvedValue('deb-1'); keys(true); });
  const presets = () => screen.queryByRole('radiogroup', { name: 'Debate preset' });
  const audience = () => screen.queryByLabelText('Written for');

  it.each(['explore', 'teach_argument'] as const)('%s still offers both', use => {
    renderWithTopic(<NewDebateDialog onClose={() => {}} initialUse={use} />);
    expect(presets()).toBeTruthy();
    expect(audience()).toBeTruthy();
  });

  it('Test my draft offers neither, and saves none of what was chosen before switching to it', async () => {
    renderWithTopic(<NewDebateDialog onClose={() => {}} initialUse="explore" />);
    fireEvent.click(screen.getByRole('radio', { name: /Socratic/ }));
    fireEvent.change(screen.getByLabelText('Written for'), { target: { value: 'industry_leaders' } });
    fireEvent.click(screen.getByRole('button', { name: 'Test my draft' }));
    fireEvent.change(screen.getByLabelText(/Your draft or proposal/), { target: { value: DRAFT } });
    expect(presets()).toBeNull();
    expect(audience()).toBeNull();
    await started();
    const call = mockCreateDebate.mock.calls[0];
    expect((call[1] as string[]).length).toBe(3);
    expect(call[7]).toBeUndefined();
    expect(call[9]).toBe(DEFAULT_AUDIENCE);
    expect(Object.keys(call[10] as object)).not.toContain('phaseBoundsOverride');
    expect(Object.keys(call[10] as object)).not.toContain('stepMode');
  });
});
