// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2595 (docs/ux/debate-report-calmer.md §4): the Report's sections as rows: defaults, toggling, Expand all, jumps and finds opening a section.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render as rtlRender, screen, fireEvent, act } from '@testing-library/react';
import { SynthesisPanelView } from './SynthesisPanel';
import { buildSynthesisView } from '@lib/debate/synthesisView';
import { synthesisFindOffsets } from './synthesisFind';
import { openSectionAt, defaultOpenSections } from './ReportSection';

import { topicWrapper } from '../../topic/testing';
import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';   // t/2778: the synthesis view takes the topic's camps (condition 1)
// t/2778: the Why-tab hooks (whyGrounding) read useTopic(), so every render here runs inside a TopicProvider with the built-in AI context.
const render = ((ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) => rtlRender(ui, { ...options, wrapper: topicWrapper() })) as typeof rtlRender;

const CAMPS = ['accelerationist', 'safetyist', 'skeptic'];
const synthesis = (over: Record<string, unknown> = {}) => ({
  topic_resolution: { restated_question: 'Q?', where_it_landed: 'Landed.', what_would_resolve_it: 'D.' },
  argument_map: [{ claim_id: 'C1', claimant: 'skeptic' }, { claim_id: 'C2', claimant: 'safetyist' }],
  areas_of_agreement: ['agree one', 'agree two'].map(point => ({ point, povers: ['skeptic', 'safetyist'] })),
  areas_of_disagreement: [{ id: 'd1', point: 'Does it work?', type: 'EMPIRICAL', positions: [{ pover: 'skeptic', stance: 'No.' }, { pover: 'safetyist', stance: 'Yes.' }] }],
  preferences: [{ conflict: 'Does it work?', prevails: 'C1', criterion: 'empirical_evidence', rationale: 'r' }],
  cruxes: [{ question: 'crux alpha', type: 'EMPIRICAL', disagreement_id: 'd1' }],
  unresolved_questions: ['Who pays?'],
  ...over,
});
const viewOf = (s: unknown = synthesis()) => buildSynthesisView({ camps: BUILTIN_AI_CONTEXT, synthesis: s, debaters: CAMPS });
const mount = (props: Partial<React.ComponentProps<typeof SynthesisPanelView>> = {}, s: unknown = synthesis()) => render(<SynthesisPanelView debateId="d1" view={viewOf(s)} {...props} />);
const rows = () => [...document.querySelectorAll<HTMLButtonElement>('button.rs-row')];
const stateOf = () => Object.fromEntries(rows().map(r => [r.getAttribute('data-syn-heading'), r.getAttribute('aria-expanded')]));
const phone = (on: boolean) => vi.spyOn(window, 'matchMedia').mockImplementation(q => ({ matches: on && /639px/.test(q) }) as MediaQueryList);

beforeEach(() => { localStorage.clear(); HTMLElement.prototype.scrollIntoView = vi.fn(); });
afterEach(() => vi.restoreAllMocks());

describe('defaults (PI, t/2624)', () => {
  it('on a desktop every section starts closed, and At a glance is still showing', () => {
    mount();
    expect(new Set(Object.values(stateOf()))).toEqual(new Set(['false']));
    expect([...defaultOpenSections()]).toEqual([]);
    expect(screen.getByRole('region', { name: 'At a glance' })).toBeTruthy();
  });
  it('on a phone (under 640px) every section starts closed too', () => {
    phone(true);
    mount();
    expect(new Set(Object.values(stateOf()))).toEqual(new Set(['false']));
    expect(screen.getByRole('region', { name: 'At a glance' })).toBeTruthy();
  });
});

describe('the row', () => {
  it('is a button with aria-expanded and aria-controls naming its body; the body stays in the page, hidden, while closed', () => {
    mount();
    const r = rows().find(x => x.getAttribute('data-syn-heading') === 'cruxes') as HTMLButtonElement;
    expect(r.getAttribute('aria-expanded')).toBe('false');
    const body = document.getElementById(r.getAttribute('aria-controls') as string) as HTMLElement;
    expect(body.hidden).toBe(true);
    expect(body.textContent).toContain('crux alpha'); // there, not shown
    fireEvent.click(r);
    expect(r.getAttribute('aria-expanded')).toBe('true');
    expect(body.hidden).toBe(false);
    fireEvent.click(r);
    expect(body.hidden).toBe(true);
  });
  it('shows the name and the count, and a teaser drawn from the first item (not a second copy of its text in the page)', () => {
    mount();
    const r = rows().find(x => x.getAttribute('data-syn-heading') === 'cruxes') as HTMLButtonElement;
    expect(r.querySelector('.rs-name')?.textContent).toBe('Cruxes');
    expect(r.querySelector('.rs-count')?.textContent).toBe('(1)'); // t/2704
    expect(r.querySelector('.rs-teaser')?.getAttribute('data-teaser')).toBe('crux alpha');
    expect(r.textContent).not.toContain('crux alpha');
  });
  it('a section with no items has no row', () => {
    mount({}, synthesis({ cruxes: [], unresolved_questions: [] }));
    expect(Object.keys(stateOf())).not.toContain('cruxes');
    expect(Object.keys(stateOf())).not.toContain('open-questions');
  });
});

describe('Expand all / Collapse all (one button, sections only)', () => {
  it('reads Expand all while any section is closed, opens every section, then reads Collapse all and closes them all', () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Expand all' }));
    expect(new Set(Object.values(stateOf()))).toEqual(new Set(['true']));
    fireEvent.click(screen.getByRole('button', { name: 'Collapse all' }));
    expect(new Set(Object.values(stateOf()))).toEqual(new Set(['false']));
  });
  it('the disputes list has no Open/Close all button of its own (t/2705), so the page has one Expand all', () => {
    mount();
    expect(screen.getAllByRole('button', { name: 'Expand all' })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /all disputes/ })).toBeNull(); // the disputes section starts closed, and its list is not shown
    fireEvent.click(rows().find(x => x.getAttribute('data-syn-heading') === 'disputes') as HTMLButtonElement);
    expect(screen.queryByRole('button', { name: /all disputes/ })).toBeNull();
  });
});

describe('opening a section by a jump', () => {
  it('an outline jump to a closed section opens it (the row\'s heading gets the open event)', () => {
    mount();
    const r = rows().find(x => x.getAttribute('data-syn-heading') === 'open-questions') as HTMLButtonElement;
    expect(r.getAttribute('aria-expanded')).toBe('false');
    act(() => openSectionAt(r));
    expect(r.getAttribute('aria-expanded')).toBe('true');
  });
  it('openSectionAt ignores null and an element that is not a section row', () => {
    expect(() => { openSectionAt(null); openSectionAt(document.createElement('div')); }).not.toThrow();
  });
  it('the Crux chip on a dispute opens the Cruxes section it filters', () => {
    mount();
    const cruxes = rows().find(x => x.getAttribute('data-syn-heading') === 'cruxes') as HTMLButtonElement;
    expect(cruxes.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(rows().find(x => x.getAttribute('data-syn-heading') === 'disputes') as HTMLButtonElement); // the chip is in the disputes section, closed at the start
    fireEvent.click(screen.getByRole('button', { name: /show it in the Cruxes section/ }));
    expect(cruxes.getAttribute('aria-expanded')).toBe('true');
  });
});

describe('find', () => {
  it('while a find is active every section is open, so each match has an element on the page', () => {
    const view = viewOf();
    mount({ find: { query: 'crux', current: 0, offsets: synthesisFindOffsets(view, 'crux').offsets } });
    expect(new Set(Object.values(stateOf()))).toEqual(new Set(['true']));
  });
});

describe('print', () => {
  it('the print rules show a closed body', async () => {
    const { readFileSync } = await import('fs');
    const { join } = await import('path');
    const css = readFileSync(join(__dirname, 'ReportSection.css'), 'utf-8');
    expect(css).toMatch(/@media print \{[^}]*\.rs-body\[hidden\] \{ display: block !important; \}/);
  });
});

// Quality p/57#1036, mutants 3 and 4: a D# jump opening its section, and the teaser of every section (the phone query is gone, t/2624).
describe('a D# link jumps to its dispute and opens the disputes section', () => {
  it('clicking a D# link while What is disputed is closed opens it', () => {
    mount();
    const disputes = rows().find(x => x.getAttribute('data-syn-heading') === 'disputes') as HTMLButtonElement;
    expect(disputes.getAttribute('aria-expanded')).toBe('false'); // closed at the start
    // the next-move chip `Answers D1` is a D# link; its section is closed too, so open it first (a rail would)
    const moves = rows().find(x => x.getAttribute('data-syn-heading') === 'next-moves') as HTMLButtonElement;
    fireEvent.click(moves);
    fireEvent.click(screen.getAllByRole('link', { name: 'D1' })[0]);
    expect(disputes.getAttribute('aria-expanded')).toBe('true');
  });
});

describe('the teaser of each section is its first item\'s text', () => {
  it('names the first dispute, agreement, strongest argument, open question and next move; Why has none', () => {
    const synth = synthesis({
      areas_of_agreement: [{ point: 'first agreement', povers: ['skeptic', 'safetyist'] }, { point: 'second agreement', povers: ['skeptic', 'safetyist'] }],
    });
    mount({}, synth);
    const teaser = (k: string) => rows().find(x => x.getAttribute('data-syn-heading') === k)?.querySelector('.rs-teaser')?.getAttribute('data-teaser') ?? null;
    expect(teaser('disputes')).toBe('Does it work?');
    expect(teaser('common-ground')).toBe('first agreement');
    expect(teaser('cruxes')).toBe('crux alpha');
    expect(teaser('open-questions')).toBe('Who pays?');
    expect(teaser('next-moves')).toBeTruthy(); // the first move's title
    const view = viewOf(synth);
    expect(teaser('next-moves')).toBe(view.nextMoves[0].title);
    const strongest = view.strongestArguments.find(c => c.items.length > 0)?.items[0]?.text ?? null;
    expect(teaser('strongest-arguments')).toBe(strongest);
    expect(teaser('why')).toBeNull();
  });
});
