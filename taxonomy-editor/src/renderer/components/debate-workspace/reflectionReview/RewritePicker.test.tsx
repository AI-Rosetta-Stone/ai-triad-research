// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment jsdom

// t/3600: a rewrite is picked change by change, and only what is ticked is saved.

import '@testing-library/jest-dom/vitest';
import { useState } from 'react';
import { fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const computeEmbeddings = vi.hoisted(() => vi.fn());
vi.mock('@bridge', () => ({ api: { computeEmbeddings } }));
const nodes = vi.hoisted(() => [{ id: 'acc-beliefs-001', label: 'Speed matters', description: 'd' }]);
vi.mock('../../../hooks/useTaxonomyStore', () => ({ useTaxonomyStore: { getState: () => ({}) } }));
vi.mock('../../../hooks/useTaxonomyStore/superseded', () => ({ allNodesById: () => new Map(nodes.map(n => [n.id, n])) }));

import type { ReflectionEdit } from '../../../hooks/useDebateStore/types';
import type { ReflectionResult } from '../../../hooks/useDebateStore';
import { RewritePicker } from './RewritePicker';
import { blockReason, factsLine, saveState, type SaveState } from './rewriteModel';
import { proposalItemKey, useNearCopies } from './useNearCopies';

const current = { label: 'Open weights', description: 'Releasing weights widens access.\nEncompasses: audits by outsiders; local use; fine-tuning.\nExcludes: closed APIs.' };
const proposed = { label: 'Open weights', description: 'Releasing weights widens access.\nEncompasses: audits by outsiders; local use; cheaper replication; community red-teaming.\nExcludes: closed APIs.' };

const edit = { edit_type: 'revise', node_id: 'acc-beliefs-010', proposed_label: proposed.label, proposed_description: proposed.description } as ReflectionEdit;

function Harness({ onState, from = current, to = proposed, off = false }: { onState: (s: SaveState) => void; from?: typeof current; to?: typeof current; off?: boolean }) {
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [edited, setEdited] = useState<typeof current | null>(null);
  const state = saveState(from, to, ticked, edited);
  onState(state);
  return <RewritePicker edit={{ ...edit, proposed_label: to.label, proposed_description: to.description }} current={from} state={state} ticked={ticked}
    onTick={id => setTicked(before => { const next = new Set(before); if (!next.delete(id)) next.add(id); return next; })}
    onTickAll={(ids, on) => setTicked(before => { const next = new Set(before); for (const id of ids) { if (on) next.add(id); else next.delete(id); } return next; })}
    edited={edited} onEdit={setEdited} disabled={off} />;
}

describe('tick all (t/3662)', () => {
  const all = (list: string) => screen.queryByRole<HTMLInputElement>('checkbox', { name: `Tick all ${list} changes` });
  const rows = () => screen.getByRole('group', { name: 'Encompasses' }).querySelectorAll<HTMLInputElement>('.rewrite-row:not(.rewrite-all) input');

  it('shows none, some or all, and leaves the other list and short lists alone', () => {
    let state!: SaveState;
    render(<Harness onState={s => { state = s; }} />);
    const box = all('Encompasses')!;
    expect(box.checked).toBe(false);
    expect(box.indeterminate).toBe(false);
    expect(all('Excludes')).toBeNull();

    fireEvent.click(rows()[0]);
    expect(box.indeterminate).toBe(true);
    expect(box.checked).toBe(false);

    fireEvent.click(box);
    expect(box.checked).toBe(true);
    expect(box.indeterminate).toBe(false);
    expect(state.taken).toHaveLength(rows().length);
    expect(state.text.description).toContain('Excludes: closed APIs.');
    expect(state.text.label).toBe(current.label);

    fireEvent.click(box);
    expect(state.taken).toHaveLength(0);
    for (const row of rows()) expect(row).not.toBeChecked();
  });

  it('is off when the row boxes are', () => {
    const { unmount } = render(<Harness onState={() => {}} off />);
    expect(all('Encompasses')).toBeDisabled();
    unmount();
    render(<Harness onState={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit text' }));
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Mine' } });
    expect(all('Encompasses')).toBeDisabled();
  });
});

describe('picking changes', () => {
  it('saves the old text plus only the two ticked additions, when the rewrite also drops an entry', () => {
    let state!: SaveState;
    render(<Harness onState={s => { state = s; }} />);
    expect(state.offReason).toBe('Tick a change, or edit the text.');
    expect(state.text).toEqual(current);
    for (const box of screen.getAllByRole('checkbox')) expect(box).not.toBeChecked();

    fireEvent.click(screen.getByRole('checkbox', { name: /Add “cheaper replication”/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Add “community red-teaming”/ }));

    expect(state.text.description).toBe('Releasing weights widens access.\nEncompasses: audits by outsiders; local use; fine-tuning; cheaper replication; community red-teaming.\nExcludes: closed APIs.');
    expect(state.label).toBe('Apply 2 changes');
    expect(state.offReason).toBeNull();
    expect(state.leftOut.map(c => c.old)).toContain('fine-tuning');
  });

  it('offers a list whose entries cannot be told apart as one change', () => {
    const from = { label: 'L', description: 'Sentence.\nEncompasses: audits of code, data, and weights, red-teaming.\nExcludes: closed APIs.' };
    const to = { label: 'L', description: 'Sentence.\nEncompasses: audits of weights only, red-teaming.\nExcludes: closed APIs.' };
    let state!: SaveState;
    render(<Harness onState={s => { state = s; }} from={from} to={to} />);
    expect(screen.getByText(/can't be told apart safely/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Replace the Encompasses list' }));
    expect(state.text).toEqual(to);
  });

  it('will not save an emptied list', () => {
    const emptied = { ...current, description: 'Releasing weights widens access.\nEncompasses: audits by outsiders.' };
    expect(blockReason(current, emptied)).toBe('This would leave Excludes empty. Keep at least one entry.');
    expect(blockReason(current, { ...current, description: 'One paragraph, Encompasses: a. Excludes: b. Then more.\nEncompasses: c.' })).not.toBeNull();
  });

  it('takes a text that is not in three lines only as edited text, starting from the current one', () => {
    let state!: SaveState;
    render(<Harness onState={s => { state = s; }} to={{ label: 'New', description: 'One plain paragraph.' }} />);
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(state.offReason).toBe('Edit the text to apply it.');
    fireEvent.click(screen.getByRole('button', { name: 'Use proposed text' }));
    expect(state.text).toEqual({ label: 'New', description: 'One plain paragraph.' });
    // It would leave both lists out, so it still can't be saved over a three-line idea.
    expect(state.offReason).toContain('empty');
  });
});

describe('factsLine', () => {
  it('is empty for an idea with no figures or history', () => {
    expect(factsLine({ id: 'acc-beliefs-010', description: 'd' } as never, new Date('2026-12-27T00:00:00Z'))).toBe('');
  });

  it('dates the last rewrite', () => {
    const node = { id: 'acc-beliefs-010', description: 'd', description_history: [{ date: '2026-12-11', previous: 'x' }, { date: '2026-12-20' }] };
    expect(factsLine(node as never, new Date('2026-12-27T00:00:00Z'))).toBe('Last rewritten Dec 11, 2026');
  });
});

describe('useNearCopies', () => {
  const reflections = [{
    pover: 'accelerationist', edits: [],
    new_item_proposals: [
      { label: 'Speed matters', description: 'd', proposed_edges: [{ target_node_id: 'acc-beliefs-001' }] },
      { label: 'Something else', description: 'e', proposed_edges: [] },
    ],
  }] as unknown as ReflectionResult[];

  it('names the existing item a new one nearly repeats, and clears the others', async () => {
    computeEmbeddings.mockResolvedValue({ vectors: [[1, 0], [0, 1], [1, 0.01]] });
    const { result } = renderHook(() => useNearCopies(reflections));
    expect(result.current.copies).toEqual({});
    await waitFor(() => expect(result.current.copies[proposalItemKey('accelerationist', 0)]).toEqual({ near: 'acc-beliefs-001' }));
    expect(result.current.copies[proposalItemKey('accelerationist', 1)]).toEqual({ near: null });
  });

  it('leaves every item unchecked when the check fails', async () => {
    computeEmbeddings.mockRejectedValue(new Error('no model'));
    const { result } = renderHook(() => useNearCopies(reflections));
    await waitFor(() => expect(result.current.failed).toBe(true));
    expect(result.current.copies).toEqual({});
  });
});
