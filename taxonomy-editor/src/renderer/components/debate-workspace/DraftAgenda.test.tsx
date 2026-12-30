// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3797: the agenda.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import type { DraftPart, DraftTest } from '@lib/debate/draftTest/types';
import { agendaViewOf, firstReading } from './draftAgendaModel';
import { DraftAgenda } from './DraftAgenda';

afterEach(cleanup);
const part = (id: string, over: Partial<DraftPart> = {}): DraftPart => ({ id, title: `Title ${id}`, text: id, after: '\n', state: 'not_started', entry_ids: [], ...over });
const DRAFT: DraftTest = {
  parts: [part('P1', { state: 'done', debated_text: 'older' }), part('P2', { sort: { a: 'objection', b: 'objection', c: 'condition' } }), part('P3', { sort: { a: 'none', b: 'none', c: 'none' } })],
  agenda: ['P2', 'P1'],
};
const setup = (busy = false) => {
  const actions = { onSetAgenda: vi.fn(), onDebatePart: vi.fn(), onDebateAll: vi.fn(), onStop: vi.fn(), onShowProblems: vi.fn() };
  render(<DraftAgenda draft={DRAFT} actions={actions} callsFor={ids => ids.length * 12} busy={busy} activity={null} />);
  return actions;
};

describe('first reading', () => {
  it('counts objections and conditions, and never calls a part safe', () => {
    expect(firstReading(DRAFT.parts[1])).toBe('First reading, before any debate: 2 viewpoints object, 1 asks a condition.');
    expect(firstReading(DRAFT.parts[2])).toBe('First reading, before any debate: no objection raised yet. That does not show the part is safe.');
    expect(firstReading(part('P9'))).toBeNull();
  });
  it('keeps a part the author took off apart, and runs only agenda parts', () => {
    const v = agendaViewOf(DRAFT);
    expect(v.takenOff.map(l => l.part.id)).toEqual(['P3']);
    expect(v.notStarted).toEqual(['P2']);
  });
});

describe('DraftAgenda', () => {
  it('shows the AI calls before each run', () => {
    const actions = setup();
    expect(screen.getByRole('button', { name: 'Run the 1 not started' }).nextElementSibling?.textContent).toBe('12 AI calls');
    fireEvent.click(screen.getByRole('button', { name: 'Debate again: Part 1' }));
    expect(actions.onDebatePart).toHaveBeenCalledWith('P1');
  });
  it('reorders, takes off and adds back without dragging', () => {
    const actions = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Move Part 2 down' }));
    expect(actions.onSetAgenda).toHaveBeenLastCalledWith(['P1', 'P2']);
    fireEvent.click(screen.getByRole('button', { name: 'Take Part 2 off the agenda' }));
    expect(actions.onSetAgenda).toHaveBeenLastCalledWith(['P1']);
    fireEvent.click(screen.getByRole('button', { name: 'Add Part 3 to the agenda' }));
    expect(actions.onSetAgenda).toHaveBeenLastCalledWith(['P2', 'P1', 'P3']);
  });
  it('starts no second run while one is going', () => {
    setup(true);
    expect((screen.getByRole('button', { name: 'Debate this part: Part 2' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Run the 1 not started' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
