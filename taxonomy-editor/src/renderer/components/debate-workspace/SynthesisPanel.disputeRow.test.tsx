// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1679, amended by t/1806 (docs/ux/debate-dispute-card-round2.md): the D line is a sentence in BDI terms with the question below; in an open row the verdict is on the winning
// camp's plain badge with its reason line under it, always visible; a collapsed, Unresolved or No-verdict row keeps the header chip.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render as rtlRender, screen, fireEvent, within } from '@testing-library/react';
import { SynthesisPanelView, type PanelFind } from './SynthesisPanel';
import { expandAllSections } from './expandAllSections.test-util';
import { buildSynthesisView } from '@lib/debate/synthesisView';
import { synthesisFindOffsets } from './synthesisFind';
import { reasonBody, strongerLine } from './disputeReasonText';

const CAMPS = ['accelerationist', 'safetyist', 'skeptic'];
const synthesis = (over: Record<string, unknown> = {}) => ({
  topic_resolution: { restated_question: 'Q?', where_it_landed: 'Landed.', what_would_resolve_it: 'Data.' },
  argument_map: [{ claim_id: 'C1', claimant: 'safetyist' }, { claim_id: 'C2', claimant: 'skeptic' }],
  areas_of_agreement: [{ point: 'agree one', povers: ['skeptic'] }],
  areas_of_disagreement: [
    { point: 'Won row?', type: 'VALUES', bdi_layer: 'desire', positions: [{ pover: 'safetyist', stance: 'Safe stance.' }, { pover: 'skeptic', stance: 'Skep stance.' }] },
    { point: 'Unresolved row?', type: 'EMPIRICAL', positions: [{ pover: 'safetyist', stance: 'A.' }] },
    { point: 'No verdict row?', type: 'EMPIRICAL', positions: [{ pover: 'skeptic', stance: 'B.' }] },
    { point: 'No reason row?', type: 'EMPIRICAL', positions: [{ pover: 'skeptic', stance: 'C.' }] },
    { point: 'Camp without a position?', type: 'EMPIRICAL', positions: [{ pover: 'skeptic', stance: 'D.' }] },
  ],
  preferences: [
    { conflict: 'Won row?', prevails: 'C1', criterion: 'logical_validity', rationale: 'r' },
    { conflict: 'Unresolved row?', prevails: 'neither', criterion: 'empirical_evidence', rationale: 'r' },
    { conflict: 'No reason row?', prevails: 'C2', rationale: 'r' },
    { conflict: 'Camp without a position?', prevails: 'C1', criterion: 'empirical_evidence', rationale: 'r' },
  ],
  cruxes: [], unresolved_questions: [],
  ...over,
});
const mount = (props: Partial<React.ComponentProps<typeof SynthesisPanelView>> = {}, s = synthesis()) => {
  const r = render(<SynthesisPanelView debateId="d1" view={buildSynthesisView({ camps: BUILTIN_AI_CONTEXT, synthesis: s, debaters: CAMPS })} {...props} />);
  expandAllSections();
  return r;
};
const row = (q: string) => screen.getByRole('heading', { name: new RegExp(q) }).closest('article') as HTMLElement;
const openRow = (q: string) => { const r = row(q); if (!r.hasAttribute('data-open')) fireEvent.click(within(r).getAllByRole('button')[0]); return row(q); };
const setNarrow = (narrow: boolean) => { window.matchMedia = vi.fn().mockImplementation((q: string) => ({ matches: narrow && q.includes('639'), addEventListener: vi.fn(), removeEventListener: vi.fn() })) as never; };

beforeEach(() => { localStorage.clear(); setNarrow(false); });

describe('reason text', () => {
  it('drops the subject and prefix', () => {
    expect(reasonBody("Why: the Safetyist's argument had fewer logical gaps.")).toBe('Its argument had fewer logical gaps.');
    expect(reasonBody('Why: some unlisted criterion')).toBe('some unlisted criterion');
  });
  it('the line under the winning badge: Stronger: its argument ...; an unlisted criterion reads Stronger: {code}.', () => {
    expect(strongerLine("Why: the Safetyist's argument had fewer logical gaps.")).toBe('Stronger: its argument had fewer logical gaps.');
    expect(strongerLine('Why: some unlisted criterion')).toBe('Stronger: some unlisted criterion.');
  });
});

describe('the quiet kind line under the question (t/2597, spec section 5; was the t/1806 sentence)', () => {
  const sentence = (q: string) => row(q).querySelector('.syn-dispute-kind')?.textContent;
  it('desire: `Desires: a question about what matters more`; no sentence, no resolution words, no Values chip', () => {
    mount();
    const r = row('Won row\\?');
    expect(sentence('Won row\\?')).toBe('Desires: a question about what matters more');
    expect(r.querySelector('.syn-dispute-sentence')).toBeNull();
    expect(r.textContent).not.toMatch(/resolved via|A dispute about/);
    expect(r.querySelector('.syn-type-chip')).toBeNull();
    expect(r.querySelector('.syn-about-inline')).toBeNull();
    expect(r.querySelector('.syn-dispute-qual')).toBeNull();
  });
  it('the question is its own element, then the kind line, in the heading but outside the caret button (t/1823 delegated toggle)', () => {
    mount();
    const heading = row('Won row\\?').querySelector('.syn-dispute-q') as HTMLElement;
    const kids = [...heading.children].map(c => c.className);
    expect(kids[0]).toBe('syn-dispute-toggle');
    expect(kids.indexOf('syn-dispute-text')).toBeGreaterThan(0);
    expect(kids.indexOf('syn-dispute-kind')).toBe(kids.indexOf('syn-dispute-text') + 1);
    expect(heading.querySelector('.syn-dispute-toggle .syn-dispute-text, .syn-dispute-toggle .syn-dispute-kind')).toBeNull();
  });
  it('belief by type (no layer), intention by layer, definitional by type', () => {
    mount({}, synthesis({
      areas_of_disagreement: [
        { point: 'Belief by type?', type: 'EMPIRICAL', positions: [] },
        { point: 'Intention by layer?', type: 'VALUES', bdi_layer: 'intention', positions: [] },
        { point: 'Definition by type?', type: 'DEFINITIONAL', positions: [] },
      ],
      preferences: [],
    }));
    expect(sentence('Belief by type\\?')).toBe('Beliefs: a question about what is true');
    expect(sentence('Intention by layer\\?')).toBe('Intentions: a question about what the plan should be');
    expect(sentence('Definition by type\\?')).toBe('Terms: a question about what a word means');
  });
  it('a card with no layer and no known type has no sentence: the id and the question, as before', () => {
    mount({}, synthesis({ areas_of_disagreement: [{ point: 'Neither?', positions: [] }], preferences: [] }));
    expect(row('Neither\\?').querySelector('.syn-dispute-kind')).toBeNull();
    expect(row('Neither\\?').querySelector('.syn-dispute-text')?.textContent).toBe('Neither?');
  });
});

describe('the verdict (section 3)', () => {
  it('open row with a camp verdict: no header chip; exactly one plain badge says Stronger, no caret, no button', () => {
    mount();
    const r = openRow('Won row\\?');
    expect(r.querySelector('.syn-verdict-chip')).toBeNull();
    const pills = r.querySelectorAll('.syn-stronger-pill');
    expect(pills).toHaveLength(1);
    expect(pills[0].textContent).toBe('Safetyist · Stronger');
    expect(pills[0].tagName).toBe('SPAN');
    expect(within(r).queryByRole('button', { name: /Stronger/ })).toBeNull();
    expect(within(r).queryByText(/Skeptic · Stronger/)).toBeNull();
  });
  it('a collapsed row keeps the header chip, and opening it moves the verdict onto the badge', () => {
    mount();
    const collapsed = row('Won row\\?');
    if (collapsed.hasAttribute('data-open')) fireEvent.click(within(collapsed).getAllByRole('button')[0]); // close it
    expect(row('Won row\\?').querySelector('.syn-verdict-chip')?.textContent).toBe('Safetyist stronger');
    fireEvent.click(within(row('Won row\\?')).getAllByRole('button')[0]);
    expect(row('Won row\\?').querySelector('.syn-verdict-chip')).toBeNull();
    expect(row('Won row\\?').querySelector('.syn-stronger-pill')).not.toBeNull();
  });
  it('Unresolved and No-verdict rows keep the header chip, open or not, with no badge and no reason line', () => {
    mount();
    for (const [q, text] of [['Unresolved row\\?', 'Unresolved'], ['No verdict row\\?', 'No verdict']] as const) {
      const r = openRow(q);
      expect(r.querySelector('.syn-verdict-chip')?.textContent).toBe(text);
      expect(r.querySelector('.syn-stronger-pill')).toBeNull();
      expect(r.querySelector('.syn-stronger-reason')).toBeNull();
    }
  });
  it('a verdict camp with no position in the row keeps the header chip and marks no badge', () => {
    mount();
    const r = openRow('Camp without a position\\?');
    expect(r.querySelector('.syn-verdict-chip')?.textContent).toBe('Safetyist stronger');
    expect(r.querySelector('.syn-stronger-pill')).toBeNull();
  });
  it('with no reason text the badge still says Stronger and there is no reason line', () => {
    mount();
    const r = openRow('No reason row\\?');
    expect(r.querySelector('.syn-stronger-pill')?.textContent).toBe('Skeptic · Stronger');
    expect(r.querySelector('.syn-stronger-reason')).toBeNull();
    expect(r.querySelector('.syn-verdict-chip')).toBeNull();
  });
});

describe('the stronger reason is always visible (section 2)', () => {
  it('an open decided card shows "Stronger: its argument ..." directly under the winning badge, without a click, in no dialog', () => {
    mount();
    const r = openRow('Won row\\?');
    const pill = r.querySelector('.syn-stronger-pill') as HTMLElement;
    const line = r.querySelector('.syn-stronger-reason') as HTMLElement;
    expect(line.textContent).toBe('Stronger: its argument had fewer logical gaps.');
    expect(pill.nextElementSibling).toBe(line);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(within(r).queryByRole('button', { name: /Stronger/ })).toBeNull();
  });
  it('the losing camp has no reason line', () => {
    mount();
    const r = openRow('Won row\\?');
    expect(r.querySelectorAll('.syn-stronger-reason')).toHaveLength(1);
  });
});

describe('find in the debate (section 2: plain text, nothing to open)', () => {
  const findFor = (query: string): PanelFind => {
    const view = buildSynthesisView({ camps: BUILTIN_AI_CONTEXT, synthesis: synthesis(), debaters: CAMPS });
    return { query, current: 0, offsets: synthesisFindOffsets(view, query).offsets };
  };
  it('counts the line as it reads on the card (Stronger: ...), not the Why: prefix', () => {
    const view = buildSynthesisView({ camps: BUILTIN_AI_CONTEXT, synthesis: synthesis(), debaters: CAMPS });
    expect(synthesisFindOffsets(view, 'logical gaps').total).toBe(1);
    expect(synthesisFindOffsets(view, 'Stronger: its argument').total).toBe(2); // the Won row and the camp-without-a-position row both carry a reason
    expect(synthesisFindOffsets(view, 'Why: the').total).toBe(0);
  });
  it('a match in the reason line is highlighted in place, with no dialog involved', () => {
    mount({ find: findFor('logical gaps') });
    const r = row('Won row\\?');
    expect(r.querySelector('.syn-stronger-reason mark, .syn-stronger-reason .find-match, .syn-stronger-reason [data-find-current]')).not.toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

// t/2597 (docs/ux/debate-report-calmer.md §5): tier 3 (the disclosure whose label follows the pill, with the chips beside it) and the default-open rule.
import { tier3Label } from './SynthesisPanel';
import { topicWrapper } from '../../topic/testing';
import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';   // t/2778: the synthesis view takes the topic's camps (condition 1)
// t/2778: the Why-tab hooks (whyGrounding) read useTopic(), so every render here runs inside a TopicProvider with the built-in AI context.
const render = ((ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) => rtlRender(ui, { ...options, wrapper: topicWrapper() })) as typeof rtlRender;

describe('tier 3: the rationale disclosure (t/2597)', () => {
  it('the label follows the pill: Why it is unresolved, Why {camp} made the stronger case, otherwise Rationale', () => {
    expect(tier3Label({ kind: 'unresolved' } as never)).toBe('Why it is unresolved');
    expect(tier3Label({ kind: 'camp', camp: { id: 'safetyist', label: 'Safetyist' } } as never)).toBe('Why Safetyist made the stronger case');
    expect(tier3Label({ kind: 'none' } as never)).toBe('Rationale');
  });
  it('a card with a rationale has the disclosure closed; pressing it opens the rationale in place (aria-expanded, aria-controls)', () => {
    const s = synthesis({ areas_of_disagreement: [synthesis().areas_of_disagreement[0]], preferences: [synthesis().preferences[0]] });
    mount({}, s);
    const r = row('Won row\\?');
    const btn = within(r).getByRole('button', { name: 'Why Safetyist made the stronger case' });
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    const body = document.getElementById(btn.getAttribute('aria-controls') as string) as HTMLElement;
    expect(body.hidden).toBe(true);
    expect(body.querySelector('.syn-dispute-rationale')?.textContent).toBe('r');
    fireEvent.click(btn);
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    expect(body.hidden).toBe(false);
  });
  it('an unresolved card says Why it is unresolved', () => {
    mount({}, synthesis());
    expect(within(openRow('Unresolved row\\?')).getByRole('button', { name: 'Why it is unresolved' })).toBeTruthy();
  });
  it('a card with nothing to disclose has no disclosure button', () => {
    mount({}, synthesis({ areas_of_disagreement: [{ point: 'Bare?', type: 'EMPIRICAL', positions: [] }], preferences: [] }));
    expect(within(row('Bare\\?')).queryByRole('button', { name: /Why |Rationale/ })).toBeNull();
  });
  it('the Crux and question chips sit in the tier-3 row, inside the card body', () => {
    const s = synthesis({
      areas_of_disagreement: [{ id: 'd1', point: 'Linked?', type: 'EMPIRICAL', positions: [] }], preferences: [],
      cruxes: [{ question: 'crux q', type: 'EMPIRICAL', disagreement_id: 'd1' }], unresolved_questions: ['one question'],
    });
    mount({}, s);
    const chips = within(row('Linked\\?')).getAllByRole('button').filter(b => b.classList.contains('syn-link-chip'));
    expect(chips.length).toBeGreaterThan(0);
    for (const c of chips) expect(c.closest('.syn-dispute-tier3')).not.toBeNull();
    expect(chips[0].closest('.syn-dispute-body')).not.toBeNull();
  });
  it('a find opens the rationale so a counted match is on screen', () => {
    const view = buildSynthesisView({ camps: BUILTIN_AI_CONTEXT, synthesis: synthesis({ areas_of_disagreement: [{ point: 'Q1?', type: 'EMPIRICAL', positions: [{ pover: 'skeptic', stance: 'S.' }] }], preferences: [{ conflict: 'Q1?', prevails: 'C2', criterion: 'empirical_evidence', rationale: 'xyzzy reasoning' }] }), debaters: CAMPS });
    render(<SynthesisPanelView debateId="d1" view={view} find={{ query: 'xyzzy', current: 0, offsets: synthesisFindOffsets(view, 'xyzzy').offsets }} />);
    expect(screen.getByText('xyzzy reasoning').closest('[hidden]')).toBeNull();
  });
});
