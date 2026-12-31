// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3797: the agenda.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import type { DraftPart, DraftTest } from '@lib/debate/draftTest/types';
import { agendaViewOf, firstReading, NOTHING_OPPOSES } from './draftAgendaModel';
import { DraftAgenda } from './DraftAgenda';

afterEach(cleanup);
const part = (id: string, over: Partial<DraftPart> = {}): DraftPart => ({ id, title: `Title ${id}`, text: id, after: '\n', state: 'not_started', entry_ids: [], ...over });
const DRAFT: DraftTest = {
  parts: [part('P1', { state: 'done', debated_text: 'older' }), part('P2', { sort: { a: 'objection', b: 'objection', c: 'condition' } }), part('P3', { sort: { a: 'none', b: 'none', c: 'none' } })],
  agenda: ['P2', 'P1'],
};
const CAMPS = [{ id: 'a', label: 'Ann' }, { id: 'b', label: 'Bo' }, { id: 'c', label: 'Cy' }];
const setup = (busy = false) => {
  const actions = { onSetAgenda: vi.fn(), onDebatePart: vi.fn(), onDebateAll: vi.fn(), onStop: vi.fn(), onShowProblems: vi.fn() };
  render(<DraftAgenda draft={DRAFT} camps={CAMPS} actions={actions} callsFor={ids => ({ fewest: 3 * ids.length, most: 11 * ids.length, ceiling: 22 * ids.length })} busy={busy} activity={null} />);
  return actions;
};

describe('first reading', () => {
  const read = (sort: DraftPart['sort']) => firstReading(part('P', { sort }), CAMPS);
  it('counts who opposes it as written, and reads a condition as opposition', () => {
    expect(read({ a: 'objection', b: 'condition', c: 'none' })).toEqual([
      'First reading, before any debate:', '2 of 3 viewpoints oppose it as written.', 'Ann opposes it.', 'Bo opposes it as written and asks for a change.',
    ]);
  });
  it('says one viewpoint opposes, and two oppose', () => {
    expect(read({ a: 'objection', b: 'none', c: 'none' })).toContain('1 of 3 viewpoints opposes it as written.');
    expect(read({ a: 'objection', b: 'objection', c: 'none' })).toContain('2 of 3 viewpoints oppose it as written.');
  });
  it('says what a condition needs when the sort saved it', () => {
    expect(firstReading(part('P', { sort: { a: 'condition' }, sort_needs: { a: 'time to check each refusal.' } }), CAMPS)).toContain('Ann opposes it as written. Needs: time to check each refusal.');
  });
  it('never says Done for a part whose text changed', () => {
    const changed = { agenda: ['P1'], parts: [part('P1', { state: 'done', text: 'new', debated_text: 'old', problems: [] })] };
    expect(agendaViewOf(changed, CAMPS).onAgenda[0].status).toBe('Text changed since debated · 0 problems in the earlier text');
  });
  it('never calls a part safe, and never reads a missing answer as no objection', () => {
    expect(read({ a: 'none', b: 'none', c: 'none' })).toEqual(['First reading, before any debate:', NOTHING_OPPOSES]);
    expect(read({ a: 'none', b: 'none' })).toEqual(['First reading, before any debate:', 'No answer from Cy.']);
    expect(firstReading(part('P'), CAMPS)).toEqual([]);
  });
  it('keeps a part the author took off apart, and runs only agenda parts', () => {
    const v = agendaViewOf(DRAFT, CAMPS);
    expect(v.takenOff.map(l => l.part.id)).toEqual(['P3']);
    expect(v.notStarted).toEqual(['P2']);
  });
});

describe('DraftAgenda', () => {
  it('shows the AI calls before each run', () => {
    const actions = setup();
    expect(screen.getByRole('button', { name: 'Run the 1 not started' }).nextElementSibling?.textContent).toBe('3 to 11 AI calls, at most 22');
    expect(screen.getAllByText('‘At most’ counts replies that have to be asked for again.')).toHaveLength(1);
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
    expect(screen.getByText(/^One run at a time/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Debate this part: Part 2' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Run the 1 not started' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('a reader who may not run the draft (t/3871)', () => {
  it('turns every run button off and says why, leaving the order editable', () => {
    render(<DraftAgenda draft={DRAFT} camps={CAMPS} actions={{ onSetAgenda: vi.fn(), onDebatePart: vi.fn(), onDebateAll: vi.fn(), onStop: vi.fn(), onShowProblems: vi.fn() }} callsFor={() => ({ fewest: 3, most: 11, ceiling: 22 })} busy={false} activity={null} runOff="Not on this plan." />);
    expect(screen.getByText('Not on this plan.')).toBeTruthy();
    const runs = screen.getAllByRole('button', { name: /^(Run the|Debate)/ });
    expect(runs.length).toBeGreaterThan(1);
    expect(runs.every(b => (b as HTMLButtonElement).disabled)).toBe(true);
    expect(screen.getAllByRole('button', { name: /^Take Part/ }).every(b => !(b as HTMLButtonElement).disabled)).toBe(true);
  });
});

describe('debate a finished part further (t/3874)', () => {
  const draft: DraftTest = { agenda: ['P1', 'P2'], parts: [part('P1', { state: 'done', debated_text: 'P1', problems: [] }), part('P2', { state: 'done', debated_text: 'P2', problems: [] })] };
  const actions = { onSetAgenda: vi.fn(), onDebatePart: vi.fn(), onDebateAll: vi.fn(), onStop: vi.fn(), onShowProblems: vi.fn() };
  const show = (runOff?: string) => {
    const onRun = vi.fn();
    render(<DraftAgenda draft={draft} camps={CAMPS} actions={actions} callsFor={() => ({ fewest: 9, most: 9, ceiling: 9 })} busy={false} activity={null} runOff={runOff}
      further={{ can: id => id === 'P1', calls: { fewest: 3, most: 11, ceiling: 22 }, onRun }} />);
    return onRun;
  };

  it('is offered only where something is open, with its own call count', () => {
    const onRun = show();
    expect(screen.getByText('3 to 11 AI calls, at most 22')).toBeTruthy();
    expect(screen.queryAllByRole('button', { name: /^Debate this further/ })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Debate this further: Part 1' }));
    expect(onRun).toHaveBeenCalledWith('P1');
    expect(actions.onDebatePart).not.toHaveBeenCalled();
  });

  it('is off for a reader who may not run the draft', () => {
    show('Not on this plan.');
    expect(screen.getByRole('button', { name: 'Debate this further: Part 1' })).toHaveProperty('disabled', true);
  });
});

describe('redoing only the list (t/3871)', () => {
  const offers = (over: Partial<DraftPart>) => {
    cleanup();
    const draft: DraftTest = { agenda: ['P1'], parts: [part('P1', { state: 'done', debated_text: 'P1', ...over })] };
    render(<DraftAgenda draft={draft} camps={CAMPS} actions={{ onSetAgenda: vi.fn(), onDebatePart: vi.fn(), onDebateAll: vi.fn(), onStop: vi.fn(), onShowProblems: vi.fn() }} callsFor={() => ({ fewest: 3, most: 11, ceiling: 22 })} busy={false} activity={null} />);
    return screen.queryByRole('button', { name: 'Redo the problem list: Part 1' }) !== null;
  };

  it('is not offered when the “cannot change” mark differs from when the part was debated: the store would debate it again', () => {
    expect(offers({})).toBe(true);
    expect(offers({ fixed: true, debated_fixed: true })).toBe(true);
    expect(offers({ fixed: true })).toBe(false);
    expect(offers({ debated_fixed: true })).toBe(false);
  });
});
