// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1783 (Design docs/ux/glossary-also-add-rejected-warning.md §2, §3, §5, §6): the inline warning step.
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RejectedWarning } from './RejectedWarning';

const match = (n: number) => ({ entityId: `ent-90${n}`, name: `Smith ${n}`, surface: 'Smith', matched: `Smith ${n}`, reason: 'a bare surname', rejectedAt: '2026-12-09' });

describe('RejectedWarning', () => {
  it('one match: heading with focus, name and id, the day and reason, the advice, and the two buttons; no role=alert', () => {
    render(<RejectedWarning matches={[match(1)]} onBack={() => {}} onAddAnyway={() => {}} />);
    const heading = screen.getByRole('heading', { name: /A rejected entity has this name/ });
    expect(heading).toHaveFocus();
    expect(screen.getByRole('group', { name: /A rejected entity has this name/ })).toBeTruthy();
    expect(screen.getByText('Smith 1')).toBeTruthy();
    expect(screen.getByText(/ent-901/)).toBeTruthy();
    expect(screen.getByText('Rejected 9 Dec 2026: a bare surname.')).toBeTruthy();
    expect(screen.getByText(/You can still add it\./)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: /Show all/ })).toBeNull();
  });
  it('the buttons call back: Back to the editor and Add anyway', async () => {
    const onBack = vi.fn(), onAddAnyway = vi.fn();
    render(<RejectedWarning matches={[match(1)]} onBack={onBack} onAddAnyway={onAddAnyway} />);
    await userEvent.click(screen.getByRole('button', { name: 'Back to the editor' }));
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(onAddAnyway).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Add anyway' }));
    expect(onAddAnyway).toHaveBeenCalledTimes(1);
  });
  it('four matches: the first three and Show all 4, which lists the rest in place', async () => {
    render(<RejectedWarning matches={[1, 2, 3, 4].map(match)} onBack={() => {}} onAddAnyway={() => {}} />);
    expect(screen.getByRole('heading', { name: '⚠ 4 rejected entities match this name' })).toBeTruthy();
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
    await userEvent.click(screen.getByRole('button', { name: 'Show all 4' }));
    expect(screen.getAllByRole('listitem')).toHaveLength(4);
    expect(screen.queryByRole('button', { name: /Show all/ })).toBeNull();
  });
  it('an alias hit shows the Matched line with the alias wording; a name hit shows none', () => {
    const { unmount } = render(<RejectedWarning matches={[{ entityId: 'ent-907', name: 'Protocol 7', surface: 'HP-7', matched: 'HP-7', reason: 'wrong type', rejectedAt: '2026-12-09' }]} onBack={() => {}} onAddAnyway={() => {}} />);
    expect(screen.getByText('Matched your term “HP-7” (an alias of Protocol 7).')).toBeTruthy();
    unmount();
    render(<RejectedWarning matches={[match(1)]} onBack={() => {}} onAddAnyway={() => {}} />);
    expect(screen.queryByText(/Matched your term/)).toBeNull();
  });
  it('Back to the editor is the filled default button and Add anyway is not', () => {
    render(<RejectedWarning matches={[match(1)]} onBack={() => {}} onAddAnyway={() => {}} />);
    expect(screen.getByRole('button', { name: 'Back to the editor' }).className).toContain('btn-primary');
    expect(screen.getByRole('button', { name: 'Add anyway' }).className).not.toContain('btn-primary');
  });
});
