// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3194 step 4: each starting point is decided by the person, the choices go to Approve-TaxonomyProposal, and the seed file is never written here.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { renderWithTopic as render } from '../../topic/testing';

const h = vi.hoisted(() => ({ seeds: vi.fn(), run: vi.fn(), plan: vi.fn() }));
vi.mock('@bridge', () => ({
  api: {
    readTopicSetupSeeds: h.seeds,
    readTopicSetupCamps: () => Promise.resolve({ state: 'ok', camps: [{ key: 'builders', label: 'Builders' }], policyActions: true, empiricalFactCheck: true }),
    planTopicCommand: h.plan,
    runTopicCommand: h.run,
    cancelTopicCommand: vi.fn(),
    onTopicCommandProgress: () => () => {},
  },
}));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));

import { StartingStep } from './StartingStep';
import { __resetTopicRunsForTests } from './useTopicStep';
import { decisionsByFile, errorLine, pointsFrom } from './startingPoints';

const FILE = 'seed-20260101-000000000.json';
const idea = (index: number, label: string, extra: Record<string, unknown> = {}) => ({ index, pov: 'builders', category: 'Beliefs', suggested_id: `bld-beliefs-00${index}`, label, description: `${label}.`, status: 'pending', ...extra });
const flow = { schemaVersion: 1 as const, revision: 1, budgetUsd: 5, stages: { '4': { state: 'in_progress' as const } }, flagged: [] };
const done = (result: unknown) => ({ command: 'x', status: 'Completed', calls: 0, costUsd: 0, done: [], remaining: [], result });
const show = () => render(<StartingStep flow={flow as never} onOpenStep={vi.fn()} onLeave={vi.fn()} onSaved={vi.fn()} onOpenSettings={vi.fn()} />);

describe('StartingStep (t/3194)', () => {
  beforeEach(() => {
    __resetTopicRunsForTests();
    h.seeds.mockReset().mockResolvedValue({ state: 'ok', files: [{ file: FILE, proposals: [idea(0, 'Demand is rising'), idea(1, 'Permits are slow'), idea(2, 'Old news', { status: 'approved' })] }] });
    h.run.mockReset().mockResolvedValue(done({ applied: 1, rejected: 1, failed: 0, skipped: 0, pending: 0, failures: [] }));
    h.plan.mockReset().mockResolvedValue({ ok: false, failure: done(null) });
  });
  afterEach(cleanup);

  it('decides by button and by key, and applies only those choices', async () => {
    show();
    const first = (await screen.findByText('Demand is rising')).closest('li')!;
    expect(screen.getByText('1 of 3 decided', { selector: 'p' })).toBeTruthy();
    expect(screen.queryByText('Old news')).toBeNull(); // the view starts on what is not decided
    fireEvent.keyDown(first, { key: 'a' });
    await screen.findByText('2 of 3 decided', { selector: 'p' });
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    fireEvent.click(screen.getByRole('button', { name: 'Apply 2 decided' }));
    await waitFor(() => expect(h.run).toHaveBeenCalledTimes(1));
    expect(h.run.mock.calls[0][0]).toMatchObject({ command: 'Approve-TaxonomyProposal', params: { File: FILE, Decision: [{ index: 0, approve: true }, { index: 1, approve: false }] } });
  });

  it('keeps an edited title as an accept with that label, and shows only the error line of a refusal', async () => {
    h.run.mockResolvedValue(done({ applied: 0, rejected: 0, failed: 1, skipped: 0, pending: 2, failures: [{ index: 0, reason: 'Goal: apply\nError: The title is taken.\nLocation: x' }] }));
    show();
    await screen.findByText('Demand is rising');
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[0]);
    fireEvent.change(screen.getByLabelText('Title of Demand is rising'), { target: { value: 'Demand will double' } });
    fireEvent.click(screen.getByRole('button', { name: 'Keep the edit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Apply 1 decided' }));
    expect(await screen.findByText('Demand will double: The title is taken.')).toBeTruthy();
    expect(h.run.mock.calls[0][0].params.Decision).toEqual([{ index: 0, approve: true, label: 'Demand will double' }]);
  });

  it('asks before rejecting the rest of a group, and offers no bulk accept', async () => {
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Reject the rest of this group' }));
    expect(screen.getByRole('alert').textContent).toContain('Reject 2 undecided');
    fireEvent.click(screen.getByRole('button', { name: 'Reject 2' }));
    await screen.findByText('3 of 3 decided', { selector: 'p' });
    expect(screen.queryByRole('button', { name: /accept all|accept the rest/i })).toBeNull();
  });

  it('shows the decided ones when nothing is left to decide', async () => {
    h.seeds.mockResolvedValue({ state: 'ok', files: [{ file: FILE, proposals: [idea(2, 'Old news', { status: 'approved' })] }] });
    show();
    expect(await screen.findByText('Old news')).toBeTruthy();
  });

  it('offers to draft when there is nothing yet', async () => {
    h.seeds.mockResolvedValue({ state: 'absent' });
    h.plan.mockResolvedValue({ ok: true, plan: { calls: 4, costUsdLow: 0.02, costUsdHigh: 0.08 } });
    show();
    expect(await screen.findByText('4 calls, about $0.02 to $0.08.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Draft starting points' }));
    await waitFor(() => expect(h.run.mock.calls[0][0]).toMatchObject({ command: 'New-TopicSeed' }));
  });

  it('leaves a choice the command already carried out alone', () => {
    const points = pointsFrom([{ file: FILE, proposals: [idea(2, 'Old news', { status: 'approved' })] }], { [`${FILE}#2`]: { approve: false } });
    expect(points[0]).toMatchObject({ state: 'accepted', applied: true });
    expect(decisionsByFile(points, { [`${FILE}#2`]: { approve: false } })).toEqual([]);
    expect(errorLine('Just one line')).toBe('Just one line');
  });
});
