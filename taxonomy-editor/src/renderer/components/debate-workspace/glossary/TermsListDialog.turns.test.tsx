// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1603: the Manage terms dialog's Turns column links to the statements; the Definition column shows the text; an unresolved entity is not a bare ref.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { GlossaryProvider } from './GlossaryContext';
import { TermsListDialog, definitionPreview } from './TermsListDialog';
import { useDebateStore } from '../../../hooks/useDebateStore';
import type { DebateGlossaryEntry } from './types';

const bridge = { loadDebateGlossary: vi.fn(), saveDebateGlossary: vi.fn(), entityName: vi.fn() };
vi.mock('./glossaryBridge', () => ({ glossaryBridge: () => bridge }));

const text: DebateGlossaryEntry = {
  id: 'g-a', term: 'alpha', aliases: [], kind: 'text', definition: 'A short definition.', origin: 'ai', source_turns: [3, 9, 22, 23, 24], updated_at: 'n',
};
const ent: DebateGlossaryEntry = { ...text, id: 'g-e', term: 'evals', kind: 'entity', definition: undefined, entity_ref: 'ent-355', origin: 'admin', source_turns: [] };

beforeEach(() => {
  Object.values(bridge).forEach(f => f.mockReset());
  bridge.loadDebateGlossary.mockResolvedValue({ admin: null, version: '' });
  document.body.innerHTML = '';
});

function open(entries: DebateGlossaryEntry[], onClose = vi.fn()) {
  render(
    <GlossaryProvider debateId="d1" generated={entries} community={false}>
      <TermsListDialog onClose={onClose} onEdit={() => {}} onAdd={() => {}} onDone={() => {}} />
    </GlossaryProvider>,
  );
  return onClose;
}

describe('Turns column', () => {
  it('a range becomes one link per turn', () => {
    open([text]);
    expect(screen.getAllByRole('button', { name: /^Go to statement/ }).map(b => b.textContent)).toEqual(['S4', 'S10', 'S23', 'S24', 'S25']);
  });
  it('clicking S10 closes the dialog and scrolls to transcript index 9', async () => {
    const scroll = vi.fn();
    const scroller = document.createElement('div'); scroller.className = 'debate-scroll-content'; scroller.scrollTo = scroll as never;
    Object.defineProperty(scroller, 'scrollHeight', { value: 2000, configurable: true }); Object.defineProperty(scroller, 'clientHeight', { value: 400, configurable: true }); // scrollable, or scrollWithin skips it (t/1667)
    const target = document.createElement('div');
    target.id = 'debate-entry-e9';
    scroller.appendChild(target);
    document.body.appendChild(scroller);
    useDebateStore.setState({ activeDebate: { transcript: Array.from({ length: 12 }, (_, i) => ({ id: `e${i}` })) } } as never);
    const onClose = open([text]);
    await userEvent.click(screen.getByRole('button', { name: 'Go to statement S10' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(scroll).toHaveBeenCalledTimes(1)); // the landing runs after a frame (t/1678)
  });
  it('turn links are sorted and de-duplicated', () => {
    open([{ ...text, source_turns: [24, 3, 9, 3, 23, 9] }]);
    expect(screen.getAllByRole('button', { name: /^Go to statement/ }).map(b => b.textContent)).toEqual(['S4', 'S10', 'S24', 'S25']);
  });
  it('a term with no turns shows a dash and no links', () => {
    open([{ ...text, source_turns: [] }]);
    expect(screen.queryByRole('button', { name: /^Go to statement/ })).toBeNull();
  });
});

describe('Definition column', () => {
  it('shows the definition text, not the word Definition', () => {
    open([text]);
    expect(screen.getByText('A short definition.')).toBeInTheDocument();
  });
  it('cuts a long definition at a word', () => {
    const long = `${'word '.repeat(60)}end`;
    const p = definitionPreview(long);
    expect(p.endsWith('…')).toBe(true);
    expect(p.length).toBeLessThanOrEqual(121);
  });
  it('definitionPreview: short text unchanged, long text cut at a word, never past the limit', () => {
    expect(definitionPreview('A short one.')).toBe('A short one.');
    expect(definitionPreview(undefined)).toBe('');
    const words = Array.from({ length: 40 }, (_, i) => `word${i}`).join(' ');
    const p = definitionPreview(words);
    expect(p.endsWith('…')).toBe(true);
    expect(p.length).toBeLessThanOrEqual(121);
    expect(words.startsWith(p.slice(0, -1))).toBe(true);
    expect(words.charAt(p.length - 1)).toBe(' ');
  });
  it('an entity row shows the name once it resolves', async () => {
    bridge.entityName.mockResolvedValue('METR');
    open([ent]);
    expect(await screen.findByText(/Entity:\s*METR/)).toBeInTheDocument();
  });
  it('an entity that does not resolve says so rather than showing a bare ref', async () => {
    bridge.entityName.mockResolvedValue(null);
    open([ent]);
    await waitFor(() => expect(screen.getByText(/ent-355 \(not available\)/)).toBeInTheDocument());
  });
});
