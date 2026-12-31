// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3778: the composed screen.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';
import type { DraftPart, DraftTest } from '@lib/debate/draftTest/types';
import { DraftTestScreen } from './DraftTestScreen';
import { scrollWithin } from '../../utils/scrollWithin';

vi.mock('../../utils/scrollWithin', () => ({ scrollWithin: vi.fn() }));

afterEach(cleanup);
const part = (id: string, over: Partial<DraftPart> = {}): DraftPart => ({ id, title: `Title ${id}`, text: `Text of ${id}.`, after: '\n', state: 'done', entry_ids: [], ...over });
const problem = (id: string, over = {}) => ({ id, title: `Problem ${id}`, quote: 'q', what: 'w', raised_by: ['a'], entry_ids: ['e'], fixes: [], ...over });
const DRAFT: DraftTest = {
  agenda: ['P1', 'P2'],
  parts: [part('P1', { problems: [problem('x'), problem('y', { answer: { kind: 'kept', reply: 'My reply.' } })] }), part('P2', { problems: [problem('z', { answer: { kind: 'changed', text: 't' } })] })],
};
const show = (draft = DRAFT) => render(<DraftTestScreen draft={draft} title="My draft" camps={[{ id: 'a', label: 'Ann' }]} busy={false} activity={null} callsFor={() => ({ fewest: 1, most: 1, ceiling: 1 })}
  agenda={{ onSetAgenda: vi.fn(), onDebatePart: vi.fn(), onDebateAll: vi.fn(), onStop: vi.fn() }} problems={{ onAnswer: vi.fn() }} />);

describe('DraftTestScreen', () => {
  it('shows a part\'s problems from the agenda, out of the table view too', () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Table' }));
    fireEvent.click(screen.getByRole('button', { name: 'Show the problems of Part 2' }));
    expect(within(screen.getByRole('article', { name: 'Problem z' })).getByText('Your text')).toBeTruthy();
  });
  it('goes to the problems panel from the top, and takes the keyboard there', () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Go to problems (3)' }));
    const panel = screen.getByRole('region', { name: 'Problems to fix' });
    expect(scrollWithin).toHaveBeenCalledWith(panel, { block: 'start' });
    expect(document.activeElement).toBe(panel);
  });
  it('offers no way to the problems when none is open', () => {
    show({ agenda: ['P1'], parts: [part('P1', { problems: [] })] });
    expect(screen.queryByRole('button', { name: /Go to problems/ })).toBeNull();
  });
  it('shows the revised draft, its change count and the prepared replies', () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: 'See my revised draft (1 change)' }));
    expect(document.querySelector('.dt-draft')?.textContent).toBe('Text of P1.\nText of P2.\n');
    expect(screen.getByText('My reply.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Back to the problems' })).toBeTruthy();
  });
});
