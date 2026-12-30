// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { renderWithTopic as render } from '../../topic/testing';
import { OpeningActions } from './OpeningPanel';
import { freePoolSpentLine } from '../../utils/freePoolNotice';

// ── Mocks ────────────────────────────────────────────────────

const mockStore: Record<string, any> = {
  activeDebate: null,
  debateGenerating: null,
  debateError: null,
  submitUserOpening: vi.fn(),
  runOpeningStatements: vi.fn(),
  setError: vi.fn(),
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
}));

afterEach(() => { vi.clearAllMocks(); });

// ── OpeningActions ──────────────────────────────────────────

describe('OpeningActions', () => {
  it('renders nothing when no active debate', () => {
    mockStore.activeDebate = null;
    const { container } = render(<OpeningActions />);
    expect(container.innerHTML).toBe('');
  });

  it('shows generating hint when debate is generating', () => {
    mockStore.activeDebate = {
      active_povers: ['accelerationist', 'safetyist'],
      user_is_pover: false,
      transcript: [],
    };
    mockStore.debateGenerating = 'accelerationist';
    render(<OpeningActions />);
    expect(screen.getByText('Delivering opening statements...')).toBeInTheDocument();
  });

  it('shows user opening form when user is a pover and has not submitted', () => {
    mockStore.activeDebate = {
      active_povers: ['accelerationist', 'safetyist', 'user'],
      user_is_pover: true,
      transcript: [],
    };
    mockStore.debateGenerating = null;
    render(<OpeningActions />);
    expect(screen.getByPlaceholderText('Your opening statement...')).toBeInTheDocument();
  });

  it('shows resume button when AI povers are missing openings', () => {
    mockStore.activeDebate = {
      active_povers: ['accelerationist', 'safetyist'],
      user_is_pover: false,
      transcript: [
        { type: 'opening', speaker: 'accelerationist', id: 'o1', content: 'Opening 1', timestamp: '' },
      ],
    };
    mockStore.debateGenerating = null;
    render(<OpeningActions />);
    expect(screen.getByText('Resume Opening Statements')).toBeInTheDocument();
  });

  it('offers Resume when a saved opening is empty (t/3488)', () => {
    mockStore.activeDebate = {
      active_povers: ['accelerationist'],
      user_is_pover: false,
      transcript: [{ type: 'opening', speaker: 'accelerationist', id: 'o1', status: 'error', content: '', timestamp: '' }],
    };
    mockStore.debateGenerating = null;
    render(<OpeningActions />);
    expect(screen.getByText('Resume Opening Statements')).toBeInTheDocument();
  });

  it('shows completion message when all openings are delivered', () => {
    mockStore.activeDebate = {
      active_povers: ['accelerationist', 'safetyist'],
      user_is_pover: false,
      transcript: [
        { type: 'opening', speaker: 'accelerationist', id: 'o1', content: 'Opening 1', timestamp: '' },
        { type: 'opening', speaker: 'safetyist', id: 'o2', content: 'Opening 2', timestamp: '' },
      ],
    };
    mockStore.debateGenerating = null;
    render(<OpeningActions />);
    expect(screen.getByText('Opening statements complete.')).toBeInTheDocument();
  });

  it('shows error bar with Retry and Dismiss when debateError is set and povers are missing', () => {
    mockStore.activeDebate = {
      active_povers: ['accelerationist', 'safetyist'],
      user_is_pover: false,
      transcript: [
        { type: 'opening', speaker: 'accelerationist', id: 'o1', content: 'Opening 1', timestamp: '' },
      ],
    };
    mockStore.debateGenerating = null;
    mockStore.debateError = 'Opening statements failed for Safetyist. Click Retry to try again.';
    render(<OpeningActions />);
    expect(screen.getByText(/Opening statements failed for Safetyist/)).toBeInTheDocument();
    expect(screen.getByText('Retry')).toBeInTheDocument();
    expect(screen.getByTitle('Dismiss')).toBeInTheDocument();
  });

  it('Retry clears error and calls runOpeningStatements', () => {
    mockStore.activeDebate = {
      active_povers: ['accelerationist', 'safetyist'],
      user_is_pover: false,
      transcript: [
        { type: 'opening', speaker: 'accelerationist', id: 'o1', content: 'Opening 1', timestamp: '' },
      ],
    };
    mockStore.debateGenerating = null;
    mockStore.debateError = 'Opening statements failed for Safetyist.';
    render(<OpeningActions />);
    fireEvent.click(screen.getByText('Retry'));
    expect(mockStore.setError).toHaveBeenCalledWith(null);
    expect(mockStore.runOpeningStatements).toHaveBeenCalled();
  });

  it('Dismiss clears error without retrying', () => {
    mockStore.activeDebate = {
      active_povers: ['accelerationist', 'safetyist'],
      user_is_pover: false,
      transcript: [
        { type: 'opening', speaker: 'accelerationist', id: 'o1', content: 'Opening 1', timestamp: '' },
      ],
    };
    mockStore.debateGenerating = null;
    mockStore.debateError = 'Opening statements failed for Safetyist.';
    render(<OpeningActions />);
    fireEvent.click(screen.getByTitle('Dismiss'));
    expect(mockStore.setError).toHaveBeenCalledWith(null);
    expect(mockStore.runOpeningStatements).not.toHaveBeenCalled();
  });
});

// t/3730: a free debate spends its first calls here, so the spent-pool banner has to work in this phase too.
describe('OpeningActions with a spent free pool (t/3730)', () => {
  const debate = { active_povers: ['accelerationist', 'safetyist'], user_is_pover: false, transcript: [] };

  it('offers a guest sign-in, and no Retry or Resume before the reset time', () => {
    mockStore.activeDebate = debate;
    mockStore.debateGenerating = null;
    mockStore.debateError = freePoolSpentLine({ kind: 'free_pool', code: 'free_pool_exhausted' }, new Date(Date.now() + 3_600_000).toISOString());
    render(<OpeningActions />);
    expect(screen.getByRole('link', { name: 'Sign in with GitHub' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Sign in with Google' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Retry|Resume/ })).toBeNull();
    mockStore.debateError = null;
  });

  it('Retry resumes the openings once the reset time has passed', () => {
    mockStore.activeDebate = debate;
    mockStore.debateGenerating = null;
    mockStore.debateError = freePoolSpentLine({ kind: 'free_pool', code: 'free_pool_exhausted' }, new Date(Date.now() - 1000).toISOString());
    render(<OpeningActions />);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(mockStore.runOpeningStatements).toHaveBeenCalledWith('OpeningPanel.retry');
    mockStore.debateError = null;
  });
});
