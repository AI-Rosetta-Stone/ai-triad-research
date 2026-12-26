// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3194 step 4: each starting point is decided by the person, the choices go to Approve-TaxonomyProposal, and the seed file is never written here.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { renderWithTopic as render } from '../../topic/testing';

const h = vi.hoisted(() => ({ seeds: vi.fn(), run: vi.fn(), plan: vi.fn() }));
vi.mock('@bridge', () => ({
  api: {
    setTopicDraftWaiting: () => {},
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
import { useSavedRead } from './useSavedRead';
import { __resetTopicRunsForTests } from './useTopicStep';
import { decisionsByFile, errorLine, pointsFrom } from './startingPoints';

const FILE = 'seed-20260101-000000000.json';
const idea = (index: number, label: string, extra: Record<string, unknown> = {}) => ({ index, pov: 'builders', category: 'Beliefs', suggested_id: `bld-beliefs-00${index}`, label, description: `${label}.`, status: 'pending', ...extra });
const flow = { schemaVersion: 1 as const, revision: 1, budgetUsd: 5, stages: { '4': { state: 'in_progress' as const } }, flagged: [] };
const done = (result: unknown) => ({ command: 'x', status: 'Completed', calls: 0, costUsd: 0, done: [], remaining: [], result });
/** The calls of one command: the choices are also saved on their own, between the others. */
const calls = (command: string) => h.run.mock.calls.map(c => c[0]).filter(c => c.command === command);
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
    await waitFor(() => expect(calls('Approve-TaxonomyProposal')).toHaveLength(1));
    expect(calls('Approve-TaxonomyProposal')[0]).toMatchObject({ command: 'Approve-TaxonomyProposal', params: { File: FILE, Decision: [{ index: 0, approve: true }, { index: 1, approve: false }] } });
  });

  it('keeps an edited title as an accept with that label, and shows only the error line of a refusal', async () => {
    h.run.mockResolvedValue(done({ applied: 0, rejected: 0, failed: 1, skipped: 0, pending: 2, failures: [{ index: 0, reason: 'Goal: apply\nError: The title is taken.\nLocation: x' }] }));
    show();
    await screen.findByText('Demand is rising');
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit title' })[0]);
    fireEvent.change(screen.getByLabelText('Title of Demand is rising'), { target: { value: 'Demand will double' } });
    fireEvent.click(screen.getByRole('button', { name: 'Keep the edit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Apply 1 decided' }));
    expect(await screen.findByText('Demand will double: The title is taken.')).toBeTruthy();
    expect(calls('Approve-TaxonomyProposal')[0].params.Decision).toEqual([{ index: 0, approve: true, label: 'Demand will double' }]);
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

  it('moves the focus on when a decided row leaves the view, so the keys keep working', async () => {
    show();
    const row = async (label: string) => (await screen.findByText(label)).closest('li')!;
    const first = await row('Demand is rising');
    const second = await row('Permits are slow');
    first.focus();
    fireEvent.keyDown(document.activeElement!, { key: 'a' });
    await waitFor(() => expect(document.activeElement).toBe(second));
    fireEvent.keyDown(document.activeElement!, { key: 'r' });
    await screen.findByText('3 of 3 decided', { selector: 'p' });
    expect(screen.getByRole('button', { name: 'Apply 2 decided' })).toBeTruthy();
  });

  it('goes back to the row before when the last one is decided', async () => {
    show();
    const first = (await screen.findByText('Demand is rising')).closest('li')!;
    const last = screen.getByText('Permits are slow').closest('li')!;
    last.focus();
    fireEvent.keyDown(document.activeElement!, { key: 'r' });
    await waitFor(() => expect(document.activeElement).toBe(first));
  });

  it('saves a decision shortly after it is made, and at once when the screen goes away', async () => {
    h.run.mockResolvedValue(done({ DraftUpdatedAt: '2026-01-01T00:00:00.000Z' }));
    const { unmount } = show();
    const first = (await screen.findByText('Demand is rising')).closest('li')!;
    fireEvent.keyDown(first, { key: 'a' });
    await waitFor(() => expect(h.run.mock.calls[0]?.[0]).toMatchObject({ command: 'Save-TopicDraft', params: { Stage: 4, DraftUpdatedAt: '' } }), { timeout: 3000 });
    fireEvent.keyDown(screen.getByText('Permits are slow').closest('li')!, { key: 'r' });
    unmount();
    await waitFor(() => expect(h.run).toHaveBeenCalledTimes(2));
    // The second save starts from the first one's time, and holds both decisions.
    expect(h.run.mock.calls[1][0].params).toMatchObject({ DraftUpdatedAt: '2026-01-01T00:00:00.000Z', Draft: { typed: { choices: { [`${FILE}#0`]: { approve: true }, [`${FILE}#1`]: { approve: false } } } } });
  });

  it('says so when a decision could not be saved', async () => {
    h.run.mockResolvedValue({ ...done(null), status: 'Failed' });
    show();
    fireEvent.keyDown((await screen.findByText('Demand is rising')).closest('li')!, { key: 'a' });
    expect(await screen.findByText(/Your latest decisions are not saved/, {}, { timeout: 3000 })).toBeTruthy();
  });

  it('after a stopped draft, continues with only the parts that have nothing', async () => {
    h.run.mockResolvedValue({ ...done(null), status: 'Partial', remaining: ['situations'] });
    show();
    expect(await screen.findByText('No starting points yet for Situations.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Draft the missing starting points' }));
    await waitFor(() => expect(h.run).toHaveBeenCalledTimes(1));
    expect(h.run.mock.calls[0][0]).toMatchObject({ command: 'New-TopicSeed', params: { Camp: 'situations' } });
    // The result's own Continue goes the same way.
    fireEvent.click(await screen.findByRole('button', { name: /Continue$/ }));
    await waitFor(() => expect(h.run).toHaveBeenCalledTimes(2));
    expect(h.run.mock.calls[1][0].params).toEqual({ Camp: 'situations' });
  });

  it('offers to draft when there is nothing yet', async () => {
    h.seeds.mockResolvedValue({ state: 'absent' });
    h.plan.mockResolvedValue({ ok: true, plan: { calls: 4, costUsdLow: 0.02, costUsdHigh: 0.08 } });
    show();
    expect(await screen.findByText('4 calls, about $0.02 to $0.08.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Draft starting points' }));
    await waitFor(() => expect(h.run.mock.calls[0][0]).toMatchObject({ command: 'New-TopicSeed' }));
  });

  it('drops an earlier read failure once a later read works', async () => {
    h.seeds.mockResolvedValueOnce({ state: 'invalid', problem: 'The drafted ideas could not be read.' }).mockResolvedValue({ state: 'ok', files: [] });
    const Probe = ({ again }: { again: number }) => <p>{useSavedRead(h.seeds, () => {}, again).problem ?? 'fine'}</p>;
    const { rerender } = render(<Probe again={0} />);
    await screen.findByText('The drafted ideas could not be read.');
    rerender(<Probe again={1} />);
    expect(await screen.findByText('fine')).toBeTruthy();
  });

  it('leaves a choice the command already carried out alone', () => {
    const points = pointsFrom([{ file: FILE, proposals: [idea(2, 'Old news', { status: 'approved' })] }], { [`${FILE}#2`]: { approve: false } });
    expect(points[0]).toMatchObject({ state: 'accepted', applied: true });
    expect(decisionsByFile(points, { [`${FILE}#2`]: { approve: false } })).toEqual([]);
    expect(errorLine('Just one line')).toBe('Just one line');
  });
});
