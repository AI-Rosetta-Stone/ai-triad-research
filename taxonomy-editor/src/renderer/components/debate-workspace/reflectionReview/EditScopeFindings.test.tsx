// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** @vitest-environment jsdom */
// t/3554 (Tech Lead t/3554#8): the four things that must hold under the old instructions, which state no strength.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import type { ReflectionResult } from '../../../hooks/useDebateStore';
import type { ReflectionEdit } from '../../../hooks/useDebateStore/types';
import { BulkNote, EditScopeFindings } from './EditScopeFindings';
import { EditWeighingsContext, editKey, inBulk, useEditWeighings, type WeighedEdit } from './useEditWeighings';

const h = vi.hoisted(() => ({ embed: vi.fn(), node: { id: 'saf-beliefs-001', description: '' } as Record<string, unknown> }));
vi.mock('@bridge', () => ({ api: { computeEmbeddings: h.embed } }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../../../hooks/useTaxonomyStore', () => ({ useTaxonomyStore: { getState: () => ({}) } }));
vi.mock('../../../hooks/useTaxonomyStore/superseded', () => ({ allNodesById: () => new Map([['saf-beliefs-001', h.node]]) }));

const OLD = 'A Belief that safeguards fail.\nEncompasses: software limits, monitoring alerts, physical interlocks.\nExcludes: bans.';
const NARROWED = 'A Belief that hiring checks fail.\nEncompasses: hiring audits.\nExcludes: bans.';

/** Each distinct entry gets its own axis, so only an identical entry counts as kept. */
const vectors = async (texts: string[]) => ({ vectors: texts.map(t => { const v = new Array<number>(16).fill(0); v[[...new Set(texts)].indexOf(t)] = 1; return v; }) });

const edit = (over: Partial<ReflectionEdit> = {}): ReflectionEdit => ({
  edit_type: 'revise', node_id: 'saf-beliefs-001', category: 'Beliefs', current_label: 'a', proposed_label: 'a', current_description: OLD,
  proposed_description: NARROWED, rationale: 'r', confidence: 'high', evidence_entries: [], status: 'pending', ...over,
});

const seen: Array<Record<string, WeighedEdit>> = [];
function Harness({ edits }: { edits: ReflectionEdit[] }) {
  const reflections = [{ pover: 'sentinel', edits }] as unknown as ReflectionResult[];
  const weighed = useEditWeighings(reflections);
  seen.push(weighed);
  return (
    <EditWeighingsContext.Provider value={weighed}>
      {edits.map((e, i) => <EditScopeFindings key={i} edit={e} pover="sentinel" index={i} />)}
    </EditWeighingsContext.Provider>
  );
}

const show = async (e: ReflectionEdit) => {
  render(<Harness edits={[e]} />);
  await waitFor(() => expect(screen.queryByText(/Comparing/)).toBeNull());
  return seen.at(-1)?.[editKey('sentinel', 0)];
};

beforeEach(() => { h.node.description = OLD; h.embed.mockImplementation(vectors); seen.length = 0; });
afterEach(cleanup);

describe('a reflection edit under the old instructions', () => {
  it('lists what goes and comes, warns when most of the scope goes, and shows the first line both ways', async () => {
    const e = edit();
    const weighed = await show(e);
    expect(screen.getByText('− Removed: physical interlocks')).toBeTruthy();
    expect(screen.getByText('+ Added: hiring audits')).toBeTruthy();
    expect(screen.getByText(/removes most of the idea/)).toBeTruthy();
    expect(screen.getByText('A Belief that safeguards fail.')).toBeTruthy();
    expect(screen.getByText('A Belief that hiring checks fail.')).toBeTruthy();
    expect(screen.getByText('No strength was stated, so there is no recommendation.')).toBeTruthy();
    expect(inBulk(e, weighed)).toBe(false);
  });

  it('takes a strong edit that keeps its scope into bulk approval, and never one that drops most of it', async () => {
    const keeps = edit({ strength: 'wrong', proposed_description: OLD.replace('fail.', 'fail quietly.') });
    expect(inBulk(keeps, await show(keeps))).toBe(true);
    cleanup();
    const drops = edit({ strength: 'wrong' });
    expect(inBulk(drops, await show(drops))).toBe(false);
  });

  it('says scope was not checked when there is no list, or the comparison fails, and keeps it out of bulk', async () => {
    h.node.description = 'No list here.';
    const e = edit({ strength: 'wrong' });
    expect(inBulk(e, await show(e))).toBe(false);
    expect(screen.getByText(/no “Encompasses” list/)).toBeTruthy();
    cleanup();
    h.node.description = OLD;
    h.embed.mockRejectedValue(new Error('model not loaded'));
    expect(inBulk(e, await show(e))).toBe(false);
    expect(screen.getByText(/could not run: model not loaded/)).toBeTruthy();
  });

  it('shows an entry kept by similarity as reworded, and says why bulk leaves unrated edits out', async () => {
    // Similar vectors, different words: kept, so only the reworded list shows it.
    h.embed.mockImplementation(async (texts: string[]) => ({ vectors: texts.map(t => (t.includes('interlock') ? [1, 0] : t.includes('alert') ? [0, 1] : [1, 1])) }));
    await show(edit({ proposed_description: OLD.replace('physical interlocks', 'software interlocks') }));
    expect(screen.getByText('~ Reworded: physical interlocks → software interlocks')).toBeTruthy();
    cleanup();
    render(<BulkNote edits={[edit()]} />);
    expect(screen.getByText(/never recommended/)).toBeTruthy();
    cleanup();
    render(<BulkNote edits={[edit({ strength: 'wrong' }), edit({ edit_type: 'add', node_id: null })]} />);
    expect(document.body.textContent).toBe('');
  });

  it('gives a rerun edit no result until its own arrives, so bulk cannot take it on the old one', async () => {
    const keeps = edit({ strength: 'wrong', proposed_description: OLD.replace('fail.', 'fail quietly.') });
    const view = render(<Harness edits={[keeps]} />);
    await waitFor(() => expect(screen.queryByText(/Comparing/)).toBeNull());
    h.embed.mockImplementation(() => new Promise(() => {}));
    const rerun = edit({ strength: 'wrong' });
    seen.length = 0;
    view.rerender(<Harness edits={[rerun]} />);
    expect(seen.map(s => s[editKey('sentinel', 0)])).toEqual(seen.map(() => undefined));
    expect(screen.getByText(/Comparing/)).toBeTruthy();
  });

  it('leaves a new idea as before', () => {
    const add = edit({ edit_type: 'add', node_id: null });
    render(<EditScopeFindings edit={add} pover="sentinel" index={0} />);
    expect(document.body.textContent).toBe('');
    expect(inBulk(add, undefined)).toBe(true);
  });
});
