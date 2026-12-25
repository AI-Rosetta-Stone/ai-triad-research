// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3082: a community copy has no plan metadata; the Plan tab reads the published plan stage, and says loading while it is fetched.

import { renderWithTopic as render } from '../../topic/testing';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import type { TranscriptEntry } from '../../types/debate';
import { buildStatementHow, withPlanStage } from './statementHow';
import { StatementHowLayout } from './StatementHowLayout';
import { resetCommunityDiagnosticsCache } from '../debate-diagnostics/community/useCommunityDiagnostics';

const loadCommunityDebateDiagnostics = vi.fn();
vi.mock('@bridge', () => ({ api: { loadCommunityDebateDiagnostics: (id: string) => loadCommunityDebateDiagnostics(id) } }));

const ENTRY = { id: 'e1', speaker: 'safetyist', content: 'x', metadata: {} } as unknown as TranscriptEntry;
const STAGES = [{ stage: 'plan', work_product: {
  strategic_goal: 'Press on liability',
  planned_moves: [{ move: 'ATTACK', target: 'AN-1', detail: 'Undercut the premise' }],
  anticipated_responses: ['They will cite the cost'],
} }];

describe('withPlanStage', () => {
  it('fills focus, moves and anticipated responses from the plan stage', () => {
    const m = withPlanStage(buildStatementHow(ENTRY, [], []), STAGES);
    expect(m.focus).toBe('Press on liability');
    expect(m.moves).toEqual([{ move: 'ATTACK', target: 'AN-1', detail: 'Undercut the premise' }]);
    expect(m.anticipated).toEqual(['They will cite the cost']);
  });
  it('keeps the statement own metadata when it has a plan', () => {
    const e = { ...ENTRY, metadata: { focus_point: 'Own focus' } } as unknown as TranscriptEntry;
    expect(withPlanStage(buildStatementHow(e, [], []), STAGES).focus).toBe('Own focus');
  });
});

describe('StatementHowLayout Plan tab on a published community copy', () => {
  beforeEach(() => { resetCommunityDiagnosticsCache(); loadCommunityDebateDiagnostics.mockReset(); });
  it('shows the fetched plan instead of "No plan was recorded"', async () => {
    loadCommunityDebateDiagnostics.mockResolvedValue({ published: true, file: { diagnostics: { entries: { e1: { stage_diagnostics: STAGES } } } } });
    const debate = { id: 'd1', transcript: [ENTRY], community_metadata: {}, diagnostics_status: 'published', diagnostics: { entries: {} } };
    render(<StatementHowLayout entry={ENTRY} debate={debate as never} part="plan" />);
    expect(screen.getByRole('status').textContent).toMatch(/Loading diagnostics/);
    await waitFor(() => expect(screen.getByText(/Press on liability/)).toBeTruthy());
    expect(screen.queryByText(/No plan was recorded/)).toBeNull();
  });
});
