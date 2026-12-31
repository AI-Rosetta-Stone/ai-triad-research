// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/968 (Design p/25#383): Explore first with anonymous debates OFF says so (the t/961 line with the sign-in links)
// and makes no second debate; a server 403 anon_debates_disabled shows the same line, never its sentence.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({ off: false, createDebate: vi.fn(), beginDebate: vi.fn(), runOpeningStatements: vi.fn(), record: vi.fn() }));

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: h.record }) }));
vi.mock('../../hooks/useAnonDebatesOff', () => ({ useAnonDebatesOff: () => h.off }));
vi.mock('react-markdown', () => ({ default: ({ children }: { children: string }) => <div>{children}</div> }));
vi.mock('remark-gfm', () => ({ default: {} }));
vi.mock('./utils', () => ({ speakerLabel: (s: string) => s, fixMarkdownLinks: (s: string) => s }));
vi.mock('./TopicCritique', () => ({ TopicCritiqueCard: () => null, DIMENSION_LABELS: {}, RATING_COLORS: {} }));
vi.mock('../../utils/lineageMatcher', () => ({ lineageMarkdownComponents: {} }));
vi.mock('../../topic/seats', () => ({ useTopicSeats: () => [] }));
vi.mock('zustand/react/shallow', () => ({ useShallow: (fn: unknown) => fn }));
vi.mock('../../hooks/useTaxonomyStore', () => ({
  MODELS_BY_BACKEND: { gemini: [{ value: 'gemini-flash', label: 'Flash' }] },
  useTaxonomyStore: (sel: (s: Record<string, unknown>) => unknown) => sel({ getLabelForId: (i: string) => i }),
}));

const debate = {
  id: 'd1', phase: 'clarification', transcript: [], topic: { original: 'T', final: 'T', refined: null, background: '' },
  active_povers: ['safetyist'], user_is_pover: false, source_type: 'topic', source_ref: '', source_content: '', audience: 'policymakers',
  adaptive_staging: {},
};
const mockStore: Record<string, unknown> = {
  activeDebate: debate, debateGenerating: null, debateError: null, topicCritiqueLoading: false,
  runClarification: vi.fn(), beginDebate: h.beginDebate, runOpeningStatements: h.runOpeningStatements,
  initialCrossRespondRounds: 1, setInitialCrossRespondRounds: vi.fn(), openingOrder: [], setOpeningOrder: vi.fn(),
  toggleStepMode: vi.fn(), explorationModel: '', setExplorationModel: vi.fn(), runTopicCritique: vi.fn(),
  reEvaluateSuggestedTopic: vi.fn(), updateTopic: vi.fn(),
  createDebate: h.createDebate, loadDebate: vi.fn(), updatePhase: vi.fn(), saveDebate: vi.fn(),
};
vi.mock('../../hooks/useDebateStore', () => ({
  useDebateStore: Object.assign((sel: (s: unknown) => unknown) => sel(mockStore), { getState: () => mockStore }),
}));

// The setup footer measures its action buttons to decide what collapses into the overflow menu; jsdom has no
// layout, so a no-op observer leaves every button visible.
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });

import { ClarificationActions } from './ClarificationPanel';
import { setDraftConfinement } from '../../bridge/draftConfinement';

const LINE = 'Anonymous debates are off right now. Sign in to run debates.';
const exploreBtn = () => screen.getByRole('button', { name: /Explore First/i });

beforeEach(() => { vi.clearAllMocks(); h.off = false; h.createDebate.mockResolvedValue('d2'); });

describe('Explore first with anonymous debates OFF (t/968)', () => {
  it('pressing it shows the line with the sign-in links and creates no second debate', async () => {
    h.off = true;
    render(<ClarificationActions />);
    expect((exploreBtn() as HTMLButtonElement).disabled).toBe(false); // not disabled: the notice shows on press
    fireEvent.click(exploreBtn());
    expect(await screen.findByText(LINE)).toBeTruthy();
    expect(screen.getAllByRole('link').length).toBeGreaterThanOrEqual(2);
    expect(h.createDebate).not.toHaveBeenCalled();
  });

  it('with the flag ON it creates the exploration debate and shows no line', async () => {
    render(<ClarificationActions />);
    fireEvent.click(exploreBtn());
    await waitFor(() => expect(h.createDebate).toHaveBeenCalled());
    expect(screen.queryByText(LINE)).toBeNull();
  });

  it('a server 403 anon_debates_disabled shows the same line, never the server sentence', async () => {
    h.createDebate.mockRejectedValue(Object.assign(new Error('SERVER SENTENCE'), {
      httpStatus: 403,
      problem: `PUT /api/debates failed with HTTP 403: ${JSON.stringify({ error: 'SERVER SENTENCE', reason: 'anon_debates_disabled', retryable: false })}`,
    }));
    render(<ClarificationActions />);
    fireEvent.click(exploreBtn());
    expect(await screen.findByText(LINE)).toBeTruthy();
    expect(screen.queryByText(/SERVER SENTENCE/)).toBeNull();
  });
});

describe('Explore first failure paths (t/968 survivors)', () => {
  const refusal403 = () => Object.assign(new Error('SERVER SENTENCE'), {
    httpStatus: 403,
    problem: `PUT /api/debates failed with HTTP 403: ${JSON.stringify({ error: 'SERVER SENTENCE', reason: 'anon_debates_disabled', retryable: false })}`,
  });

  it('a non-403 failure is recorded as system.error, shows no refusal line, and is rethrown (not swallowed)', async () => {
    const boom = new Error('network down');
    h.createDebate.mockRejectedValue(boom);
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
    const saved = process.listeners('unhandledRejection');
    process.removeAllListeners('unhandledRejection');
    process.on('unhandledRejection', onUnhandled);
    try {
      render(<ClarificationActions />);
      fireEvent.click(exploreBtn());
      await waitFor(() => expect(unhandled).toContain(boom));
    } finally {
      process.removeListener('unhandledRejection', onUnhandled);
      for (const l of saved) process.on('unhandledRejection', l as (...a: unknown[]) => void);
    }
    expect(screen.queryByText(LINE)).toBeNull();
    expect(h.record).toHaveBeenCalledWith(expect.objectContaining({ type: 'system.error', component: 'clarification-panel', message: 'Explore first failed' }));
  });

  it('a refusal is recorded as system.error too, before it is shown', async () => {
    h.createDebate.mockRejectedValue(refusal403());
    render(<ClarificationActions />);
    fireEvent.click(exploreBtn());
    expect(await screen.findByText(LINE)).toBeTruthy();
    expect(h.record).toHaveBeenCalledWith(expect.objectContaining({ type: 'system.error', component: 'clarification-panel' }));
  });

  it('a new press clears the previous refusal line before trying again', async () => {
    h.createDebate.mockRejectedValueOnce(refusal403());
    let release: (v: string) => void = () => {};
    h.createDebate.mockImplementationOnce(() => new Promise<string>(r => { release = r; }));
    render(<ClarificationActions />);
    fireEvent.click(exploreBtn());
    expect(await screen.findByText(LINE)).toBeTruthy();
    fireEvent.click(exploreBtn());
    await waitFor(() => expect(screen.queryByText(LINE)).toBeNull()); // cleared while the second attempt is still pending
    release('d2');
  });
});

// t/3823: the copy holds the author's draft, so it is a draft debate and stays with the same company.
describe('Explore first on a draft debate', () => {
  it('makes a draft debate with the first debate\'s model, not the exploration pick', async () => {
    Object.assign(debate, { id: 'd1', use: 'test_draft', debate_model: 'claude-picked' });
    setDraftConfinement(() => debate);
    try {
      render(<ClarificationActions />);
      // Design p/25#1931: the screen names the model that will be used, in the options summary and under the picker.
      const options = screen.getByRole('button', { name: /Debate options/ });
      expect(options.textContent).toContain('· claude-picked');
      fireEvent.click(options);
      expect(screen.getByText('Explore First will use claude-picked: a debate on your own draft stays with the company you chose.')).toBeTruthy();
      fireEvent.click(exploreBtn());
      await waitFor(() => expect(h.createDebate).toHaveBeenCalled());
      const args = h.createDebate.mock.calls[0];
      expect(args[6]).toBe('claude-picked');
      expect(args[10]).toMatchObject({ use: 'test_draft' });
    } finally {
      setDraftConfinement(() => null);
      Object.assign(debate, { use: undefined, debate_model: undefined });
    }
  });
});
