// @vitest-environment jsdom
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3964: what the running screen shows, read from saved turns. The debate page has DraftDebatePage.test.tsx.

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DraftPart, DraftProblem, DraftTest } from '@lib/debate/draftTest/types';
import type { TranscriptEntry } from '@lib/debate/types';
import { DraftRunning } from './DraftRunning';
import { draftSections, numberedProblems, passageProgress } from './draftDebateModel';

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

  it('says where each passage has got to (t/4004)', () => {
    const words = (parts: DraftPart[], activity: string | null) => {
      const now = { ...draft, parts };
      return passageProgress(now, draftSections(now, transcript), activity).map(l => l.words);
    };
    const [first, second] = draft.parts;
    const waiting = { ...second, state: 'not_started' as const, entry_ids: [] };
    expect(words([first, waiting], null)).toEqual(['read, no objections', 'waiting']);
    const running = { ...second, state: 'running' as const, entry_ids: ['a1'] };
    expect(words([first, running], `Debating part ${second.id}`)[1]).toBe('the critics are reading');
    expect(words([first, second], `Listing the problems in part ${second.id}`)[1]).toBe('their objections are being collected');
    expect(words([first, second], null)[1]).toBe('done');
    expect(words([first, { ...second, state: 'stopped' }], null)[1]).toBe('stopped before the end');
    expect(words([first, { ...second, text: 'New.', debated_text: 'Old.' }], null)[1]).toBe('waiting');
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
    expect(first.textContent).toContain('Changed since the critics read it.');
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
    expect([...screen.getByRole('list', { name: 'Your passages' }).children].map(li => li.textContent)).toEqual(['Passage 1: read, no objections', 'Passage 2: the critics are reading']);
    expect(screen.getByText(/Opening another debate, going back to your debates or closing the app stops the test\./)).toBeTruthy();
    expect(document.body.textContent).not.toContain('minute');
    expect(screen.getByRole('status').textContent).toBe('The Safetyist is answering…');
    fireEvent.click(screen.getByRole('button', { name: 'Stop the test' }));
    expect(stop).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Show my whole draft' }));
    expect(screen.getByText(/Text of P1\./)).toBeTruthy();
  });
});

describe('the time a running test may take (t/4004)', () => {
  it('says it only when the engine gives a time', () => {
    const calls = { fewest: 3, most: 14, ceiling: 28 };
    render(<DraftRunning draft={draft} transcript={transcript} camps={camps} asking={null} activity={null} estimate={{ calls, seconds: { low: 50, high: 560 } }} onStop={vi.fn()} />);
    expect(screen.getByText(/^The passages not finished yet may take about 1 to 9 minutes\./)).toBeTruthy();
  });
});
