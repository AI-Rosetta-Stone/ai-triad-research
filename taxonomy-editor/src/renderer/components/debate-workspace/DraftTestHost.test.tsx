// @vitest-environment jsdom
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { estimateCost } from '@lib/ai-client/registry';
import { draftEstimate } from '@lib/debate/draftTest/estimate';
import { draftCheckModel } from '@lib/debate/draftTest/host';
import type { DraftPart, DraftTest } from '@lib/debate/draftTest/types';
import type { DebateSession } from '@lib/debate/types';
import { useDebateStore } from '../../hooks/useDebateStore';
import { getModelRegistry } from '../../hooks/useDebateStore/shared/modelConfig';
import { registerRun } from '../../navigation/runningSignal';
import { renderWithTopic } from '../../topic/testing';
import { OWN_GOOGLE_KEY_NOTE } from '../debate/draftRecipients';
import { costLine } from './draftEstimateWords';
import { DraftTestHost } from './DraftTestHost';
import { MISSING_PART, STALE_PART, UNCHECKED_PART } from './draftProblemsModel';

vi.mock('@lib/debate/draftTest/further', async original => ({ ...await original<object>(), canDebateFurther: () => true }));

const part = (over: Partial<DraftPart> = {}): DraftPart => ({ id: 'P1', title: 'Appeals', text: 'A person has 30 days to appeal.', after: '', state: 'not_started', entry_ids: [], ...over });
const draftOf = (p: DraftPart, over: Partial<DraftTest> = {}): DraftTest => ({ agenda: ['P1'], parts: [p], ai_companies: { run: 'gemini' }, ...over });
const debate = { id: 'd1', title: 'My draft', active_povers: ['accelerationist', 'safetyist', 'skeptic'], transcript: [] } as unknown as DebateSession;

const spies = () => {
  const s = { lookAtDraft: vi.fn(async () => []), debateDraftPart: vi.fn(async () => {}), debateDraftAgenda: vi.fn(async () => {}), debateDraftFurther: vi.fn(async () => {}), closeDebate: vi.fn() };
  useDebateStore.setState(s);
  return s;
};

afterEach(() => { cleanup(); useDebateStore.setState({ debateError: null, debateActivity: null }); });

describe('DraftTestHost', () => {
  it('starts at the start screen, names the company, and asks no AI until Start', () => {
    const s = spies();
    renderWithTopic(<DraftTestHost debate={debate} draft={draftOf(part())} />);
    expect(screen.getByText('Starting sends your draft to Google Gemini, under its terms.')).toBeTruthy();
    expect(s.debateDraftAgenda).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Start the test/ }));
    expect(s.debateDraftAgenda).toHaveBeenCalledTimes(1);
    expect(s.lookAtDraft).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Test the other passage' })).toBeTruthy();
  });

  // t/4017: only Claude stores the draft and charges less to re-read it, so only its estimate may count that.
  it.each([['claude-sonnet-5-6', 'claude', true], ['gemini-3.8-flash', 'gemini', false]] as const)('quotes the cost for %s by what its company charges', (model, company, stores) => {
    spies();
    useDebateStore.setState({ debateModel: model });
    const draft = draftOf(part({ text: 'A person has 30 days to appeal. '.repeat(200) }), { ai_companies: { run: company } });
    const registry = getModelRegistry();
    const line = (storing: boolean) => costLine(draftEstimate(draft, ['P1'], {
      debaters: 3, model, stores: storing, price: (id, usage) => estimateCost(registry, id, usage),
      checkModel: draftCheckModel({ model, backend: company }, undefined, registry)?.model ?? model,
    }));
    expect(line(true)).not.toBe(line(false));
    renderWithTopic(<DraftTestHost debate={debate} draft={draft} />);
    expect(document.body.textContent).toContain(line(stores));
    useDebateStore.setState({ debateModel: null });
  });

  it('calls a local model the author’s own Ollama server', () => {
    spies();
    renderWithTopic(<DraftTestHost debate={debate} draft={draftOf(part(), { ai_companies: { run: 'ollama' } })} />);
    expect(screen.getByText('Starting sends your draft to your Ollama server.')).toBeTruthy();
  });

  it('opens on the results once something was read, and going back there never says nothing was sent', () => {
    const s = spies();
    renderWithTopic(<DraftTestHost debate={debate} draft={draftOf(part({ sort: {} }))} />);
    expect(screen.getByRole('button', { name: 'Test the other passage' })).toBeTruthy();
    cleanup();
    renderWithTopic(<DraftTestHost debate={debate} draft={draftOf(part({ state: 'stopped' }))} />);
    expect(screen.queryByRole('button', { name: /Start the test/ })).toBeNull();
    expect(s.lookAtDraft).not.toHaveBeenCalled();
  });

  it('shows why a run stopped', () => {
    spies();
    useDebateStore.setState({ debateError: 'The company you chose is not available.' });
    renderWithTopic(<DraftTestHost debate={debate} draft={draftOf(part({ sort: {} }))} />);
    expect(screen.getByRole('alert').textContent).toBe('The company you chose is not available.');
  });
});

describe('DraftTestHost wiring (t/3871, #9235 review)', () => {
  const problem = { id: 'x', title: 'T', what: 'w', quote: 'q', raised_by: [], entry_ids: [], fixes: [] };
  const done = (over: Partial<DraftPart> = {}) => part({ state: 'done', debated_text: 'A person has 30 days to appeal.', problems: [problem], checked_by: 'gemini', ...over });
  const off = (name: RegExp) => expect(screen.getByRole('button', { name })).toHaveProperty('disabled', true);

  it('takes the reason a draft may not run to the check of the parts, with no note about a company’s terms (t/4032)', () => {
    spies();
    renderWithTopic(<DraftTestHost debate={debate} draft={draftOf(part())} runOff="Not on this plan." />);
    expect(screen.getByText('Not on this plan.')).toBeTruthy();
    off(/Start the test/);
    expect(screen.queryByText(OWN_GOOGLE_KEY_NOTE)).toBeNull();
  });

  it('takes it to the unfinished test’s run button, with the reason', () => {
    spies();
    renderWithTopic(<DraftTestHost debate={debate} draft={draftOf(part({ sort: {} }))} runOff="Not on this plan." />);
    expect(screen.getByText('Not on this plan.')).toBeTruthy();
    off(/^Test the other passage/);
  });

  it('takes it to the agenda’s run buttons', () => {
    spies();
    renderWithTopic(<DraftTestHost debate={debate} draft={draftOf(part({ sort: {} }))} runOff="Not on this plan." />);
    fireEvent.click(screen.getByRole('button', { name: 'Agenda, table and export' }));
    expect(screen.getByText('Not on this plan.')).toBeTruthy();
    off(/^Debate this part/);
    off(/^Run the 1 not started/);
  });

  it('opens a problem from the turn that raised it', () => {
    spies();
    const said = { id: 'e1', content: 'I object to this part.', taxonomy_refs: [], metadata: { draft: { part: 'P1', round: 1, camp: 'skeptic', reply: { position: 'objection' } } } };
    const draft = draftOf(done({ entry_ids: ['e1'], problems: [{ ...problem, raised_by: ['skeptic'], entry_ids: ['e1'] }] }));
    renderWithTopic(<DraftTestHost debate={{ ...debate, transcript: [said] } as unknown as DebateSession} draft={draft} />);
    fireEvent.click(screen.getByRole('button', { name: 'How the critics got there' }));
    fireEvent.click(screen.getByRole('button', { name: 'Open problem 1' }));
    expect(screen.getByRole('heading', { name: 'T' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Keep my wording' })).toBeTruthy();
  });

  it('debates a finished part further, not again from the start', () => {
    const s = spies();
    renderWithTopic(<DraftTestHost debate={debate} draft={draftOf(done())} />);
    // t/3964: a finished draft opens on what the readers raised; the agenda is a click away.
    expect(screen.getByRole('heading', { name: '1 problem to look at' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Agenda, table and export' }));
    fireEvent.click(screen.getByRole('button', { name: 'Debate this further: Part 1' }));
    expect(s.debateDraftFurther).toHaveBeenCalledWith('P1');
    expect(s.debateDraftPart).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Back to what the critics raised' }));
    expect(screen.getByRole('heading', { name: '1 problem to look at' })).toBeTruthy();
  });

  it.each([
    ['missing', { problems: undefined }, MISSING_PART, 'Part 1: no problem list.'],
    ['out of date and unchecked', { list_stale: true, checked_by: undefined }, STALE_PART, 'Part 1: list is from before the latest debate.'],
    ['unchecked', { checked_by: undefined }, UNCHECKED_PART, 'Part 1: not double-checked by a second AI.'],
  ])('a list that is %s is said so, and redone without debating again', (_, over, onPart, listed) => {
    const s = spies();
    renderWithTopic(<DraftTestHost debate={debate} draft={draftOf(done(over as Partial<DraftPart>))} />);
    expect(screen.getByText(onPart).className).toContain('dp-warning');
    expect(screen.getByText(listed).className).toContain('dp-warning');
    expect(screen.queryByText('No problem listed.')).toBeNull();
    expect(screen.queryByText(/0 problems/)).toBeNull();
    expect(screen.getByText('This doesn’t run the debate again.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Redo the problem list: Part 1' }));
    expect(s.debateDraftPart).toHaveBeenCalledWith('P1');
    expect(s.debateDraftFurther).not.toHaveBeenCalled();
  });

  it('shows a part whose list is being written as running, not as having none', () => {
    spies();
    useDebateStore.setState({ debateActivity: 'Listing the problems in part P1' });
    const settle = registerRun('debate', 'd1', 'My draft');
    renderWithTopic(<DraftTestHost debate={debate} draft={draftOf(done({ problems: undefined }))} />);
    expect(screen.queryByText(MISSING_PART)).toBeNull();
    expect(screen.getByRole('list', { name: 'Your passages' }).textContent).toBe('Passage 1: their objections are being collected');
    settle('done');
  });
});

describe('DraftTestHost and the debate page (#9316 review)', () => {
  const problem = { id: 'x', title: 'T', what: 'w', quote: 'q', raised_by: ['skeptic'], entry_ids: [], fixes: [] };
  const said = (id: string, section: string) => ({ id, type: 'statement', speaker: 'skeptic', content: 'I object to this part.', taxonomy_refs: [], metadata: { draft: { part: section, round: 1, camp: 'skeptic', reply: { position: 'objection' } } } });
  const section = (id: string, entry: string) => part({ id, state: 'done', debated_text: 'A person has 30 days to appeal.', checked_by: 'gemini' as never, entry_ids: [entry], problems: [{ ...problem, id: `x${id}`, title: `T ${id}`, entry_ids: [entry] }] });
  const two: DraftTest = { agenda: ['P1', 'P2'], parts: [section('P1', 'e1'), section('P2', 'e2')], ai_companies: { run: 'gemini' } };
  const transcript = [said('e1', 'P1'), said('e2', 'P2')];

  it('goes back to the passage of the problem the author was on, not the first', () => {
    spies();
    renderWithTopic(<DraftTestHost debate={{ ...debate, transcript } as unknown as DebateSession} draft={two} />);
    fireEvent.click(screen.getByRole('button', { name: 'How the critics got there' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next passage' }));
    fireEvent.click(screen.getByRole('button', { name: /^Open problem/ }));
    expect(screen.getByRole('heading', { name: 'T P2' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'How the critics got there' }));
    expect(screen.getByRole('heading', { name: /^Passage 2 of 2/ })).toBeTruthy();
  });

  it('calls a local model\u2019s company the author\u2019s own Ollama server', () => {
    spies();
    const model = 'ollama-gemma4-e4b-it-q4-k-m';
    const diagnostics = { draft_calls: [{ step: 'turn', part_id: 'P1', run: 0, round: 1, camp: 'skeptic', try: 1, model, started_at: '', ms: 1000, prompt: [0], entry_id: 'e1' }], draft_prompt_blocks: ['p'] };
    renderWithTopic(<DraftTestHost debate={{ ...debate, transcript, diagnostics } as unknown as DebateSession} draft={two} />);
    fireEvent.click(screen.getByRole('button', { name: 'How the critics got there' }));
    fireEvent.click(within(screen.getByRole('article', { name: /^Skeptic/ })).getByRole('radio', { name: /^How/ }));
    expect(screen.getByText(new RegExp(`${model} \\(your Ollama server\\)`))).toBeTruthy();
  });
});
