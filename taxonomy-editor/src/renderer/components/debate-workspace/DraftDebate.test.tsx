// @vitest-environment jsdom
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3964: what the running screen and the debate page show, read from saved turns.

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DraftPart, DraftProblem, DraftTest } from '@lib/debate/draftTest/types';
import type { TranscriptEntry } from '@lib/debate/types';
import { DraftDebatePage } from './DraftDebate';
import { DraftRunning } from './DraftRunning';
import { draftSections, numberedProblems, runProgress } from './draftDebateModel';

const turn = (id: string, camp: string, round: number, content: string, position?: string, failed?: string) => ({
  id, timestamp: '', type: failed ? 'system' : 'statement', speaker: camp, content, taxonomy_refs: [],
  metadata: { draft: { part: 'P2', round, camp, ...(failed ? { failed } : { reply: { position, problems: [], notes: [] } }) } },
} as unknown as TranscriptEntry);

const part = (id: string, over: Partial<DraftPart> = {}): DraftPart => ({ id, title: `Title ${id}`, text: `Text of ${id}.`, after: '', state: 'done', entry_ids: [], ...over });
const problem = (id: string, entries: string[], over: Partial<DraftProblem> = {}): DraftProblem => ({ id, title: id, quote: 'Applicants will not see their score.', what: '', raised_by: ['safetyist'], entry_ids: entries, fixes: [], ...over });

const transcript = [
  turn('q1', 'accelerationist', 1, 'No objection to this part.', 'none'),
  turn('a1', 'accelerationist', 1, 'No objection to this part.', 'none'),
  turn('s1', 'safetyist', 1, 'I object to this part.\n\nOn "x": hidden.', 'objection'),
  turn('a2', 'accelerationist', 2, 'Accept: the change.'),
];
const draft: DraftTest = {
  agenda: ['P1', 'P2'],
  parts: [part('P1', { entry_ids: ['q1'] }), part('P2', { entry_ids: ['a1', 's1', 'a2'], problems: [problem('w', ['a1'], { from_wording: true }), problem('p', ['s1', 'a2'])] })],
};
const camps = [{ id: 'accelerationist', label: 'Accelerationist' }, { id: 'safetyist', label: 'Safetyist' }];
const label = (id: string) => camps.find(c => c.id === id)!.label;

afterEach(cleanup);

describe('draftDebateModel', () => {
  it('numbers objections only, and marks the turn that first raised each', () => {
    expect(numberedProblems(draft).map(n => [n.number, n.problem.id])).toEqual([[1, 'p']]);
    const [first, second] = draftSections(draft, transcript);
    expect(first.quiet).toBe(true);
    expect(second.quiet).toBe(false);
    expect(second.turns.map(t => t.raised.map(r => r.number))).toEqual([[], [1], []]);
  });

  it('says who has answered, and starts a new round when a reader is asked again', () => {
    const running: DraftTest = { ...draft, parts: [draft.parts[0], { ...draft.parts[1], state: 'running', entry_ids: ['a1', 's1'] }] };
    const sections = draftSections(running, transcript);
    expect(runProgress(running, sections, ['accelerationist', 'safetyist', 'skeptic'], 'skeptic')).toEqual({
      round: 1, status: { accelerationist: 'answered', safetyist: 'answered', skeptic: 'answering' }, section: { number: 2, at: 2, of: 2 },
    });
    expect(runProgress(running, sections, ['accelerationist', 'safetyist'], 'accelerationist')).toMatchObject({ round: 2, status: { safetyist: 'waiting' } });
  });
});

describe('DraftDebatePage', () => {
  const page = (onOpenProblem?: () => void) => render(
    <DraftDebatePage sections={draftSections(draft, transcript)} campLabel={label} readers={3} numbered onBack={() => {}} onOpenProblem={onOpenProblem} />,
  );

  it('shows each section by round, in section words, with the sentence beside the objection', () => {
    page();
    expect(screen.getByRole('heading', { name: 'What the three readers said about your draft' })).toBeTruthy();
    expect(screen.getByText('No reader objected, so there was no debate.')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Round 2 · they answer each other' })).toBeTruthy();
    expect(screen.getByText(/^I object to this section\./)).toBeTruthy();
    expect(screen.getByText('“Applicants will not see their score.”')).toBeTruthy();
    expect(screen.getByText('Became problem 1')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Open problem/ })).toBeNull();
  });

  it('opens the problem where the host can', () => {
    const open = vi.fn();
    page(open);
    fireEvent.click(screen.getByRole('button', { name: 'Open problem 1' }));
    expect(open).toHaveBeenCalledWith('P2', 'p');
  });
});

describe('DraftRunning', () => {
  it('shows a changed section\'s list as the old one before any reader has answered', () => {
    const changed = { ...draft.parts[0], text: 'New words.', debated_text: 'Old words.', problems: [{ id: 'p', title: 'The old problem', quote: 'Old words.', what: '', raised_by: [], entry_ids: [], fixes: [] }] };
    render(<DraftRunning draft={{ ...draft, parts: [changed] }} transcript={[]} camps={camps} asking="safetyist" activity={null} onStop={vi.fn()} />);
    expect(screen.getByRole('region', { name: 'Before your change, passage 1' }).textContent).toContain('The old problem');
  });

  it('shows none of the old turns or numbers for a section being tested again (t/3964#32)', () => {
    const changed = { ...draft.parts[0], text: 'New words.', debated_text: 'Old words.' };
    const view = render(<DraftRunning draft={{ ...draft, parts: [changed, draft.parts[1]] }} transcript={transcript} camps={camps} asking="safetyist" activity="Debating part P1" onStop={vi.fn()} />);
    const sections = [...view.container.querySelectorAll('.dd-debate section')];
    expect(sections[0].textContent).toContain('Waiting for the first answer.');
    expect(sections[0].querySelector('.dd-turn:not(.dd-quiet)')).toBeNull();
    expect(sections[0].textContent).not.toContain('Became problem');
  });

  it('promises no answer for a changed section the run is not on (t/3964#34)', () => {
    const changed = { ...draft.parts[0], text: 'New words.', debated_text: 'Old words.' };
    const other = { ...draft.parts[1], state: 'running' as const, entry_ids: ['a1'] };
    const view = render(<DraftRunning draft={{ ...draft, parts: [changed, other] }} transcript={transcript} camps={camps} asking="safetyist" activity={`Debating part ${other.id}`} onStop={vi.fn()} />);
    const [first] = [...view.container.querySelectorAll('.dd-debate section')];
    expect(first.textContent).toContain('Changed since the readers read it.');
    expect(first.textContent).not.toContain('Waiting for the first answer.');
    expect(first.querySelector('.dd-turn:not(.dd-quiet)')).toBeNull();
  });

  it('waits for the first answer on a section debated again with the same words (t/3964#37)', () => {
    const before = { text: 'Text of P1.', problems: [], result: { positions: {}, entry_ids: [] } };
    const again = { ...draft.parts[0], state: 'running' as const, entry_ids: [], debated_text: 'Text of P1.', earlier: [before] };
    const view = render(<DraftRunning draft={{ ...draft, parts: [again] }} transcript={transcript} camps={camps} asking="safetyist" activity={null} onStop={vi.fn()} />);
    expect(view.container.querySelector('.dd-debate section')!.textContent).toContain('Waiting for the first answer.');
  });

  it('says where the run is and who is answering, and can stop it', () => {
    const stop = vi.fn();
    const running: DraftTest = { ...draft, parts: [draft.parts[0], { ...draft.parts[1], state: 'running', entry_ids: ['a1'] }] };
    render(<DraftRunning draft={running} transcript={transcript} camps={camps} asking="safetyist" activity="Debating part P2" onStop={stop} />);
    expect(screen.getByText('Running now · section 2 of 2, round 1')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('The Safetyist is answering…');
    expect(screen.getByText('Has answered')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Stop the test' }));
    expect(stop).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Show my whole draft' }));
    expect(screen.getByText(/Text of P1\./)).toBeTruthy();
  });
});
