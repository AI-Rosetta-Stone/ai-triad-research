// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2586 (Design t/2586#2): the `Research plan` control on the Open question rows and the Next move cards: eligibility, the purpose line,
// the copy flow, Esc close with focus return, and rows that stay independent.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render as rtlRender, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { buildSynthesisView } from '@lib/debate/synthesisView';
import { buildOpenQuestionPlan, buildNextMovePlan } from '@lib/debate/researchPlans';

const { clipboardWriteText, openExternal, record } = vi.hoisted(() => ({ clipboardWriteText: vi.fn(), openExternal: vi.fn(), record: vi.fn() }));
vi.mock('@bridge', async (orig) => {
  const actual = await orig<typeof import('@bridge')>();
  return { ...actual, api: { ...actual.api, clipboardWriteText, openExternal } };
});
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));

import { SynthesisPanelView, PURPOSE_OPEN_QUESTION, PURPOSE_NEXT_MOVE } from './SynthesisPanel';
import { expandAllSections } from './expandAllSections.test-util';
import { PLAN_NOTICE, copiedLine } from './ResearchPlanBlock';
import { GEMINI_URL } from './researchPlan';

import { topicWrapper } from '../../topic/testing';
import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';   // t/2778: the synthesis view takes the topic's camps (condition 1)
// t/2778: the Why-tab hooks (whyGrounding) read useTopic(), so every render here runs inside a TopicProvider with the built-in AI context.
const render = ((ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) => rtlRender(ui, { ...options, wrapper: topicWrapper() })) as typeof rtlRender;

const CAMPS = ['accelerationist', 'safetyist', 'skeptic'];

/** The raw synthesis the panel reads: five typed disagreements (two empirical, one values, one definitional) plus one untyped one, and six open
 *  questions tied to them (or not): Q1 and Q2 empirical -> plans; Q3 values, Q4 definitional, Q5 untyped, Q6 unlinked -> notes, no buttons. */
function synthesis() {
  return {
    topic_resolution: { restated_question: 'Q?', where_it_landed: 'Landed.', what_would_resolve_it: 'Data.' },
    argument_map: [], areas_of_agreement: [],
    areas_of_disagreement: [
      { id: 'd-emp', point: 'Does mandatory auditing slow frontier model releases?', type: 'EMPIRICAL' },
      { id: 'd-emp2', point: 'Do audits change release timing?', type: 'EMPIRICAL' },
      { id: 'd-val', point: 'Should safety outrank speed of deployment?', type: 'VALUES' },
      { id: 'd-def', point: 'What counts as a frontier model?', type: 'DEFINITIONAL' },
      { id: 'd-raw', point: 'Who decides the threshold?', type: 'WEIRD' },
    ],
    preferences: [], cruxes: [],
    unresolved_questions: [
      { question: 'How large are audit costs for small labs?' },
      { question: 'Do audits change what gets released?' },
      { question: 'Should safety win?' },
      { question: 'What counts as frontier?' },
      { question: 'Who decides?' },
      { question: 'What happens next?' },
    ],
    unresolved_question_disagreement_ids: ['d-emp', 'd-emp2', 'd-val', 'd-def', 'd-raw', null],
    unresolved_question_themes: [],
  };
}

function mount(s = synthesis()) {
  const view = buildSynthesisView({ camps: BUILTIN_AI_CONTEXT, synthesis: s, debaters: CAMPS });
  render(<SynthesisPanelView debateId="d1" view={view} />);
  expandAllSections();
  return view;
}

const section = (key: string): HTMLElement => document.querySelector(`[data-syn-section="${key}"]`) as HTMLElement;
const planButtons = (key: string): HTMLButtonElement[] => within(section(key)).getAllByRole('button', { name: 'Research plan' });
const brief = (r: { kind: string; text?: string }): string => { expect(r.kind).toBe('brief'); return r.text as string; };

beforeEach(() => { clipboardWriteText.mockReset().mockResolvedValue(undefined); openExternal.mockReset().mockResolvedValue(undefined); record.mockClear(); });

describe('the Research plan control on Open question rows (t/2586)', () => {
  it('only a question tied to an empirical dispute has the button; the values, definitional, untyped and unlinked ones have none', () => {
    mount();
    expect(planButtons('open-questions')).toHaveLength(2);
    expect(screen.queryByText(/no plan is offered/i)).toBeNull();
  });

  it('the trigger toggles aria-expanded and aria-controls, and is described by the question text', () => {
    mount();
    const trigger = planButtons('open-questions')[0];
    const textEl = trigger.closest('li')!.querySelector('.syn-question-text') as HTMLElement;
    expect(trigger.getAttribute('aria-describedby')).toBe(textEl.id);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(trigger.getAttribute('aria-controls')).toBeNull();
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    const block = trigger.closest('li')!.querySelector('.rpl-block') as HTMLElement;
    expect(trigger.getAttribute('aria-controls')).toBe(block.id);
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('the block shows the purpose line above the notice', () => {
    mount();
    fireEvent.click(planButtons('open-questions')[0]);
    const block = planButtons('open-questions')[0].closest('li')!.querySelector('.rpl-block') as HTMLElement;
    expect(within(block).getByText(PURPOSE_OPEN_QUESTION)).toBeTruthy();
    const text = block.textContent ?? '';
    expect(text.indexOf('Research plan')).toBeLessThan(text.indexOf(PURPOSE_OPEN_QUESTION));
    expect(text.indexOf(PURPOSE_OPEN_QUESTION)).toBeLessThan(text.indexOf(PLAN_NOTICE));
  });

  it('Copy plan on an open question copies that question\'s plan text and says so', async () => {
    const view = mount();
    fireEvent.click(planButtons('open-questions')[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Copy plan' }));
    expect(await screen.findByRole('status')).toHaveTextContent(copiedLine(null));
    expect(clipboardWriteText).toHaveBeenCalledWith(brief(buildOpenQuestionPlan(view, view.openQuestions[0])));
    expect(openExternal).not.toHaveBeenCalled();
  });

  it('Copy and open Gemini on an open question copies first, then opens Gemini, and names it in the status line', async () => {
    const view = mount();
    fireEvent.click(planButtons('open-questions')[0]);
    fireEvent.click(screen.getByRole('button', { name: /Copy and open Gemini/ }));
    await waitFor(() => expect(openExternal).toHaveBeenCalledTimes(1));
    expect(clipboardWriteText).toHaveBeenCalledWith(brief(buildOpenQuestionPlan(view, view.openQuestions[0])));
    expect(openExternal).toHaveBeenCalledWith(GEMINI_URL);
    expect(screen.getByRole('status')).toHaveTextContent(copiedLine('Gemini'));
  });

  it('Escape closes the open block and returns focus to the trigger, from the trigger or from inside the block', () => {
    mount();
    const trigger = planButtons('open-questions')[0];
    fireEvent.click(trigger);
    expect(screen.getByText(PLAN_NOTICE)).toBeTruthy();
    fireEvent.keyDown(screen.getByRole('button', { name: 'Copy plan' }), { key: 'Escape' });
    expect(screen.queryByText(PLAN_NOTICE)).toBeNull();
    expect(document.activeElement).toBe(trigger);
    fireEvent.click(trigger);
    fireEvent.keyDown(trigger, { key: 'Escape' });
    expect(screen.queryByText(PLAN_NOTICE)).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('rows are independent: opening one question\'s block does not close another\'s', () => {
    mount();
    const [first, second] = planButtons('open-questions');
    fireEvent.click(first);
    fireEvent.click(second);
    expect(screen.getAllByText(PLAN_NOTICE)).toHaveLength(2);
  });
});

describe('the Research plan control on Next move cards (t/2586)', () => {
  const card = (title: string): HTMLElement =>
    (Array.from(section('next-moves').querySelectorAll('.syn-move')).find(el => el.querySelector('.syn-move-title')?.textContent === title) as HTMLElement);

  it('each next move card has the button, with the move\'s purpose line; opening one does not close another\'s', () => {
    mount();
    expect(planButtons('next-moves')).toHaveLength(3);
    const tradeoff = card('Name the trade-off').querySelector('button.syn-plan') as HTMLButtonElement;
    fireEvent.click(tradeoff);
    fireEvent.click(planButtons('next-moves').find(b => b !== tradeoff)!);
    expect(screen.getAllByText(PLAN_NOTICE)).toHaveLength(2);
    expect(within(card('Name the trade-off')).getByText(PURPOSE_NEXT_MOVE)).toBeTruthy();
  });

  it('Copy plan on the values move copies that move\'s plan, which differs from the empirical one', async () => {
    const view = mount();
    const valuesMove = view.nextMoves.find(m => m.kind === 'values')!;
    const empiricalMove = view.nextMoves.find(m => m.kind === 'empirical')!;
    expect(valuesMove.kind).toBe('values');
    expect(empiricalMove.kind).toBe('empirical');
    expect(brief(buildNextMovePlan(view, valuesMove))).not.toBe(brief(buildNextMovePlan(view, empiricalMove)));
    const trigger = card('Name the trade-off').querySelector('button.syn-plan') as HTMLButtonElement;
    fireEvent.click(trigger);
    fireEvent.click(within(card('Name the trade-off')).getByRole('button', { name: 'Copy plan' }));
    expect(await screen.findByRole('status')).toHaveTextContent(copiedLine(null));
    expect(clipboardWriteText).toHaveBeenCalledWith(brief(buildNextMovePlan(view, valuesMove)));
  });

  it('Escape closes the open block and returns focus to the trigger', () => {
    mount();
    const trigger = planButtons('next-moves')[0];
    fireEvent.click(trigger);
    expect(screen.getByText(PLAN_NOTICE)).toBeTruthy();
    fireEvent.keyDown(trigger, { key: 'Escape' });
    expect(screen.queryByText(PLAN_NOTICE)).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('the trigger is described by the move title', () => {
    mount();
    const trigger = planButtons('next-moves')[0];
    const title = trigger.closest('.syn-move')!.querySelector('.syn-move-title') as HTMLElement;
    expect(trigger.getAttribute('aria-describedby')).toBe(title.id);
  });
});
