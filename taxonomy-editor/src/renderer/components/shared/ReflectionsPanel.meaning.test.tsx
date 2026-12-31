// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3924: a reflection card warns before an edit turns an idea into a different one.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import { renderWithTopic } from '../../topic/testing';
import { ReflectionsPanel } from './ReflectionsPanel';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../../utils/regeneratePlainDescription', () => ({ generatePlainPreview: vi.fn().mockResolvedValue('Plain.') }));

const bridge = vi.hoisted(() => ({ computeEmbeddings: vi.fn(), getNodeSources: vi.fn() }));
vi.mock('@bridge', async original => {
  const real = await original<{ api: Record<string, unknown> }>();
  return { ...real, api: { ...real.api, ...bridge } };
});

const debateStore: Record<string, any> = {
  reflections: [], newItemProposalStatus: {}, debateGenerating: null, activeDebate: null, enrichmentStatus: {},
  requestReflections: vi.fn(), applyReflectionEdit: vi.fn(), dismissReflectionEdit: vi.fn(), noteMeaningCheck: vi.fn(),
};
vi.mock('../../hooks/useDebateStore', () => ({ useDebateStore: (selector: any) => selector(debateStore) }));

const taxStore = vi.hoisted(() => ({ navigateToNode: () => {}, campKeys: [], loadEdges: async () => {}, edgesFile: { edges: [] as object[] }, accelerationist: { nodes: [] as object[] } }));
vi.mock('../../hooks/useTaxonomyStore', () => ({
  useTaxonomyStore: Object.assign((selector: any) => selector(taxStore), { getState: () => taxStore }),
}));
// The near-copy check is tested with reflectionReview/; here no new item is close to an existing one.
vi.mock('../debate-workspace/reflectionReview/useNearCopies', async original => ({
  ...(await original<Record<string, unknown>>()),
  useNearCopies: () => ({ failed: false, copies: { 'accelerationist#edit1': { near: null } } }),
}));
vi.mock('zustand/react/shallow', () => ({ useShallow: (fn: any) => fn }));
vi.mock('../../types/debate', () => ({ POVER_INFO: { accelerationist: { label: 'Accelerationist', color: 'var(--color-acc)' } } }));

const OLD = 'Releasing weights widens access.\nEncompasses: audits.';
const idea = { id: 'acc-beliefs-010', label: 'Open weights', description: OLD };
const HEADING = '⚠ This may turn it into a different idea';

/** The cosine the stand-in model reports between any two texts. */
const similarity = (s: number) => bridge.computeEmbeddings.mockResolvedValue({ vectors: [[1, 0], [s, Math.sqrt(1 - s * s)]] });

beforeEach(() => {
  vi.clearAllMocks();
  taxStore.accelerationist = { nodes: [idea, { id: 'acc-beliefs-011', label: 'Child', description: 'c', parent_id: idea.id }] };
  taxStore.edgesFile = { edges: [{ source: idea.id, target: 'x', status: 'approved' }, { source: 'y', target: idea.id, status: 'rejected' }] };
  bridge.getNodeSources.mockResolvedValue({ sources: [{}, {}] });
  similarity(0.4);
  debateStore.reflections = [{
    pover: 'accelerationist', label: 'Accelerationist', reflection_summary: '',
    edits: [{
      edit_type: 'qualify', status: 'pending', category: 'Beliefs', node_id: idea.id, current_label: idea.label, proposed_label: idea.label,
      current_description: OLD, proposed_description: 'Releasing weights widens access.\nEncompasses: audits; licensing.', rationale: 'r', evidence_entries: [],
    }],
  }];
});

const render = () => renderWithTopic(<ReflectionsPanel onClose={vi.fn()} />);

/** The card is a rewrite: nothing is compared until a change is ticked, since nothing would be saved. */
const renderTicked = () => {
  render();
  fireEvent.click(screen.getByRole('checkbox', { name: /Add “licensing”/ }));
};

describe('ReflectionsPanel — meaning warning (t/3924)', () => {
  it('warns with what is attached, offers a new idea first, and sends nothing outside this computer', async () => {
    renderTicked();
    expect(await screen.findByText(HEADING)).toBeInTheDocument();
    expect(screen.getByText('1 smaller idea, 2 sources and 1 link to other ideas')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save as a new idea' })).toHaveClass('btn-primary');
    expect(screen.getByRole('button', { name: 'Change this idea anyway' })).not.toHaveClass('btn-primary');
    expect(bridge.computeEmbeddings.mock.calls[0][2]).toEqual({ localOnly: true });
    // The warning is saved by an effect that can run after the heading is on screen.
    await waitFor(() => expect(debateStore.noteMeaningCheck).toHaveBeenCalledWith('accelerationist', 0, { similarity: expect.closeTo(0.4), rules: ['distance'] }));
  });

  it('compares nothing and warns of nothing before a change is ticked', async () => {
    render();
    await waitFor(() => expect(bridge.getNodeSources).toHaveBeenCalled());
    expect(bridge.computeEmbeddings).not.toHaveBeenCalled();
    expect(screen.queryByText(HEADING)).not.toBeInTheDocument();
  });

  it('applies the edit on one click of "Change this idea anyway"', async () => {
    debateStore.applyReflectionEdit.mockResolvedValue({ ok: true });
    renderTicked();
    fireEvent.click(await screen.findByRole('button', { name: 'Change this idea anyway' }));
    await waitFor(() => expect(debateStore.applyReflectionEdit).toHaveBeenCalledOnce());
  });

  it('opens the new-idea form with the wording that would have been saved', async () => {
    renderTicked();
    fireEvent.click(await screen.findByRole('button', { name: 'Save as a new idea' }));
    expect(screen.getByLabelText('Title for the new item')).toHaveValue(idea.label);
    expect((screen.getByLabelText('Text') as HTMLTextAreaElement).value).toContain('licensing');
    expect(debateStore.applyReflectionEdit).not.toHaveBeenCalled();
  });

  it('keeps the usual button when the wording stays close', async () => {
    similarity(0.9);
    renderTicked();
    await waitFor(() => expect(bridge.computeEmbeddings).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Checking…' })).not.toBeInTheDocument());
    expect(screen.queryByText(HEADING)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save as a new idea' })).not.toBeInTheDocument();
    // The figure is kept for an edit that was let through, with no rule against it (t/3935).
    await waitFor(() => expect(debateStore.noteMeaningCheck).toHaveBeenLastCalledWith('accelerationist', 0, { similarity: expect.closeTo(0.9), rules: [] }));
  });

  it('drops the warning once the wording no longer warns', async () => {
    renderTicked();
    await screen.findByText(HEADING);
    fireEvent.click(screen.getByRole('checkbox', { name: /Add “licensing”/ }));
    await waitFor(() => expect(debateStore.noteMeaningCheck).toHaveBeenLastCalledWith('accelerationist', 0, null));
    expect(screen.queryByText(HEADING)).not.toBeInTheDocument();
  });

  it('says so and still lets the edit through when the check cannot run', async () => {
    bridge.computeEmbeddings.mockRejectedValue(new Error('no model'));
    renderTicked();
    expect(await screen.findByText(/Couldn’t check whether this changes what the idea means/)).toBeInTheDocument();
    expect(screen.queryByText(HEADING)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Change this idea anyway' })).not.toBeInTheDocument();
  });

  it('Approve All leaves the flagged change alone and says so', async () => {
    debateStore.reflections[0].edits.push({ ...debateStore.reflections[0].edits[0], edit_type: 'add', node_id: '', proposed_label: 'New one' });
    debateStore.applyReflectionEdit.mockResolvedValue({ ok: true });
    render();
    fireEvent.click(await screen.findByRole('button', { name: 'Add new items (1)' }));
    expect(await screen.findByText('Applied 1. 1 left to review one by one. 1 of them may turn an idea into a different one.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show it' })).toBeInTheDocument();
    expect(debateStore.applyReflectionEdit.mock.calls.map(c => c[1])).toEqual([1]);
    fireEvent.click(screen.getByRole('button', { name: 'Show it' }));
    expect(document.activeElement?.id).toBe('rp-edit-accelerationist-0');
  });

  it('offers to show the first when more than one change is flagged', async () => {
    debateStore.reflections[0].edits.push({ ...debateStore.reflections[0].edits[0], edit_type: 'add', node_id: '', proposed_label: 'New one' });
    // After the new item, so that stays at the index the near-copy stand-in knows.
    debateStore.reflections[0].edits.push({ ...debateStore.reflections[0].edits[0] });
    debateStore.applyReflectionEdit.mockResolvedValue({ ok: true });
    render();
    fireEvent.click(await screen.findByRole('button', { name: 'Add new items (1)' }));
    expect(await screen.findByRole('button', { name: 'Show the first' })).toBeInTheDocument();
  });

  it('cannot be applied while the check is still running', async () => {
    bridge.computeEmbeddings.mockReturnValue(new Promise(() => {}));
    renderTicked();
    await waitFor(() => expect(bridge.computeEmbeddings).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: 'Checking…' })).toBeDisabled();
  });

  it('says it could not check when a count fails and nothing else is attached', async () => {
    taxStore.accelerationist = { nodes: [idea] };
    taxStore.edgesFile = { edges: [] };
    bridge.getNodeSources.mockRejectedValue(new Error('index unreadable'));
    renderTicked();
    expect(await screen.findByText(/Couldn’t check whether this changes what the idea means/)).toBeInTheDocument();
  });

  it('Approve All counts only changes still pending', async () => {
    const pending = debateStore.reflections[0].edits[0];
    // The new item goes second, where the near-copy stand-in knows it.
    debateStore.reflections[0].edits.push(
      { ...pending, edit_type: 'add', node_id: '', proposed_label: 'New one' },
      { ...pending, status: 'approved' },
      { ...pending, status: 'dismissed' },
    );
    debateStore.applyReflectionEdit.mockResolvedValue({ ok: true });
    render();
    fireEvent.click(await screen.findByRole('button', { name: 'Add new items (1)' }));
    expect(await screen.findByText('Applied 1. 1 left to review one by one. 1 of them may turn an idea into a different one.')).toBeInTheDocument();
  });

  it('keeps what was typed in the new-idea form after Back and a second press', async () => {
    renderTicked();
    fireEvent.click(await screen.findByRole('button', { name: 'Save as a new idea' }));
    fireEvent.change(screen.getByLabelText('Title for the new item'), { target: { value: 'My own title' } });
    fireEvent.click(screen.getByRole('button', { name: 'Back to changes' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Save as a new idea' }));
    expect(screen.getByLabelText('Title for the new item')).toHaveValue('My own title');
  });

  it('does not show the old result for new wording', async () => {
    renderTicked();
    await screen.findByText(HEADING);
    bridge.computeEmbeddings.mockReturnValue(new Promise(() => {}));
    fireEvent.click(screen.getByRole('button', { name: 'Edit text' }));
    fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'Something else entirely.' } });
    expect(screen.queryByText(HEADING)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Checking…' })).toBeDisabled();
  });

  it('does not check a retirement as if it were a rewording', async () => {
    debateStore.reflections[0].edits[0].edit_type = 'deprecate';
    render();
    await screen.findByRole('button', { name: 'Dismiss' });
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(bridge.computeEmbeddings).not.toHaveBeenCalled();
    expect(screen.queryByText(HEADING)).not.toBeInTheDocument();
  });

  it('opens the new-idea form with only the ticked changes', async () => {
    debateStore.reflections[0].edits[0].proposed_description = 'Releasing weights widens access.\nEncompasses: audits; licensing; disclosure.';
    renderTicked();
    fireEvent.click(await screen.findByRole('button', { name: 'Save as a new idea' }));
    const text = (screen.getByLabelText('Text') as HTMLTextAreaElement).value;
    expect(text).toContain('licensing');
    expect(text).not.toContain('disclosure');
  });
});
