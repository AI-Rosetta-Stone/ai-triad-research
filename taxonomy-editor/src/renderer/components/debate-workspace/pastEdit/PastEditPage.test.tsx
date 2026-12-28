// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** @vitest-environment jsdom */
// t/3565: the screen over a mocked desktop bridge, returning the made-up example run.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { EXAMPLE_REVIEW_DECISIONS, EXAMPLE_REVIEW_RUN } from '@lib/debate/reflectionReview/fixtures/example';
import { renderWithTopic } from '../../../topic/testing';
import { PastEditPage } from './PastEditPage';
import { usePastEditDrafts } from './pastEditDrafts';

const h = vi.hoisted(() => ({
  list: vi.fn(), read: vi.fn(), decide: vi.fn(), accept: vi.fn(), undo: vi.fn(), reload: vi.fn(), plain: vi.fn(async () => {}), missing: vi.fn(),
}));
vi.mock('@bridge', () => ({
  api: { listReflectionReviews: h.list, readReflectionReview: h.read, decideReflectionReview: h.decide, acceptReflectionReview: h.accept, undoReflectionReview: h.undo },
}));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../../../hooks/useTaxonomyStore', () => {
  const state = { dirty: new Set<string>(), reloadKeepingEdits: h.reload, navigateToNode: vi.fn() };
  return { useTaxonomyStore: Object.assign((pick: (s: typeof state) => unknown) => pick(state), { getState: () => state }) };
});
vi.mock('../../../hooks/useTaxonomyStore/superseded', () => ({ allNodesById: () => new Map() }));
vi.mock('../../../utils/plainDescriptionQueue', () => ({ missingPlainDescriptions: h.missing, requestPlainDescriptions: h.plain, usePlainDescriptionStore: { getState: () => ({ jobs: {} }) } }));

const [fix] = EXAMPLE_REVIEW_RUN.items;
const step = fix.status === 'done' ? fix.steps[1] : undefined;
const current = { label: step?.label ?? '', description: step?.description ?? '' };
const read = () => ({
  review: EXAMPLE_REVIEW_RUN,
  decisions: { ...EXAMPLE_REVIEW_DECISIONS, decisions: {} },
  recovery: {},
  current: { [fix.node_id]: current },
  missingPlainDescription: [],
});

beforeEach(() => {
  h.list.mockResolvedValue([{ runId: 'example-run', createdAt: EXAMPLE_REVIEW_RUN.created_at, updatedAt: '', model: 'm', items: 3, failed: 1, undecided: 3 }]);
  h.read.mockImplementation(async () => read());
  h.reload.mockResolvedValue({ ok: true, message: null });
  h.missing.mockReturnValue([fix.node_id, 'saf-desires-903']);
});
afterEach(() => { cleanup(); vi.clearAllMocks(); window.localStorage.clear(); usePastEditDrafts.setState({ runs: null }); });

const open = async () => {
  renderWithTopic(<PastEditPage onClose={() => {}} />);
  await screen.findByRole('article');
};

describe('PastEditPage', () => {
  it('accepts through the bridge, reloads, then writes the plain descriptions', async () => {
    h.accept.mockResolvedValue({ status: 'done', decisions: EXAMPLE_REVIEW_DECISIONS });
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
    await waitFor(() => expect(h.plain).toHaveBeenCalled());
    expect(h.accept).toHaveBeenCalledWith('example-run', fix.node_id, expect.objectContaining({ final: expect.objectContaining({ label: 'Test Before Release' }), newIdeas: [], editedByPerson: false }));
    expect(h.reload).toHaveBeenCalled();
    expect(h.plain).toHaveBeenCalledWith(expect.any(Function), [fix.node_id, 'saf-desires-903']);
  });

  it('asks for no plain description where one is already there', async () => {
    h.missing.mockReturnValue([]);
    h.accept.mockResolvedValue({ status: 'done', decisions: EXAMPLE_REVIEW_DECISIONS });
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
    await waitFor(() => expect(h.read).toHaveBeenCalledTimes(2));
    expect(h.plain).not.toHaveBeenCalled();
  });

  it('shows why the main process refused, and reloads nothing', async () => {
    h.accept.mockResolvedValue({ status: 'refused', reason: 'Another Accept is running.' });
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
    expect(await screen.findByText('Another Accept is running.')).toBeTruthy();
    expect(h.reload).not.toHaveBeenCalled();
  });

  it('after an Accept that failed once the idea was saved, shows it accepted and does not say nothing was saved', async () => {
    let saved = false;
    h.read.mockImplementation(async () => saved
      ? { ...read(), decisions: EXAMPLE_REVIEW_DECISIONS, current: { [fix.node_id]: EXAMPLE_REVIEW_DECISIONS.decisions[fix.node_id].final } }
      : read());
    h.accept.mockImplementation(async () => { saved = true; throw new Error('edges.json could not be written'); });
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
    expect(await screen.findByText('The Accept reported a problem, but the change is saved.')).toBeTruthy();
    expect(screen.getByText(/Accepted on/)).toBeTruthy();
    expect(screen.queryByText(/Nothing was saved/)).toBeNull();
    expect(h.reload).toHaveBeenCalled();
  });

  it('says why when Undo finds the idea edited since', async () => {
    const final = EXAMPLE_REVIEW_DECISIONS.decisions[fix.node_id].final;
    h.read.mockImplementation(async () => ({ ...read(), decisions: EXAMPLE_REVIEW_DECISIONS, current: { [fix.node_id]: final } }));
    h.undo.mockResolvedValue({ status: 'changed' });
    renderWithTopic(<PastEditPage onClose={() => {}} />);
    fireEvent.change(await screen.findByLabelText('Show'), { target: { value: 'all' } });
    fireEvent.click(screen.getByRole('button', { name: new RegExp(fix.node_id) }));
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(await screen.findByText(/changed since the screen read it/)).toBeTruthy();
    expect(screen.getByText('Not undone.')).toBeTruthy();
  });

  it('records Skip', async () => {
    h.decide.mockResolvedValue({ status: 'done', decisions: EXAMPLE_REVIEW_DECISIONS });
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    await waitFor(() => expect(h.decide).toHaveBeenCalledWith('example-run', fix.node_id, 'skipped'));
  });

  it('says when no review has been run, and lists a run that cannot be read', async () => {
    h.list.mockResolvedValue([{ runId: 'bad', createdAt: '', updatedAt: '', model: '', items: 0, failed: 0, undecided: 0, error: 'not JSON' }]);
    renderWithTopic(<PastEditPage onClose={() => {}} />);
    expect(await screen.findByText('No review has been run yet.')).toBeTruthy();
    expect(screen.getByText(/bad: not JSON/)).toBeTruthy();
  });
});

describe('PastEditPage with more than one run (t/3592)', () => {
  const summary = (runId: string, createdAt: string, undecided: number) => ({ runId, createdAt, updatedAt: createdAt, model: 'm', items: 3, failed: 0, undecided });

  it('opens the newest, and reads the older one when it is picked', async () => {
    h.list.mockResolvedValue([summary('old', '2026-12-01T12:00:00Z', 2), summary('new', '2026-12-27T12:00:00Z', 3)]);
    await open();
    expect(h.read).toHaveBeenLastCalledWith('new');
    const picker = screen.getByRole('combobox', { name: 'Run' });
    expect(picker.textContent).toContain('Dec 1, 07:00 EST · 3 ideas · 2 undecided');
    fireEvent.change(picker, { target: { value: 'old' } });
    await waitFor(() => expect(h.read).toHaveBeenLastCalledWith('old'));
  });
});
