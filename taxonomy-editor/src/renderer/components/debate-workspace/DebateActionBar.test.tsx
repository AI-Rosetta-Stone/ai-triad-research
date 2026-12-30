// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { useRef } from 'react';
import { screen, act, fireEvent } from '@testing-library/react';
import { renderWithTopic as render } from '../../topic/testing';
import { ProgressIndicator, PhaseProgressBar, TokenBudgetIndicator, DebateActions, readableDebateError } from './DebateActionBar';
import { useSettingsDialog } from '../../hooks/useSettingsDialog';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ExportMenuButton } from './ExportMenuButton';
import { ANON_SAVE_FAILED_LINE } from '../../bridge/anonLimit';
import { freePoolSpentLine } from '../../utils/freePoolNotice';
import { BUILTIN_AI_CONTEXT, createPageTopicContext, toPublicTopic } from '@lib/topic/browser';

// ── Mocks ────────────────────────────────────────────────────

const mockStore: Record<string, any> = {
  activeDebate: null,
  debateGenerating: null,
  debateActivity: null,
  debateProgress: null,
  debateError: null,
  togglePover: vi.fn(),
  askQuestion: vi.fn(),
  crossRespond: vi.fn(),
  requestSynthesis: vi.fn(),
  requestProbingQuestions: vi.fn(),
  requestReflections: vi.fn(),
  audience: 'policymaker',
  setAudience: vi.fn(),
};

vi.mock('../../hooks/useDebateStore', () => ({
  useDebateStore: Object.assign(
    (selector: any) => selector(mockStore),
    { getState: () => mockStore },
  ),
}));

vi.mock('zustand/react/shallow', () => ({
  useShallow: (fn: any) => fn,
}));

vi.mock('../../types/debate', () => ({
  POVER_INFO: {
    accelerationist: { label: 'Accelerationist', color: 'var(--color-acc)' },
    safetyist: { label: 'Safetyist', color: 'var(--color-saf)' },
    skeptic: { label: 'Skeptic', color: 'var(--color-skp)' },
  },
  DEBATE_AUDIENCES: [
    { id: 'policymaker', label: 'Policymaker' },
    { id: 'technical', label: 'Technical' },
  ],
}));

vi.mock('@lib/debate/types', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lib/debate/types')>();
  return { ...actual };
});

vi.mock('./utils', () => ({
  speakerLabel: (s: string) => s.charAt(0).toUpperCase() + s.slice(1),
  ADAPTIVE_PHASES: ['confrontation', 'argumentation', 'concluding'],
  ADAPTIVE_PHASE_LABELS: {
    confrontation: 'Confrontation',
    argumentation: 'Argumentation',
    concluding: 'Concluding',
  },
  ADAPTIVE_PHASE_COLORS: {
    confrontation: '#ef4444',
    argumentation: '#f59e0b',
    concluding: '#22c55e',
  },
}));

vi.mock('../HarvestDialog', () => ({
  HarvestDialog: () => <div data-testid="harvest-dialog" />,
}));
vi.mock('../ReflectionsPanel', () => ({
  ReflectionsPanel: () => <div data-testid="reflections-panel" />,
}));
vi.mock('../NewsReportModal', () => ({
  NewsReportModal: () => <div data-testid="news-report-modal" />,
}));

const mockTierInfo: { tier: any; usage: any; loading: boolean; refresh: () => void } = {
  tier: null,
  usage: null,
  loading: false,
  refresh: vi.fn(),
};
vi.mock('../../hooks/useTierInfo', () => ({
  useTierInfo: () => mockTierInfo,
}));

// isElectronMode is controllable so the t/2298 regression test can vary it across renders.
const bridgeState = vi.hoisted(() => ({ electron: true }));
vi.mock('@bridge', () => ({
  isElectronMode: () => bridgeState.electron,
}));

// Real useFlag wraps a Zustand selector — i.e. it consumes a React hook.
// The mock must too, otherwise calling it conditionally (the t/2298 bug) is
// invisible to React's hook counter and the regression can't be reproduced.
vi.mock('../../hooks/useFeatureFlags', () => ({
  useFlag: () => {
    useRef(null);
    return false;
  },
}));

// t/725: whether the visitor is anonymous (an anonymous visitor's non-Quick-take debate is read-only).
const authState = vi.hoisted(() => ({ anonymous: false }));
vi.mock('../../hooks/useAuthStatus', () => ({
  useAuthStatus: () => ({ user: 'u', anonymous: authState.anonymous, idp: 'github' }),
}));

afterEach(() => { vi.clearAllMocks(); });

// ── ProgressIndicator ───────────────────────────────────────

describe('ProgressIndicator', () => {
  it('renders nothing when no activity', () => {
    mockStore.debateActivity = null;
    mockStore.debateProgress = null;
    const { container } = render(<ProgressIndicator />);
    expect(container.innerHTML).toBe('');
  });

  it('renders activity text', () => {
    mockStore.debateActivity = 'Generating response...';
    mockStore.debateProgress = null;
    render(<ProgressIndicator />);
    expect(screen.getByText('Generating response...')).toBeInTheDocument();
  });

  it('shows retry info when retrying', () => {
    mockStore.debateActivity = 'Calling AI...';
    mockStore.debateProgress = { attempt: 2, maxRetries: 3, phase: 'retry', backoffSeconds: 5 };
    render(<ProgressIndicator />);
    expect(screen.getByText(/Retry 2\/3/)).toBeInTheDocument();
    expect(screen.getByText(/waiting 5s/)).toBeInTheDocument();
  });

  it('shows limit message when present', () => {
    mockStore.debateActivity = 'Calling AI...';
    mockStore.debateProgress = { attempt: 1, maxRetries: 3, phase: 'active', limitMessage: 'Rate limited' };
    render(<ProgressIndicator />);
    expect(screen.getByText('Rate limited')).toBeInTheDocument();
  });
});

// ── PhaseProgressBar ────────────────────────────────────────

describe('PhaseProgressBar', () => {
  it('renders all three phase segments', () => {
    const { container } = render(
      <PhaseProgressBar
        currentPhase="confrontation"
        phaseProgress={0.5}
        roundsInPhase={3}
        approachingTransition={false}
      />
    );
    expect(container.querySelectorAll('.adaptive-phase-segment').length).toBe(3);
  });

  it('marks current phase as active', () => {
    const { container } = render(
      <PhaseProgressBar
        currentPhase="argumentation"
        phaseProgress={0.3}
        roundsInPhase={2}
        approachingTransition={false}
      />
    );
    const segments = container.querySelectorAll('.adaptive-phase-segment');
    expect(segments[0]?.classList.contains('completed')).toBe(true);
    expect(segments[1]?.classList.contains('active')).toBe(true);
  });

  it('shows transition hint when approaching', () => {
    render(
      <PhaseProgressBar
        currentPhase="confrontation"
        phaseProgress={0.9}
        roundsInPhase={5}
        approachingTransition={true}
      />
    );
    expect(screen.getByText('Approaching transition')).toBeInTheDocument();
  });

  it('shows rationale when provided', () => {
    render(
      <PhaseProgressBar
        currentPhase="concluding"
        phaseProgress={0.6}
        roundsInPhase={4}
        approachingTransition={false}
        rationale="Arguments are converging"
      />
    );
    expect(screen.getByText('Arguments are converging')).toBeInTheDocument();
  });
});

// ── TokenBudgetIndicator (t/964) ───────────────────────────

describe('TokenBudgetIndicator', () => {
  afterEach(() => {
    mockTierInfo.usage = null;
  });

  it('renders nothing when usage is null (Electron)', () => {
    mockTierInfo.usage = null;
    const { container } = render(<TokenBudgetIndicator />);
    expect(container.innerHTML).toBe('');
  });

  it('renders nothing when usage is below 1%', () => {
    mockTierInfo.usage = {
      tier: 'free',
      limits: { requestsPerMinute: 10, tokensPerDay: 500000 },
      usage: { requestsInWindow: 0, tokensToday: 100 },
    };
    const { container } = render(<TokenBudgetIndicator />);
    expect(container.innerHTML).toBe('');
  });

  it('renders bar without warning below 80%', () => {
    mockTierInfo.usage = {
      tier: 'free',
      limits: { requestsPerMinute: 10, tokensPerDay: 500000 },
      usage: { requestsInWindow: 1, tokensToday: 200000 },
    };
    const { container } = render(<TokenBudgetIndicator />);
    expect(container.querySelector('.token-budget-indicator')).toBeTruthy();
    expect(container.querySelector('.token-budget-indicator.warning')).toBeNull();
    expect(container.querySelector('.token-budget-indicator.urgent')).toBeNull();
    expect(screen.getByText('300k left')).toBeInTheDocument();
    expect(container.querySelector('.token-budget-banner')).toBeNull();
  });

  it('shows warning banner at 80% usage', () => {
    mockTierInfo.usage = {
      tier: 'free',
      limits: { requestsPerMinute: 10, tokensPerDay: 500000 },
      usage: { requestsInWindow: 5, tokensToday: 420000 },
    };
    const { container } = render(<TokenBudgetIndicator />);
    expect(container.querySelector('.token-budget-indicator.warning')).toBeTruthy();
    expect(screen.getByText(/84% of today/)).toBeInTheDocument();
    expect(screen.getByText('80k left')).toBeInTheDocument();
  });

  it('shows urgent banner at 95% usage', () => {
    mockTierInfo.usage = {
      tier: 'free',
      limits: { requestsPerMinute: 10, tokensPerDay: 500000 },
      usage: { requestsInWindow: 8, tokensToday: 490000 },
    };
    const { container } = render(<TokenBudgetIndicator />);
    expect(container.querySelector('.token-budget-indicator.urgent')).toBeTruthy();
    expect(screen.getByText(/Almost out of today/)).toBeInTheDocument();
    expect(screen.getByText('10k left')).toBeInTheDocument();
  });

  it('shows reset time when resetsAt is provided', () => {
    const twoHoursFromNow = new Date(Date.now() + 2 * 3600000 + 15 * 60000).toISOString();
    mockTierInfo.usage = {
      tier: 'free',
      limits: { requestsPerMinute: 10, tokensPerDay: 500000 },
      usage: { requestsInWindow: 5, tokensToday: 420000, resetsAt: twoHoursFromNow },
    };
    render(<TokenBudgetIndicator />);
    expect(screen.getByText(/resets in 2h \d+m/)).toBeInTheDocument();
  });
});

// ── DebateActions — hook-count stability (t/2298 regression) ─────────
//
// `useFlag('permission-admin-features')` was called conditionally as the RHS of
// `isElectronMode() || useFlag(...)`. When isElectronMode() flips between renders
// of the same fiber, the hook count changed and React crashed the debate popup
// with "Rendered fewer/more hooks than expected". The test varies isElectronMode()
// across a rerender of the SAME instance — the only way to catch a re-introduction.

describe('DebateActions — hook-count stability (t/2298)', () => {
  const noop = () => {};
  const actionsProps = {
    showParamHistory: false,
    setShowParamHistory: noop,
    showEvaluation: false,
    setShowEvaluation: noop,
  };

  afterEach(() => {
    bridgeState.electron = true;
  });

  const primeStore = () => {
    mockStore.activeDebate = {
      phase: 'active',
      active_povers: ['accelerationist', 'safetyist'],
      transcript: [],
      neutral_evaluations: [],
    };
    mockStore.debateGenerating = null;
    mockStore.debateError = null;
    mockStore.debateRetryAction = null;
    mockStore.dailyLimitPaused = false;
    mockStore.toggleStepMode = vi.fn();
    mockStore.setDebatePhase = vi.fn();
    mockStore.setError = vi.fn();
  };

  it('keeps a stable hook count when isElectronMode() flips across renders', () => {
    primeStore();

    // First render short-circuits the old `||` (Electron true → useFlag skipped).
    bridgeState.electron = true;
    const { rerender } = render(<DebateActions {...actionsProps} />);

    // Flip to web: the old code would now CALL useFlag → hook count changes → crash.
    bridgeState.electron = false;
    expect(() => rerender(<DebateActions {...actionsProps} />)).not.toThrow();

    // Flip back for good measure — count must stay stable in both directions.
    bridgeState.electron = true;
    expect(() => rerender(<DebateActions {...actionsProps} />)).not.toThrow();
  });

  it('mounts without crashing in the web build (isElectronMode() false)', () => {
    primeStore();
    bridgeState.electron = false;
    expect(() => render(<DebateActions {...actionsProps} />)).not.toThrow();
  });
});

// ── ProgressIndicator — live countdown (t/2442) ─────────────

describe('ProgressIndicator — live countdown', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('ticks countdown down from backoffSeconds toward 0', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    mockStore.debateActivity = 'Calling AI...';
    mockStore.debateProgress = { attempt: 2, maxRetries: 3, phase: 'retry', backoffSeconds: 3 };
    render(<ProgressIndicator />);

    expect(screen.getByText(/waiting 3s/)).toBeInTheDocument();

    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(screen.getByText(/waiting 2s/)).toBeInTheDocument();

    await act(async () => { vi.advanceTimersByTime(2000); });
    expect(screen.getByText(/retrying now/)).toBeInTheDocument();
  });

  it('shows attempt N of M alongside the countdown', () => {
    mockStore.debateActivity = 'Calling AI...';
    mockStore.debateProgress = { attempt: 2, maxRetries: 3, phase: 'retry', backoffSeconds: 30 };
    render(<ProgressIndicator />);
    const retryEl = screen.getByText(/Retry 2\/3/);
    expect(retryEl).toBeInTheDocument();
    expect(retryEl.textContent).toMatch(/waiting 30s/);
  });

  it('suppresses retry badge on the first attempt', () => {
    mockStore.debateActivity = 'Calling AI...';
    mockStore.debateProgress = { attempt: 1, maxRetries: 3, phase: 'active', backoffSeconds: undefined };
    render(<ProgressIndicator />);
    expect(screen.queryByText(/Retry/)).toBeNull();
  });
});

// ── DebateActions — exhaustion error banner (t/2442) ─────────

describe('DebateActions — exhaustion error banner', () => {
  const noop = () => {};
  const actionsProps = {
    showParamHistory: false,
    setShowParamHistory: noop,
    showEvaluation: false,
    setShowEvaluation: noop,
  };

  beforeEach(() => {
    mockStore.activeDebate = {
      phase: 'active',
      active_povers: ['accelerationist', 'safetyist'],
      transcript: [],
      neutral_evaluations: [],
    };
    mockStore.debateGenerating = null;
    mockStore.debateRetryAction = null;
    mockStore.dailyLimitPaused = false;
    mockStore.toggleStepMode = vi.fn();
    mockStore.setDebatePhase = vi.fn();
    mockStore.setError = vi.fn();
  });

  it('renders attempt count and elapsed time, no "Click Retry" text in the message', () => {
    mockStore.debateError = 'Opening statements failed for Skeptic after 2 attempts (~45s).';
    render(<DebateActions {...actionsProps} />);
    expect(screen.getByText(/Opening statements failed for Skeptic after 2 attempts/)).toBeInTheDocument();
    expect(screen.queryByText(/Click Retry/i)).toBeNull();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('shows the short reason of an ActionableError dump and keeps the whole text in the tooltip (t/1653)', () => {
    const raw = 'Synthesis failed: ActionableError: Goal: Regenerate the synthesis Error: The provider refused the request. Location: synthesis.generate Resolve: 1. Try again later.';
    mockStore.debateError = raw;
    render(<DebateActions {...actionsProps} />);
    const text = screen.getByText('The provider refused the request');
    expect(text).toHaveAttribute('title', raw);
    expect(screen.queryByText(/Location:/)).toBeNull();
    expect(readableDebateError('Error: boom. Resolve: do x')).toBe('boom');
    expect(readableDebateError('Error: boom. Inner error: Error: deeper')).toBe('boom');
    expect(readableDebateError('Error: boom. Location: a.b')).toBe('boom');
    expect(readableDebateError('Location: label only.')).toBe('Location: label only.');
    // nothing readable left after the cut: the text itself, not the synthesis wording
    expect(readableDebateError(' Resolve: do x')).toBe(' Resolve: do x');
    expect(readableDebateError('plain message')).toBe('plain message');
    expect(readableDebateError(ANON_SAVE_FAILED_LINE)).toBe(ANON_SAVE_FAILED_LINE);
  });

  it('shows no error banner when debateError is null', () => {
    mockStore.debateError = null;
    render(<DebateActions {...actionsProps} />);
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  // t/3190: daily-cap banner offers an "Add API key" deep-link to Settings (the
  // "continue now" path), and no Retry (the cap is not retryable).
  it('daily-limit banner shows "Add API key" (not Retry) and opens Settings on click', () => {
    useSettingsDialog.setState({ isOpen: false });
    mockStore.debateError = 'Daily AI usage limit reached (resets at midnight UTC).';
    mockStore.dailyLimitPaused = true;
    render(<DebateActions {...actionsProps} />);
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    const addKey = screen.getByRole('button', { name: 'Add API key' });
    fireEvent.click(addKey);
    expect(useSettingsDialog.getState().isOpen).toBe(true);
    useSettingsDialog.setState({ isOpen: false });
  });
  // t/3730: a guest has no key to add when the free pool is spent, so the banner offers sign-in; Retry waits for the reset.
  it('a guest\'s spent free pool offers sign-in, and Retry only once the reset time passes', () => {
    vi.useFakeTimers();
    try {
      mockStore.debateError = freePoolSpentLine({ kind: 'free_pool', code: 'free_pool_exhausted' }, new Date(Date.now() + 60_000).toISOString());
      mockStore.dailyLimitPaused = true;
      render(<DebateActions {...actionsProps} />);
      expect(screen.queryByRole('button', { name: /Retry|Add API key/ })).toBeNull();
      expect(screen.getByRole('link', { name: 'Sign in with GitHub' })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Sign in with Google' })).toBeInTheDocument();
      act(() => { vi.advanceTimersByTime(61_000); });
      expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  // t/1013: an anonymous visitor's refused save gets Design's line, then Retry, Export and the two sign-in links.
  it('the anonymous save-failed line shows Retry, an Export menu and both sign-in links, as an alert', () => {
    mockStore.debateError = ANON_SAVE_FAILED_LINE;
    const onExport = vi.fn();
    render(<DebateActions {...actionsProps} onExport={onExport} />);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain(ANON_SAVE_FAILED_LINE);
    expect(alert.textContent).not.toMatch(/API key|HTTP|Settings/);
    const labels = [...alert.querySelectorAll('button, a')].map(e => e.textContent?.replace(/\s+/g, ' ').trim());
    expect(labels).toEqual(['Retry', 'Export ▾', 'Sign in with GitHub', 'Sign in with Google', '×']);
    expect(screen.getByRole('link', { name: 'Sign in with GitHub' })).toHaveAttribute('href', '/api/auth/fresh-login/github');
    expect(screen.getByRole('link', { name: 'Sign in with Google' })).toHaveAttribute('href', '/api/auth/fresh-login/google');
    fireEvent.click(screen.getByRole('button', { name: /^Export/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Markdown' }));
    expect(onExport).toHaveBeenCalledWith('markdown');
  });

  // t/1013 (Design p/25#406): the banner's actions share the line's own colour token; --danger was 4.11:1 in harvard.
  it('Retry (and the Export button that shares its class) take the banner text colour, not --danger; coarse pointers get 44px targets', () => {
    const css = readFileSync(join(__dirname, 'DebateActionBar.css'), 'utf8');
    const retry = css.match(/\.debate-error-retry \{[^}]*\}/)![0];
    expect(retry).toMatch(/border: 1px solid var\(--error-text\)/);
    expect(retry).toMatch(/color: var\(--error-text\)/);
    expect(retry).not.toMatch(/--danger/);
    const coarse = css.slice(css.indexOf('@media (pointer: coarse)'));
    expect(coarse.match(/min-height: 44px/g)!.length).toBeGreaterThanOrEqual(3);
  });

  // t/1030 (Quality's #5813 survivors).
  it('the anonymous line during the daily-limit pause shows the daily-limit banner, not the anonymous actions', () => {
    mockStore.debateError = ANON_SAVE_FAILED_LINE;
    mockStore.dailyLimitPaused = true;
    render(<DebateActions {...actionsProps} onExport={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Add API key' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Export/ })).toBeNull();
    expect(screen.queryByRole('link', { name: /Sign in/ })).toBeNull();
  });

  it('the banner Export menu opens upward and the default (toolbar) one does not', () => {
    mockStore.debateError = ANON_SAVE_FAILED_LINE;
    const { unmount } = render(<DebateActions {...actionsProps} onExport={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /^Export/ }));
    expect(document.querySelector('.export-format-menu')?.classList.contains('export-format-menu-up')).toBe(true);
    unmount();
    render(<ExportMenuButton onExport={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /^Export/ }));
    expect(document.querySelector('.export-format-menu')?.classList.contains('export-format-menu-up')).toBe(false);
  });

  it('any other error keeps the existing banner: no Export, no sign-in links', () => {
    mockStore.debateError = 'Save failed: the server rejected this save (HTTP 403). Check your API key and account status in Settings.';
    render(<DebateActions {...actionsProps} onExport={vi.fn()} />);
    expect(screen.getByText(/Check your API key/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Export/ })).toBeNull();
    expect(screen.queryByRole('link', { name: /Sign in/ })).toBeNull();
  });
});


// ── t/725 step 4: an anonymous visitor's non-Quick-take debate is read-only ─────────

describe('DebateActions — read-only for an anonymous visitor (t/725)', () => {
  const noop = () => {};
  const actionsProps = { showParamHistory: false, setShowParamHistory: noop, showEvaluation: false, setShowEvaluation: noop };
  const NOTICE = "This debate can't be continued without signing in. You can still read it and rename it.";
  const quick = { protocol_id: 'structured', adaptive_staging: { enabled: true, pacing: 'moderate', phase_bounds_override: { maxConfrontationRounds: 1, maxArgumentationRounds: 1, maxConcludingRounds: 1 } } };
  const deep = { protocol_id: 'deliberation', adaptive_staging: { enabled: true, pacing: 'moderate', phase_bounds_override: { maxConfrontationRounds: 1, maxArgumentationRounds: 3, maxConcludingRounds: 1 } } };

  afterEach(() => { authState.anonymous = false; });

  const prime = (shape: Record<string, unknown>) => {
    mockStore.activeDebate = { phase: 'active', active_povers: ['accelerationist', 'safetyist'], transcript: [], neutral_evaluations: [], ...shape };
    mockStore.debateGenerating = null;
    mockStore.debateError = null;
    mockStore.debateRetryAction = null;
    mockStore.dailyLimitPaused = false;
    mockStore.toggleStepMode = vi.fn();
    mockStore.setDebatePhase = vi.fn();
    mockStore.setError = vi.fn();
  };

  it('anonymous + Deep dive: a static notice above the bar, and the composer controls are disabled and point at it', () => {
    authState.anonymous = true;
    prime(deep);
    const { container } = render(<DebateActions {...actionsProps} />);
    const notice = screen.getByText(NOTICE);
    expect(notice.closest('[role="alert"]')).toBeNull(); // static, not an alert
    expect(screen.getByRole('link', { name: 'Sign in with GitHub' })).toBeTruthy();
    const composer = container.querySelector('.debate-composer')!;
    expect(composer.getAttribute('aria-describedby')).toBe(notice.closest('#debate-anon-readonly-note')!.id);
    expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(true);
    // the notice comes before the composer in the document
    expect(notice.compareDocumentPosition(composer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('anonymous + Socratic or step mode: also read-only', () => {
    authState.anonymous = true;
    prime({ protocol_id: 'socratic', adaptive_staging: { enabled: true, pacing: 'moderate', step_mode: true, phase_bounds_override: { maxConfrontationRounds: 2, maxArgumentationRounds: 4, maxConcludingRounds: 2 } } });
    render(<DebateActions {...actionsProps} />);
    expect(screen.getByText(NOTICE)).toBeTruthy();
  });

  it('anonymous + Quick take: no notice', () => {
    authState.anonymous = true;
    prime(quick);
    render(<DebateActions {...actionsProps} />);
    expect(screen.queryByText(NOTICE)).toBeNull();
  });

  it('signed in + Deep dive: no notice', () => {
    prime(deep);
    render(<DebateActions {...actionsProps} />);
    expect(screen.queryByText(NOTICE)).toBeNull();
  });

  it('anonymous + a debate with no protocol or rounds recorded is read-only (the server refuses a missing shape)', () => {
    authState.anonymous = true;
    prime({});
    render(<DebateActions {...actionsProps} />);
    expect(screen.getByText(NOTICE)).toBeTruthy();
  });
});

// ── t/3298: the composer's placeholder names the open topic's first active seat ─────────

describe('DebateActions — composer placeholder (t/3298)', () => {
  const noop = () => {};
  const actionsProps = { showParamHistory: false, setShowParamHistory: noop, showEvaluation: false, setShowEvaluation: noop };
  const prime = (povers: string[]) => {
    mockStore.activeDebate = { phase: 'active', active_povers: povers, transcript: [], neutral_evaluations: [], protocol_id: 'structured' };
    mockStore.debateGenerating = null;
    mockStore.debateError = null;
    mockStore.debateRetryAction = null;
    mockStore.dailyLimitPaused = false;
    mockStore.toggleStepMode = vi.fn();
    mockStore.setDebatePhase = vi.fn();
    mockStore.setError = vi.fn();
  };
  const otherTopic = () => {
    const manifest = structuredClone(toPublicTopic(BUILTIN_AI_CONTEXT)) as unknown as { id: string; camps: Array<{ key: string; label: string; prefix: string; taxonomyFile: string }> };
    manifest.id = 'tidal-power';
    manifest.camps = manifest.camps.map((c, i) => {
      const key = ['builder', 'steward', 'witness'][i];
      return { ...c, key, label: key[0].toUpperCase() + key.slice(1), prefix: ['bld', 'stw', 'wit'][i], taxonomyFile: `${key}.json` };
    });
    return createPageTopicContext('tidal-power', manifest, { warn: () => {} });
  };

  it('another topic: names its own seat, never an AI camp', () => {
    prime(['builder', 'steward']);
    render(<DebateActions {...actionsProps} />, otherTopic());
    const placeholder = screen.getByPlaceholderText(/Ask the debater/).getAttribute('placeholder')!;
    expect(placeholder).toBe('Ask the debater… (@Builder to target)');
    expect(placeholder).not.toMatch(/safetyist|accelerationist|skeptic/i);
  });

  it('skips a seat that is not active in this debate', () => {
    prime(['witness']);
    render(<DebateActions {...actionsProps} />, otherTopic());
    expect(screen.getByPlaceholderText(/Ask the debater/).getAttribute('placeholder')).toBe('Ask the debater… (@Witness to target)');
  });

  it('the AI topic names its first active seat', () => {
    prime(['safetyist', 'skeptic']);
    render(<DebateActions {...actionsProps} />);
    expect(screen.getByPlaceholderText(/Ask the debater/).getAttribute('placeholder')).toBe('Ask the debater… (@Safetyist to target)');
  });
});

describe('Tools menu for a Test my draft debate (t/3818)', () => {
  const open = (draft: boolean) => {
    mockStore.activeDebate = { phase: 'active', active_povers: ['accelerationist', 'safetyist'], transcript: [], neutral_evaluations: [], ...(draft ? { draft_test: { parts: [], agenda: [] } } : {}) };
    mockStore.debateGenerating = null;
    mockStore.debateError = null;
    render(<DebateActions showParamHistory={false} setShowParamHistory={() => {}} showEvaluation={false} setShowEvaluation={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: /^Tools/ }));
  };

  it('offers a news report on another debate', () => {
    open(false);
    expect(screen.getByRole('menuitem', { name: 'News report' })).toBeTruthy();
  });

  it('offers none on a draft debate: it would send the text past the chosen company', () => {
    open(true);
    expect(screen.getByRole('menuitem', { name: /^Reflections/ })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: 'News report' })).toBeNull();
  });
});
