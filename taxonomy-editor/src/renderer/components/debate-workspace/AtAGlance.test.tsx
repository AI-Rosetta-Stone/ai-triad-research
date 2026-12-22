// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2596 (t/2594 Report calmer 2/5, docs/ux/debate-report-calmer.md §3): the At a glance card: the conclusions text (always in full since t/2624),
// the decisive crux on a labelled line, one tally strip, and none of the old tiles, strip heading or settle footnote.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render as rtlRender, screen, fireEvent, within } from '@testing-library/react';
import { SynthesisPanelView } from './SynthesisPanel';
import { buildSynthesisView } from '@lib/debate/synthesisView';
import { synthesisFindOffsets } from './synthesisFind';

import { topicWrapper } from '../../topic/testing';
import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';   // t/2778: the synthesis view takes the topic's camps (condition 1)
// t/2778: the Why-tab hooks (whyGrounding) read useTopic(), so every render here runs inside a TopicProvider with the built-in AI context.
const render = ((ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) => rtlRender(ui, { ...options, wrapper: topicWrapper() })) as typeof rtlRender;

const CAMPS = ['accelerationist', 'safetyist', 'skeptic'];
const LONG = 'The debate settled on one point. Everyone agreed on the second. The third is where they part. A fourth sentence adds detail. A fifth sentence closes it.';
const synthesis = (over: Record<string, unknown> = {}) => ({
  topic_resolution: { restated_question: 'Q?', where_it_landed: LONG, what_would_resolve_it: 'Data on retention.' },
  argument_map: [{ claim_id: 'C1', claimant: 'skeptic' }],
  areas_of_agreement: [], areas_of_disagreement: [
    { id: 'd1', point: 'Does it work?', type: 'EMPIRICAL', positions: [{ pover: 'skeptic', stance: 'No.' }, { pover: 'safetyist', stance: 'Yes.' }] },
    { id: 'd2', point: 'Is it fair?', type: 'VALUES', positions: [] },
  ],
  preferences: [{ conflict: 'Does it work?', prevails: 'C1', criterion: 'empirical_evidence', rationale: 'r' }],
  cruxes: [], unresolved_questions: [], ...over,
});
const viewOf = (s: unknown = synthesis()) => buildSynthesisView({ camps: BUILTIN_AI_CONTEXT, synthesis: s, debaters: CAMPS });
const card = () => screen.getByRole('region', { name: 'At a glance' });
/** jsdom has no layout: the text "overflows" its 3 lines when a test says so. */
const overflow = (on: boolean) => {
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(on ? 120 : 40);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(60);
};

beforeEach(() => { localStorage.clear(); HTMLElement.prototype.scrollIntoView = vi.fn(); });
afterEach(() => vi.restoreAllMocks());

describe('the conclusions text (PI, t/2624: always in full)', () => {
  it('is shown in full with no clamp and no Read the full conclusions / Show less button, even when the browser would overflow 3 lines', () => {
    overflow(true);
    render(<SynthesisPanelView debateId="d1" view={viewOf()} />);
    const text = card().querySelector('.syn-glance-text') as HTMLElement;
    expect(text.classList.contains('syn-glance-clamped')).toBe(false);
    expect(text.textContent).toContain('A fifth sentence closes it.');
    expect(within(card()).queryByRole('button', { name: /Read the full conclusions|Show less/ })).toBeNull();
  });
  it('a find still marks its match inside the text', () => {
    const view = viewOf();
    render(<SynthesisPanelView debateId="d1" view={view} find={{ query: 'fifth', current: 0, offsets: synthesisFindOffsets(view, 'fifth').offsets }} />);
    expect(card().querySelector('mark[data-find-index="0"]')?.textContent?.toLowerCase()).toBe('fifth');
  });
});

describe('the decisive crux and the tally', () => {
  it('the decisive crux is one labelled line, omitted when there is none', () => {
    const { unmount } = render(<SynthesisPanelView debateId="d1" view={viewOf()} />);
    expect(card().querySelector('.syn-glance-label')?.textContent).toBe('Decisive crux');
    expect(card().querySelector('.syn-glance-crux-text')?.textContent).toBe('Data on retention.');
    expect(card().querySelector('.syn-glance-crux-text')?.classList.contains('syn-glance-clamped')).toBe(false); // t/2704: shown in full
    unmount();
    render(<SynthesisPanelView debateId="d1" view={viewOf(synthesis({ topic_resolution: { restated_question: 'Q?', where_it_landed: LONG } }))} />);
    expect(card().querySelector('.syn-glance-crux')).toBeNull();
  });
  it('one tally strip: the label, then each outcome with its written name and count', () => {
    render(<SynthesisPanelView debateId="d1" view={viewOf()} />);
    expect(card().querySelectorAll('.syn-tally')).toHaveLength(1);
    expect(card().querySelector('.syn-tally-label')?.textContent).toBe('Stronger case, by dispute:');
    const items = [...card().querySelectorAll('.syn-legend-item')].map(li => li.textContent);
    expect(items.some(t => /^Skeptic\s*1$/.test(t ?? ''))).toBe(true);
    expect(items.some(t => /^No verdict\s*1$|^Unresolved\s*1$/.test(t ?? ''))).toBe(true);
  });
  it('no tiles, no strip heading, no settle footnote, no Conclusions heading', () => {
    render(<SynthesisPanelView debateId="d1" view={viewOf()} />);
    expect(document.querySelector('.syn-tile, .syn-tiles, .syn-strip-heading, .syn-settle')).toBeNull();
    expect(screen.queryByText(/Which camp made the stronger case/)).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Conclusions' })).toBeNull();
  });
});

describe('the decisive crux is shown in full (t/2704, retiring Design t/2596#2)', () => {
  it('a long crux renders whole, with no clamp and no Read the full crux button', () => {
    overflow(true);
    render(<SynthesisPanelView debateId="d1" view={viewOf(synthesis({ topic_resolution: { restated_question: 'Q?', where_it_landed: 'Landed.', what_would_resolve_it: LONG } }))} />);
    const crux = card().querySelector('.syn-glance-crux-text') as HTMLElement;
    expect(crux.textContent).toBe(LONG);
    expect(crux.classList.contains('syn-glance-clamped')).toBe(false);
    expect(within(card()).queryByRole('button', { name: /Read the full crux|Show less/ })).toBeNull();
  });
  it('a find hit inside the crux shows it in full and hides its button', () => {
    overflow(true);
    const view = viewOf();
    render(<SynthesisPanelView debateId="d1" view={view} find={{ query: 'retention', current: 0, offsets: synthesisFindOffsets(view, 'retention').offsets }} />);
    expect((card().querySelector('.syn-glance-crux-text') as HTMLElement).classList.contains('syn-glance-clamped')).toBe(false);
    expect(within(card()).queryByRole('button', { name: /Read the full crux|Show less/ })).toBeNull();
    expect(card().querySelector('.syn-glance-crux-text mark[data-find-index]')).toBeTruthy();
  });
});
