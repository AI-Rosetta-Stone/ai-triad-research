// @vitest-environment jsdom
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3991: "Read the debate": one section at a time, each step a card with Statement, Why and How.

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { addDraftCall, type DraftCallLog } from '@lib/debate/draftTest/callLog';
import type { DraftPart, DraftProblem, DraftTest } from '@lib/debate/draftTest/types';
import type { DraftCallRecord } from '@lib/debate/types/diagnostics';
import type { TranscriptEntry } from '@lib/debate/types';
import { renderWithTopic } from '../../topic/testing';
import { DraftDebatePage } from './DraftDebatePage';
import { OLD_TEST } from './DraftStepCard';
import { StatementTierPills } from './StatementTierPills';
import { draftSections } from './draftDebateModel';

const { scrolled } = vi.hoisted(() => ({ scrolled: vi.fn() }));
vi.mock('../../utils/scrollWithin', () => ({ scrollWithin: scrolled }));

const turn = (id: string, part: string, camp: string, round: number, content: string, position?: string, failed?: string) => ({
  id, timestamp: '', type: failed ? 'system' : 'statement', speaker: failed ? 'system' : camp, content, taxonomy_refs: [],
  metadata: { draft: { part, round, camp, ...(failed ? { failed } : { reply: { position, problems: [], notes: [] } }) } },
} as unknown as TranscriptEntry);

const problem = (id: string, entries: string[], over: Partial<DraftProblem> = {}): DraftProblem =>
  ({ id, title: id, quote: 'Applicants will not see their score.', what: '', raised_by: ['safetyist'], entry_ids: entries, fixes: [], ...over });
const part = (id: string, over: Partial<DraftPart> = {}): DraftPart =>
  ({ id, title: `Title ${id}`, text: 'Applicants will not see their score.', after: '', state: 'done', entry_ids: [], ...over });

const transcript = [
  turn('s1', 'P1', 'safetyist', 1, 'I object to this part.\n\n<b>hidden</b>', 'objection'),
  turn('f1', 'P1', 'skeptic', 1, 'skeptic gave no usable reply in round 1.', undefined, 'no quote'),
  turn('q2', 'P2', 'safetyist', 1, 'No objection to this part.', 'none'),
];
const draft: DraftTest = {
  agenda: ['P1', 'P2'],
  parts: [
    part('P1', {
      entry_ids: ['s1', 'f1'], sort: { safetyist: 'objection' }, sort_needs: { safetyist: 'show the score' },
      problems: [problem('p', ['s1']), problem('w', ['s1'], { from_wording: true })], checked_by: { model: 'm', same_family: false, dropped: { fix: 2 } },
    }),
    part('P2', { entry_ids: ['q2'] }),
  ],
};
const call = (over: Partial<DraftCallRecord>): DraftCallRecord =>
  ({ step: 'turn', part_id: 'P1', run: 0, round: 1, try: 1, model: 'model-a', started_at: '', ms: 1200, prompt: 'the prompt', ...over });
const log = [
  call({ camp: 'safetyist', answer: '<script>answer one</script>', unused: 'its quote was not in your draft' }),
  call({ camp: 'safetyist', try: 2, prompt: '**second** prompt', answer: 'answer two', entry_id: 's1', ms: 2000 }),
  call({ camp: 'skeptic', answer: 'nonsense', unused: 'not JSON' }),
  call({ camp: 'skeptic', try: 2, unused: 'the AI call failed (Error)' }),
  // An older run of the same section: not part of what is shown.
  call({ camp: 'safetyist', run: 7, prompt: 'an older run' }),
  call({ step: 'summary', round: undefined, prompt: 'list them', answer: 'listed' }),
].reduce<DraftCallLog>(addDraftCall, {});

const page = (over: Partial<Parameters<typeof DraftDebatePage>[0]> = {}) => renderWithTopic(
  <DraftDebatePage
    draft={draft} sections={draftSections(draft, transcript)} transcript={transcript} log={log}
    campLabel={id => id[0].toUpperCase() + id.slice(1)} company={() => 'Acme'} onBack={() => {}} {...over}
  />,
);
const card = (name: string) => within(screen.getByRole('article', { name }));
const view = (name: string, mode: RegExp) => fireEvent.click(card(name).getByRole('radio', { name: mode }));

afterEach(() => { cleanup(); scrolled.mockClear(); });

describe('DraftDebatePage', () => {
  it('opens with the sentence that became the problem in view, also a second one from the same answer', () => {
    const two: DraftTest = { ...draft, parts: [{ ...draft.parts[0], problems: [problem('p', ['s1']), problem('later', ['s1'])] }, draft.parts[1]] };
    page({ draft: two, sections: draftSections(two, transcript), startPartId: 'P1', startProblemId: 'later' });
    expect(scrolled).toHaveBeenCalledTimes(1);
    const [target, how] = scrolled.mock.calls[0] as [HTMLElement, { block: string }];
    expect(target.dataset.problem).toBe('later');
    expect(how).toEqual({ block: 'center' });
    cleanup();
    scrolled.mockClear();
    page();
    // With no problem to go to, the page opens at its top.
    expect(scrolled.mock.calls.map(c => c[1])).toEqual([{ block: 'start', behavior: 'auto' }]);
  });

  it('shows one section at a time, each reader’s answer in section words, and what the app did', () => {
    page();
    expect(screen.getByRole('heading', { name: 'Passage 1 of 2: Title P1' })).toBeTruthy();
    expect(card('Safetyist, Opening · Objects').getByText('<b>hidden</b>')).toBeTruthy();
    expect(screen.queryByText(/I object to this passage/)).toBeNull();
    expect(card('First look, Before the debate').getByText('The Safetyist objects: show the score')).toBeTruthy();
    expect(card('List of problems').getByText('1 problem listed from the critics’ objections.')).toBeTruthy();
    expect(card('Second check').getByText('A second model read the list and removed 2 items that the answers did not support.')).toBeTruthy();
    expect(screen.queryByRole('article', { name: 'The critics’ reasons' })).toBeNull();

    fireEvent.click(screen.getAllByRole('button', { name: 'Next passage' })[0]);
    expect(screen.getByRole('heading', { name: 'Passage 2 of 2: Title P2' })).toBeTruthy();
    expect(screen.getByText('The critic read this passage and had no objection.')).toBeTruthy();
    expect(screen.queryByRole('article', { name: 'First look, Before the debate' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Next passage' })).toBeNull();
  });

  it('shows in How the exact prompt and answer as plain text, and each unused try with its reason', () => {
    const { container } = page();
    view('Safetyist, Opening · Objects', /^How/);
    const how = card('Safetyist, Opening · Objects');
    expect(how.getByText('Model: model-a (Acme) · 2 tries · 3 seconds')).toBeTruthy();
    expect(how.getByText('**second** prompt')).toBeTruthy();
    expect(how.getByText('answer two')).toBeTruthy();
    expect(how.getByText(/its quote was not in your draft/)).toBeTruthy();
    expect(how.queryByText('the prompt')).toBeNull();
    fireEvent.click(how.getByRole('button', { name: 'Show its prompt and answer' }));
    expect(how.getByText('<script>answer one</script>')).toBeTruthy();
    expect(how.getByText('the prompt')).toBeTruthy();
    expect(container.querySelector('script, pre b, pre strong')).toBeNull();
    expect(how.queryByText('an older run')).toBeNull();
    // The other cards keep their own view.
    expect(card('Skeptic, Opening').queryByText(/Model:/)).toBeNull();
  });

  it('takes a reader with no usable answer from Statement to what it was asked', () => {
    page();
    const skeptic = card('Skeptic, Opening');
    expect(skeptic.getByText(/Gave no usable answer in 2 tries\./)).toBeTruthy();
    expect(skeptic.queryByRole('radio', { name: /^Why/ })).toBeNull();
    fireEvent.click(skeptic.getByRole('button', { name: 'See what it was asked and what it said' }));
    expect(skeptic.getByText('No answer came back.')).toBeTruthy();
    expect(skeptic.getByText(/the AI call failed \(Error\)/)).toBeTruthy();
  });

  it('sets every step at once, and keeps a step with no Why on Statement', () => {
    page();
    const every = within(screen.getByRole('group', { name: 'Every step' }));
    fireEvent.click(every.getByRole('radio', { name: /^Why/ }));
    expect(card('Safetyist, Opening · Objects').getByText('This answer cited none of the critic’s ideas.')).toBeTruthy();
    expect(card('List of problems').queryByRole('radio', { name: /^Why/ })).toBeNull();
    expect(card('List of problems').getByRole('radio', { name: 'Statement' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(every.getByRole('radio', { name: /^How/ }));
    expect(card('List of problems').getByText('list them')).toBeTruthy();
  });

  it('groups the ideas a turn cited, and names one that has left the taxonomy', () => {
    const cited = transcript.map(e => (e.id === 's1' ? { ...e, taxonomy_refs: [{ node_id: 'saf-desires-901' }, { node_id: 'saf-beliefs-901' }] } as unknown as TranscriptEntry : e));
    page({ transcript: cited, sections: draftSections(draft, cited) });
    view('Safetyist, Opening · Objects', /^Why \(2\)/);
    const why = card('Safetyist, Opening · Objects');
    expect(why.getAllByRole('region').map(r => r.getAttribute('aria-label'))).toEqual(['Beliefs', 'Desires']);
    expect(why.getByText('An idea no longer in the taxonomy (saf-beliefs-901).')).toBeTruthy();
    // D-382: the id reads as text, and the button beside it opens the idea's card.
    expect(why.getByText('saf-desires-901')).toBeTruthy();
    expect(why.getByRole('button', { name: /saf-desires-901/ }).getAttribute('aria-haspopup')).toBe('dialog');
  });

  it('says plainly that a test run before calls were saved has no prompts', () => {
    page({ log: {} });
    view('Safetyist, Opening · Objects', /^How/);
    expect(card('Safetyist, Opening · Objects').getByText(OLD_TEST)).toBeTruthy();
  });

  it('shows the whole section on request, and the way to the problem a turn raised', () => {
    const open = vi.fn();
    const { container } = page({ onOpenProblem: open });
    expect(container.querySelector('.ds-whole blockquote')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show the whole passage' }));
    expect(container.querySelector('.ds-whole blockquote')!.textContent).toBe('Applicants will not see their score.');
    fireEvent.click(screen.getByRole('button', { name: 'Open problem 1' }));
    expect(open).toHaveBeenCalledWith('P1', 'p');
  });
});

describe('DraftDebatePage, Design t/3991#8', () => {
  it('moves the app\u2019s opening line to the header, so the large first letter falls on the reader\u2019s words', () => {
    const long = 'On "x": the newest residents have no card yet, so the people this is meant to reach are turned away.';
    const said = transcript.map(e => (e.id === 's1' ? { ...e, content: `I would accept this part only on a condition.\n\n${long}` } : e));
    page({ transcript: said, sections: draftSections(draft, said) });
    const cap = card('Safetyist, Opening · Accepts on a condition').getByText(/the newest residents/).closest('.debate-statement-content')!;
    expect(cap.className).toContain('has-dropcap');
    expect(cap.textContent!.startsWith('On ')).toBe(true);
  });

  it('says once that no critic objected, with the prompt and answer in a fold and no cards', () => {
    page({ startPartId: 'P2' });
    expect(screen.getByText('The critic read this passage and had no objection.')).toBeTruthy();
    expect(screen.queryByRole('article', { name: /^Safetyist/ })).toBeNull();
    expect(screen.getByText('What the Safetyist was asked and what it said').closest('details')!.textContent).toContain(OLD_TEST);
  });

  it('names a lost answer and does not say all the critics had no objection', () => {
    const lost = [...transcript, turn('f2', 'P2', 'skeptic', 1, 'x', undefined, 'no quote')];
    const both: DraftTest = { ...draft, parts: [draft.parts[0], part('P2', { entry_ids: ['q2', 'f2'] })] };
    page({ draft: both, transcript: lost, sections: draftSections(both, lost), startPartId: 'P2' });
    expect(screen.getByText('The Safetyist read this passage and had no objection. The Skeptic’s answer could not be used.')).toBeTruthy();
  });

  it('opens on the first section with an objection when the author came from no problem', () => {
    const quietFirst: DraftTest = { ...draft, parts: [draft.parts[1], draft.parts[0]] };
    page({ draft: quietFirst, sections: draftSections(quietFirst, transcript) });
    expect(screen.getByRole('heading', { name: 'Passage 2 of 2: Title P1' })).toBeTruthy();
  });

  it('opens on the section the author came from', () => {
    page({ startPartId: 'P2' });
    expect(screen.getByRole('heading', { name: 'Passage 2 of 2: Title P2' })).toBeTruthy();
  });

  it('keeps an earlier debate of a section folded below, with its own calls', () => {
    const old = turn('o1', 'P1', 'safetyist', 1, 'I object to this part.\n\nOld words.', 'objection');
    const retested: DraftTest = { ...draft, parts: [{ ...draft.parts[0], run: 1, earlier: [{ text: 'The old text.', problems: [], result: { positions: {}, entry_ids: ['o1'] } }] }, draft.parts[1]] };
    const calls = [call({ camp: 'safetyist', run: 0, prompt: 'the old prompt', entry_id: 'o1' }), call({ camp: 'safetyist', run: 1, prompt: 'the new prompt', entry_id: 's1' })].reduce<DraftCallLog>(addDraftCall, {});
    page({ draft: retested, sections: draftSections(retested, [...transcript, old]), transcript: [...transcript, old], log: calls });
    expect(screen.queryByText('Old words.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Earlier debate of this passage' }));
    expect(screen.getByText('The old text.')).toBeTruthy();
    const before = within(screen.getByText('Old words.').closest('article')!);
    fireEvent.click(before.getByRole('radio', { name: /^How/ }));
    expect(before.getByText('the old prompt')).toBeTruthy();
    expect(before.queryByText('the new prompt')).toBeNull();
  });
});

describe('StatementTierPills', () => {
  it('keeps all three views for the normal debate, and moves by arrow among the views a card has', () => {
    const set = vi.fn();
    const pills = render(<StatementTierPills entry={{ id: 'e' }} activeTier="brief" setEntryDisplayTier={set} />);
    expect(pills.getAllByRole('radio').map(r => r.textContent)).toEqual(['Statement', 'Why', 'How']);
    cleanup();
    render(<StatementTierPills entry={{ id: 'e' }} activeTier="brief" setEntryDisplayTier={set} modes={['text', 'analysis']} />);
    expect(screen.getAllByRole('radio').map(r => r.textContent)).toEqual(['Statement', 'How']);
    fireEvent.keyDown(screen.getByRole('radio', { name: 'Statement' }), { key: 'ArrowRight' });
    expect(set).toHaveBeenLastCalledWith('e', 'reasoning');
  });
});

describe('DraftDebatePage, what may not be said (#9316 review)', () => {
  const withP2 = (over: Partial<DraftPart>, turns: TranscriptEntry[]) => {
    const both: DraftTest = { ...draft, parts: [draft.parts[0], part('P2', { entry_ids: turns.map(t => t.id), ...over })] };
    const all = [...transcript.slice(0, 2), ...turns];
    page({ draft: both, transcript: all, sections: draftSections(both, all), startPartId: 'P2' });
  };

  it('never calls a passage quiet when every answer was lost', () => {
    withP2({}, [turn('f3', 'P2', 'safetyist', 1, 'x', undefined, 'no quote'), turn('f4', 'P2', 'skeptic', 1, 'x', undefined, 'no quote')]);
    expect(screen.queryByText(/had no objection/)).toBeNull();
    expect(screen.getByRole('article', { name: 'Safetyist, Opening' })).toBeTruthy();
  });

  it('never calls an unfinished passage quiet', () => {
    withP2({ state: 'stopped' }, [turn('q2', 'P2', 'safetyist', 1, 'No objection to this part.', 'none')]);
    expect(screen.queryByText(/had no objection/)).toBeNull();
    expect(screen.getByRole('article', { name: /^Safetyist, Opening/ })).toBeTruthy();
  });

  it('says a passage was changed only when its words differ from what the critics read', () => {
    const line = 'You have changed this passage since the critics read it.';
    page();
    expect(screen.queryByText(line)).toBeNull();
    cleanup();
    const changed: DraftTest = { ...draft, parts: [{ ...draft.parts[0], debated_text: draft.parts[0].text, text: 'New words.' }, draft.parts[1]] };
    page({ draft: changed, sections: draftSections(changed, transcript) });
    expect(screen.getByText(line)).toBeTruthy();
  });

  it('lists earlier debates newest first', () => {
    const olds = [turn('o1', 'P1', 'safetyist', 1, 'First words.', 'objection'), turn('o2', 'P1', 'safetyist', 1, 'Second words.', 'objection')];
    const before = (text: string, id: string) => ({ text, problems: [], result: { positions: {}, entry_ids: [id] } });
    const twice: DraftTest = { ...draft, parts: [{ ...draft.parts[0], run: 2, earlier: [before('Oldest text.', 'o1'), before('Newer text.', 'o2')] }, draft.parts[1]] };
    const all = [...transcript, ...olds];
    const { container } = page({ draft: twice, transcript: all, sections: draftSections(twice, all) });
    fireEvent.click(screen.getByRole('button', { name: 'Earlier debate of this passage' }));
    expect([...container.querySelectorAll('.ds-then')].map(e => e.textContent)).toEqual(['Newer text.', 'Oldest text.']);
  });
});

describe('why a critic has no objection, in the debate (t/4024)', () => {
  const reason = 'It already says \u201cApplicants will not see their score.\u201d';
  const quiet = (camp: string, why_none?: string) => {
    const t = turn(`q-${camp}`, 'P2', camp, 1, `No objection from ${camp}.`, 'none');
    if (why_none) (t.metadata as unknown as { draft: { reply: Record<string, unknown> } }).draft.reply.why_none = why_none;
    return t;
  };
  const open = (entries: TranscriptEntry[]) => {
    const one: DraftTest = { agenda: ['P2'], parts: [part('P2', { entry_ids: entries.map(e => e.id) })] };
    return page({ draft: one, sections: draftSections(one, entries), transcript: entries }).container;
  };

  it('names each critic that gave a reason under the all-critics sentence', () => {
    const container = open([quiet('safetyist', reason), quiet('skeptic')]);
    const notes = [...container.querySelectorAll('p.ds-note')].filter(p => !p.closest('details')).map(p => p.textContent);
    expect(notes).toEqual(['All two critics read this passage and had no objection.', `Safetyist: ${reason}`]);
    expect(container.querySelector('p.ds-note .draft-words')).toBeTruthy();
  });

  it('adds no line or label when no reason was saved', () => {
    const container = open([quiet('safetyist'), quiet('skeptic', ' ')]);
    expect([...container.querySelectorAll('p.ds-note')].filter(p => !p.closest('details'))).toHaveLength(1);
    expect(container.querySelector('.ds-reason')).toBeNull();
  });

  it('shows no reason for a critic that objects, whatever it saved', () => {
    const objects = turn('s9', 'P2', 'skeptic', 1, 'I object to this part.', 'objection');
    (objects.metadata as unknown as { draft: { reply: Record<string, unknown> } }).draft.reply.why_none = reason;
    expect(open([objects, quiet('safetyist')]).querySelector('.ds-reason')).toBeNull();
  });

  it('puts the reason in the card, under its no-objection statement', () => {
    const entries = [turn('s9', 'P2', 'skeptic', 1, 'I object to this part.', 'objection'), quiet('safetyist', reason)];
    const container = open(entries);
    const lines = container.querySelectorAll('.ds-reason');
    expect(lines).toHaveLength(1);
    expect(lines[0].textContent).toBe(reason);
    expect(lines[0].previousElementSibling?.textContent).toContain('No objection from safetyist.');
  });
});
