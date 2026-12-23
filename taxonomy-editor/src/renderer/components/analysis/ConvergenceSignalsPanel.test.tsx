// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { renderWithTopic } from '../../topic/testing';
import { describe, it, expect } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import type { DebateSession } from '../../types/debate';
import { ConvergenceSignalsPanel } from './ConvergenceSignalsPanel';

function debateWith(signals: unknown[]): DebateSession {
  return { id: 'd1', convergence_signals: signals } as unknown as DebateSession;
}

const SIGNAL = {
  round: 1, speaker: 'accelerationist', entry_id: 'e1',
  move_polarity: { ratio: 0.5, confrontational: 1, collaborative: 1 },
  dialectical_engagement: { ratio: 0.5, targeted: 1, standalone: 1 },
  argument_redundancy: { max_self_overlap: 0.2, avg_self_overlap: 0.1 },
  concession_opportunity: { outcome: 'taken', strong_attacks_faced: 1, concession_used: true },
  position_drift: { drift: 0.1, overlap_with_opening: 0.5 },
  crux_engagement_rate: { used_this_turn: false, cumulative_count: 0, cumulative_follow_through: 0 },
};

describe('ConvergenceSignalsPanel (t/1025)', () => {
  it('shows an empty state when no signals are recorded', () => {
    renderWithTopic(<ConvergenceSignalsPanel debate={debateWith([])} />);
    expect(screen.getByText(/No convergence signals recorded yet/)).toBeInTheDocument();
  });

  it('renders per-speaker summary stats and a signal row', () => {
    renderWithTopic(<ConvergenceSignalsPanel debate={debateWith([SIGNAL])} />);
    expect(screen.getByText(/Collab ratio:/)).toBeInTheDocument();
    // Round cell is present in the table.
    expect(screen.getAllByText('1').length).toBeGreaterThan(0);
  });

  it('opens the per-turn detail when a row is clicked', () => {
    renderWithTopic(<ConvergenceSignalsPanel debate={debateWith([SIGNAL])} />);
    // Click the round cell of the only row.
    const rows = document.querySelectorAll('tbody tr');
    expect(rows.length).toBe(1);
    fireEvent.click(rows[0]);
    expect(screen.getByText(/← → to navigate, Esc to close/)).toBeInTheDocument();
  });

  describe('concession outcome badge (t/1843)', () => {
    const withOutcome = (outcome: unknown) => ({ ...SIGNAL, concession_opportunity: { ...SIGNAL.concession_opportunity, outcome } });
    const rowBadge = () => document.querySelector('tbody .conv-outcome-badge')?.textContent;

    it.each([['taken', 'Taken'], ['missed', 'Missed'], ['none', 'N/A']])('keeps the %s look: %s', (outcome, label) => {
      renderWithTopic(<ConvergenceSignalsPanel debate={debateWith([withOutcome(outcome)])} />);
      expect(rowBadge()).toBe(label);
    });

    it.each([['an unexpected string', 'partial'], ['a prototype key', 'constructor'], ['an empty string', ''], ['a number', 7], ['null', null]])(
      'renders N/A without throwing for %s',
      (_name, outcome) => {
        expect(() => renderWithTopic(<ConvergenceSignalsPanel debate={debateWith([withOutcome(outcome)])} />)).not.toThrow();
        expect(rowBadge()).toBe('N/A');
      },
    );

    it('also falls back in the per-turn detail', () => {
      renderWithTopic(<ConvergenceSignalsPanel debate={debateWith([withOutcome('partial')])} />);
      fireEvent.click(document.querySelectorAll('tbody tr')[0]);
      expect(screen.getByText(/← → to navigate, Esc to close/)).toBeInTheDocument();
      expect(document.querySelectorAll('.conv-outcome-badge').length).toBeGreaterThanOrEqual(2);
      document.querySelectorAll('.conv-outcome-badge').forEach((b) => expect(b.textContent).toBe('N/A'));
    });
  });
});
