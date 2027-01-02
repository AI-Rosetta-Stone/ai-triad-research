// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3772: the use switch in New debate and the Test my draft fields. The author's two answers are private (t/3770#2): they go to createDebate, and into no log.

import { renderWithTopic } from '../../topic/testing';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';

// The website build: the parts switch is off there (t/3885). The desktop flow is NewDebateDialog.draftParts.
vi.mock('./draftParts.flag', () => ({ DRAFT_PARTS_ENABLED: false }));
const { record } = vi.hoisted(() => ({ record: vi.fn() }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record, setEventContext: vi.fn() }) }));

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

const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

async function started() {
  fireEvent.click(screen.getByRole('button', { name: /^(Start debate|Next: check the passages)$/ }));
  await vi.waitFor(() => expect(mockCreateDebate).toHaveBeenCalled());
  const call = mockCreateDebate.mock.calls[0];
  return { topic: call[0] as string, sourceType: call[3] as string, content: call[5] as string, options: call[10] as Record<string, unknown> };
}

describe('NewDebateDialog, what the debate is for (t/3772)', () => {
  beforeEach(() => { vi.clearAllMocks(); mockCreateDebate.mockResolvedValue('deb-1'); });

  it('opens on Explore a question and saves no use', async () => {
    renderWithTopic(<NewDebateDialog onClose={() => {}} initialTopic="Does X cause Y?" />);
    expect(screen.getByRole('button', { name: 'Explore a question' })).toHaveAttribute('aria-pressed', 'true');
    const { options } = await started();
    expect(options.use).toBeUndefined();
    expect(options.authorPrivate).toBeUndefined();
  });

  it.each([['test_draft', /Your draft or proposal/], ['teach_argument', /Topic/]] as const)('opened with %s from Home, focus lands in its box', (use, label) => {
    renderWithTopic(<NewDebateDialog onClose={() => {}} initialUse={use} />);
    expect(screen.getByLabelText(label)).toHaveFocus();
  });

  it.each([['test_draft', 'Upload a file'], ['explore', 'Attach a document']] as const)('a file from a Windows path names the topic by its file name, not the path (%s)', async (use, button) => {
    const { api } = await import('@bridge');
    vi.mocked(api.pickDocumentFile).mockResolvedValue({ cancelled: false, filePath: 'C:\\Users\\someone\\plan.md', content: 'The plan.' });
    renderWithTopic(<NewDebateDialog onClose={() => {}} initialUse={use} />);
    press(button);
    if (use === 'explore') press('Pick file\u2026');
    await vi.waitFor(() => expect(screen.getByRole('button', { name: /^(Start debate|Next: check the passages)$/ })).toBeEnabled());
    expect((await started()).topic).toBe(use === 'explore' ? 'Discuss: plan' : 'Discuss: plan.md');
  });

  it.each([
    ['kept', null, 'Discuss: Old.md', 'Old.md'],
    ['typed over', 'A new proposal.', 'Discuss: A new proposal.', ''],
  ] as const)('a picked file %s: its name is the source only while the draft is still its text', async (_case, typed, topic, sourceRef) => {
    const { api } = await import('@bridge');
    vi.mocked(api.pickDocumentFile).mockResolvedValue({ cancelled: false, filePath: 'C:\\Users\\someone\\Old.md', content: 'Old text.' });
    renderWithTopic(<NewDebateDialog onClose={() => {}} initialUse="test_draft" />);
    press('Upload a file');
    await vi.waitFor(() => expect(screen.getByText('Old.md')).toBeInTheDocument());
    if (typed) type(/Your draft or proposal/, typed);
    expect((await started()).topic).toBe(topic);
    expect(mockCreateDebate.mock.calls[0][4]).toBe(sourceRef);
  });

  it('an ordinary document debate saves the picked file\u2019s name, never its path (t/3816)', async () => {
    const { api } = await import('@bridge');
    vi.mocked(api.pickDocumentFile).mockResolvedValue({ cancelled: false, filePath: 'C:\\Users\\someone\\plan.md', content: 'The plan.' });
    renderWithTopic(<NewDebateDialog onClose={() => {}} />);
    press('Attach a document');
    press('Pick file\u2026');
    await vi.waitFor(() => expect(screen.getByRole('button', { name: /^(Start debate|Next: check the passages)$/ })).toBeEnabled());
    await started();
    expect(mockCreateDebate.mock.calls[0][4]).toBe('plan.md');
  });

  it('while the parts switch is off, a draft is not cut into parts and no company is asked about (t/3839)', async () => {
    renderWithTopic(<NewDebateDialog onClose={() => {}} initialUse="test_draft" />);
    type(/Your draft or proposal/, 'Require audits.');
    expect(screen.getByRole('button', { name: 'Add from a link' })).toBeInTheDocument();
    const { options } = await started();
    expect(screen.queryByText('Who will receive your draft')).toBeNull();
    expect(options.draftTest).toBeUndefined();
  });

  it('says what comes next on a draft, refused or busy too, and Start debate on every other use (t/4002)', async () => {
    mockCreateDebate.mockReturnValue(new Promise(() => {}));
    renderWithTopic(<NewDebateDialog onClose={() => {}} initialTopic="Does X cause Y?" />);
    for (const use of ['Explore a question', 'Teach an argument']) {
      press(use);
      expect(screen.getByRole('button', { name: 'Start debate' })).toBeInTheDocument();
    }
    press('Test my draft');
    const next = () => screen.getByRole('button', { name: 'Next: check the passages' });
    type(/Your draft or proposal/, '');
    expect(next()).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Start debate' })).toBeNull();
    type(/Your draft or proposal/, 'Require audits.');
    fireEvent.click(next());
    await vi.waitFor(() => expect(mockCreateDebate).toHaveBeenCalled());
    expect(next()).toBeDisabled();
    expect(screen.queryByRole('button', { name: /Start/ })).toBeNull();
  });

  it('saves the use the reader picks', async () => {
    renderWithTopic(<NewDebateDialog onClose={() => {}} initialTopic="Does X cause Y?" />);
    press('Teach an argument');
    expect((await started()).options.use).toBe('teach_argument');
  });

  it('opened for Test my draft: the pasted draft is the source, and the private answers reach createDebate and no log', async () => {
    renderWithTopic(<NewDebateDialog onClose={() => {}} initialUse="test_draft" />);
    expect(screen.getByRole('button', { name: 'Next: check the passages' })).toBeDisabled();
    type(/Your draft or proposal/, 'Require audits of frontier models.\nMore detail.');
    type(/Who decides on it/, 'ZZPRIVATE-WHO');
    type(/What is fixed/, 'ZZPRIVATE-FIXED');
    const sent = await started();
    expect(sent.sourceType).toBe('document');
    expect(sent.content).toBe('Require audits of frontier models.\nMore detail.');
    expect(sent.topic).toBe('Discuss: Require audits of frontier models.');
    expect(sent.options.use).toBe('test_draft');
    expect(sent.options.authorPrivate).toEqual({ decides: 'ZZPRIVATE-WHO', fixed: 'ZZPRIVATE-FIXED' });
    expect(record).toHaveBeenCalled();
    expect(JSON.stringify(record.mock.calls)).not.toContain('ZZPRIVATE');
  });

  it('answers typed for a draft are not saved once another use is chosen', async () => {
    renderWithTopic(<NewDebateDialog onClose={() => {}} initialUse="test_draft" />);
    type(/What is fixed/, 'ZZPRIVATE-FIXED');
    press('Explore a question');
    fireEvent.change(screen.getByPlaceholderText('What should the AI debate?'), { target: { value: 'Does X cause Y?' } });
    expect((await started()).options.authorPrivate).toBeUndefined();
  });
});
