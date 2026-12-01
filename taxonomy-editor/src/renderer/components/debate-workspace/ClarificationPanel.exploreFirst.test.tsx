// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/968 (Design p/25#383): Explore first with anonymous debates OFF says so (the t/961 line with the sign-in links)
// and makes no second debate; a server 403 anon_debates_disabled shows the same line, never its sentence.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({ off: false, createDebate: vi.fn(), beginDebate: vi.fn(), runOpeningStatements: vi.fn() }));

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../../hooks/useAnonDebatesOff', () => ({ useAnonDebatesOff: () => h.off }));
vi.mock('react-markdown', () => ({ default: ({ children }: { children: string }) => <div>{children}</div> }));
vi.mock('remark-gfm', () => ({ default: {} }));
vi.mock('./utils', () => ({ speakerLabel: (s: string) => s, fixMarkdownLinks: (s: string) => s }));
vi.mock('./TopicCritique', () => ({ TopicCritiqueCard: () => null, DIMENSION_LABELS: {}, RATING_COLORS: {} }));
vi.mock('../../utils/lineageMatcher', () => ({ lineageMarkdownComponents: {} }));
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
