// @vitest-environment jsdom
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { DraftProblem, DraftTest } from '@lib/debate/draftTest/types';
import { EarlierProblems } from './EarlierProblems';

const problem = (title: string, answer?: DraftProblem['answer']) => ({ id: title, title, what: `${title} what`, quote: `${title} quote`, raised_by: [], entry_ids: [], fixes: [], answer }) as unknown as DraftProblem;
const draftOf = (earlier?: { text: string; problems: DraftProblem[] }[]) => ({ agenda: ['P1'], parts: [{ id: 'P1', title: 'One', text: 'now', state: 'done', earlier }] }) as unknown as DraftTest;

afterEach(cleanup);

describe('EarlierProblems', () => {
  it('shows nothing for a part debated once', () => {
    const { container } = render(<EarlierProblems draft={draftOf()} />);
    expect(container.firstChild).toBeNull();
  });
  it('lists old problems folded, newest wording first, with the answers and no way to change them', () => {
    const draft = draftOf([{ text: 'first', problems: [problem('Old')] }, { text: 'second', problems: [problem('Newer', { kind: 'kept', reply: 'Because.' })] }]);
    const { container } = render(<EarlierProblems draft={draft} />);
    expect((container.querySelector('details') as HTMLDetailsElement).open).toBe(false);
    expect([...container.querySelectorAll('li > strong:first-child')].map(e => e.textContent)).toEqual(['Part 1: Newer', 'Part 1: Old']);
    expect(screen.getByText('Your prepared reply: Because.')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('after an added round (t/3874)', () => {
  it('marks only what is about text the part no longer has', () => {
    render(<EarlierProblems draft={draftOf([{ text: 'before', problems: [problem('Edited')] }, { text: 'now', problems: [problem('Round')] }])} />);
    expect(screen.getByText('Earlier problems (2)')).toBeTruthy();
    const marked = screen.getAllByText('From the earlier text').map(e => e.closest('li')!.querySelector('strong')!.textContent);
    expect(marked).toEqual(['Part 1: Edited']);
  });
});
