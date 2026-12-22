// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1768: the Report's sections (the former t/1154 tabs) are plain sections one after another under the Conclusions and the dispute rows: order, omission when
// empty, no tab bar, header, jump links or footer, and find reaching every section.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render as rtlRender, screen, fireEvent, within } from '@testing-library/react';
import { SynthesisPanelView, type PanelFind } from './SynthesisPanel';
import { expandAllSections } from './expandAllSections.test-util';
import { buildSynthesisView } from '@lib/debate/synthesisView';
import { synthesisFindOffsets, synthesisFindTexts } from './synthesisFind';

import { topicWrapper } from '../../topic/testing';
import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';   // t/2778: the synthesis view takes the topic's camps (condition 1)
// t/2778: the Why-tab hooks (whyGrounding) read useTopic(), so every render here runs inside a TopicProvider with the built-in AI context.
const render = ((ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) => rtlRender(ui, { ...options, wrapper: topicWrapper() })) as typeof rtlRender;

const CAMPS = ['accelerationist', 'safetyist', 'skeptic'];

function synthesis(over: Record<string, unknown> = {}) {
  return {
    topic_resolution: { restated_question: 'Should we pause?', where_it_landed: 'It landed here.', what_would_resolve_it: 'Data.' },
    argument_map: [{ claim_id: 'C1', claimant: 'skeptic' }, { claim_id: 'C2', claimant: 'safetyist' }],
    areas_of_agreement: ['agree one', 'agree two'].map(point => ({ point, povers: ['skeptic'] })),
    areas_of_disagreement: [
      { point: 'Does it work?', type: 'EMPIRICAL', positions: [{ pover: 'skeptic', stance: 'No.' }, { pover: 'safetyist', stance: 'Yes.' }] },
    ],
    preferences: [{ conflict: 'Does it work?', prevails: 'C1', criterion: 'empirical_evidence', rationale: 'r' }],
    cruxes: ['crux alpha', 'crux beta'].map(question => ({ question, type: 'EMPIRICAL' })),
    unresolved_questions: ['Who pays?', 'When?'],
    ...over,
  };
}

const viewOf = (s: unknown = synthesis()) => buildSynthesisView({ camps: BUILTIN_AI_CONTEXT, synthesis: s, debaters: CAMPS });
const mount = (s: unknown = synthesis(), props: Partial<React.ComponentProps<typeof SynthesisPanelView>> = {}) => {
  const r = render(<SynthesisPanelView debateId="d1" view={viewOf(s)} {...props} />);
  expandAllSections();
  return r;
};

beforeEach(() => { localStorage.clear(); HTMLElement.prototype.scrollIntoView = vi.fn(); });

const sectionKeys = () => [...document.querySelectorAll('[data-syn-section]')].map(e => e.getAttribute('data-syn-section'));

describe('the flat sections (t/1768)', () => {
  it('shows the former tabs as sections in order, each with a heading, and the At a glance card and Disputes above them', () => {
    mount();
    expect(sectionKeys()).toEqual(['common-ground', 'cruxes', 'open-questions', 'next-moves']); // no argument network: no Strongest arguments; no taxonomy refs: no Why
    const headings = screen.getAllByRole('heading').map(h => h.textContent);
    expect(headings.indexOf('At a glance')).toBeLessThan(headings.findIndex(t => /^What is disputed/.test(t ?? '')));
    expect(headings.findIndex(t => /^What is disputed/.test(t ?? ''))).toBeLessThan(headings.indexOf('Common ground'));
    expect(headings.indexOf('Common ground')).toBeLessThan(headings.indexOf('Cruxes'));
    expect(headings.indexOf('Cruxes')).toBeLessThan(headings.indexOf('Open questions'));
  });
  it('omits a section with nothing in it', () => {
    mount(synthesis({ cruxes: [], unresolved_questions: [] }));
    expect(sectionKeys()).toEqual(['common-ground', 'next-moves']);
    expect(screen.queryByRole('heading', { name: 'Cruxes' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Open questions' })).toBeNull();
  });
  it('has no tab bar, section links, collapse control or footer: the outline carries the navigation', () => {
    mount();
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.queryByRole('tab')).toBeNull();
    expect(screen.queryByRole('navigation', { name: 'Synthesis sections' })).toBeNull();
    expect(screen.queryByText('Debate synthesis')).toBeNull();
    expect(screen.queryByText(/Skip to transcript/)).toBeNull();
    expect(screen.queryByText('Synthesis of the full debate transcript.')).toBeNull();
    expect(document.querySelector('.syn-footer')).toBeNull();
  });
  it('every section is on the page at once: a section is not hidden', () => {
    mount();
    for (const el of document.querySelectorAll('[data-syn-section]')) expect(el).toBeVisible();
  });
  it('each section heading is a scroll target the outline can find', () => {
    mount();
    for (const key of ['conclusions', 'disputes', 'common-ground', 'cruxes', 'open-questions']) expect(document.querySelector(`[data-syn-heading="${key}"]`), key).toBeTruthy();
  });
});

describe('CSS contracts (t/1154, Design p/14#242)', () => {
  const css = async () => (await import('node:fs')).readFileSync((await import('node:path')).join(__dirname, 'SynthesisPanel.css'), 'utf8');
  it('the verdict and type chips keep their words on one line', async () => {
    expect(await css()).toMatch(/\.syn-dispute-chips > \.syn-type-chip, \.syn-dispute-chips > \.syn-verdict-chip, \.syn-dispute-qual > \.syn-type-chip \{[^}]*white-space: nowrap/);
  });
  it('on a phone the dispute chips are a step smaller and never wider than their column', async () => {
    expect(await css()).toMatch(/@media \(max-width: 480px\) \{[^@]*\.syn-dispute-chips > \.syn-verdict-chip \{[^}]*font-size: var\(--text-2xs\); max-width: 100%; overflow: hidden; text-overflow: ellipsis/);
  });
  it('a collapsed dispute question is clamped to 3 lines on a phone; an open row is not', async () => {
    expect(await css()).toMatch(/@media \(max-width: 480px\) \{[^@]*\.syn-dispute:not\(\[data-open\]\) \.syn-dispute-text \{[^}]*-webkit-line-clamp: 3/);
  });
});

describe('dispute rows on a phone (t/1154, Design p/14#244)', () => {
  const expanded = () => [...document.querySelectorAll('.syn-dispute-toggle')].map(b => b.getAttribute('aria-expanded'));
  const phone = (matches: boolean) => vi.stubGlobal('matchMedia', (q: string) => ({ matches: matches && q.includes('480px'), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  const disputes = (n: number) => synthesis({ areas_of_disagreement: Array.from({ length: n }, (_, i) => ({ point: `Q${i}?`, positions: [] })), preferences: [] });
  it('opens every dispute when the section is open, at any count and width (t/2705)', () => {
    phone(false);
    mount(disputes(3));
    expect(expanded()).toEqual(['true', 'true', 'true']);
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
    phone(true);
    mount(disputes(1));
    expect(expanded()).toEqual(['true']);
    vi.unstubAllGlobals();
  });
  it('a card own toggle still closes it, and collapsing then re-expanding the section reopens all (t/2705)', () => {
    mount(disputes(3));
    fireEvent.click(document.querySelectorAll('.syn-dispute-toggle')[1]);
    expect(expanded()).toEqual(['true', 'false', 'true']);
    const head = document.querySelector('[data-syn-heading="disputes"]') as HTMLButtonElement;
    fireEvent.click(head);
    fireEvent.click(head);
    expect(expanded()).toEqual(['true', 'true', 'true']);
  });
  it('has no Open all / Close all disputes button (t/2705)', () => {
    mount(disputes(3));
    expect(screen.queryByRole('button', { name: /all disputes/ })).toBeNull();
  });
});

describe('a synthesis with no disputes (t/1768)', () => {
  it('shows At a glance and the sections, with no disputed section and no Open all disputes', () => {
    mount(synthesis({ areas_of_disagreement: [], preferences: [] }));
    expect(screen.queryByText(/What is disputed/)).toBeNull();
    expect(screen.queryByRole('button', { name: /Open all disputes|Close all disputes/ })).toBeNull();
    expect(sectionKeys()).toContain('common-ground');
    expect(screen.getByRole('region', { name: 'At a glance' })).toBeTruthy();
  });
});

describe('find in the synthesis (t/1768)', () => {
  const findProps = (view: ReturnType<typeof viewOf>, query: string, current: number): PanelFind => ({ query, current, offsets: synthesisFindOffsets(view, query).offsets });

  it('numbers the matches in the order the panel renders: the disputes before the sections', () => {
    const order = synthesisFindTexts(viewOf()).map(([k]) => k);
    expect(order.indexOf('D1.point')).toBeLessThan(order.indexOf('ag0'));
  });

  it('every match has a visible element, in any section, with nothing to open', () => {
    const view = viewOf();
    render(<SynthesisPanelView debateId="d1" view={view} find={findProps(view, 'a', 0)} />);
    const marks = [...document.querySelectorAll('mark[data-find-index]')];
    expect(marks.length).toBe(synthesisFindOffsets(view, 'a').total);
    for (const m of marks) expect(m).toBeVisible();
  });
});
