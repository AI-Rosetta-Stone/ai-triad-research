// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2596 (t/2594 Report calmer 2/5, docs/ux/debate-report-calmer.md §3): the At a glance card: the conclusions text clamped to 3 lines with a Read the full conclusions button,
// the decisive crux on a labelled line, one tally strip, and none of the old tiles, strip heading or settle footnote.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { SynthesisPanelView } from './SynthesisPanel';
import { buildSynthesisView } from '@lib/debate/synthesisView';
import { synthesisFindOffsets } from './synthesisFind';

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
const viewOf = (s: unknown = synthesis()) => buildSynthesisView({ synthesis: s, debaters: CAMPS });
const card = () => screen.getByRole('region', { name: 'At a glance' });
/** jsdom has no layout: the text "overflows" its 3 lines when a test says so. */
const overflow = (on: boolean) => {
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(on ? 120 : 40);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(60);
};

beforeEach(() => { localStorage.clear(); HTMLElement.prototype.scrollIntoView = vi.fn(); });
afterEach(() => vi.restoreAllMocks());

describe('the conclusions text', () => {
  it('is clamped to 3 lines and offers Read the full conclusions when it overflows; the button expands in place and reads Show less', () => {
    overflow(true);
    render(<SynthesisPanelView debateId="d1" view={viewOf()} />);
    const text = card().querySelector('.syn-glance-text') as HTMLElement;
    expect(text.classList.contains('syn-glance-clamped')).toBe(true);
    const btn = within(card()).getByRole('button', { name: 'Read the full conclusions' });
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    expect(btn.getAttribute('aria-controls')).toBe(text.id);
    fireEvent.click(btn);
    expect(text.classList.contains('syn-glance-clamped')).toBe(false);
    expect(text.textContent).toContain('A fifth sentence closes it.');
    const less = within(card()).getByRole('button', { name: 'Show less' });
    expect(less.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(less);
    expect(text.classList.contains('syn-glance-clamped')).toBe(true);
  });
  it('has no button when the text already fits', () => {
    overflow(false);
    render(<SynthesisPanelView debateId="d1" view={viewOf(synthesis({ topic_resolution: { restated_question: 'Q?', where_it_landed: 'Short.' } }))} />);
    expect(within(card()).queryByRole('button', { name: /Read the full conclusions|Show less/ })).toBeNull();
  });
  it('a find shows it in full, so every counted match is on screen, and hides the button', () => {
    overflow(true);
    const view = viewOf();
    render(<SynthesisPanelView debateId="d1" view={view} find={{ query: 'fifth', current: 0, offsets: synthesisFindOffsets(view, 'fifth').offsets }} />);
    expect((card().querySelector('.syn-glance-text') as HTMLElement).classList.contains('syn-glance-clamped')).toBe(false);
    expect(card().querySelector('mark[data-find-index="0"]')?.textContent?.toLowerCase()).toBe('fifth');
    expect(within(card()).queryByRole('button', { name: /Read the full conclusions|Show less/ })).toBeNull();
  });
});

describe('the decisive crux and the tally', () => {
  it('the decisive crux is one labelled line, omitted when there is none', () => {
    const { unmount } = render(<SynthesisPanelView debateId="d1" view={viewOf()} />);
    expect(card().querySelector('.syn-glance-label')?.textContent).toBe('Decisive crux');
    expect(card().querySelector('.syn-glance-crux-text')?.textContent).toBe('Data on retention.');
    expect(card().querySelector('.syn-glance-crux-text')?.classList.contains('syn-glance-clamped')).toBe(true); // clamped to 3 lines at every width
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

describe('the decisive crux is clamped like the conclusions (Design, t/2596#2)', () => {
  it('has its own Read the full crux / Show less button when it overflows, and none when it fits', () => {
    overflow(true);
    const { unmount } = render(<SynthesisPanelView debateId="d1" view={viewOf()} />);
    const btn = within(card()).getByRole('button', { name: 'Read the full crux' });
    const crux = card().querySelector('.syn-glance-crux-text') as HTMLElement;
    expect(btn.getAttribute('aria-controls')).toBe(crux.id);
    fireEvent.click(btn);
    expect(crux.classList.contains('syn-glance-clamped')).toBe(false);
    expect(within(card()).getByRole('button', { name: 'Show less' }).getAttribute('aria-expanded')).toBe('true');
    unmount();
    vi.restoreAllMocks();
    overflow(false);
    render(<SynthesisPanelView debateId="d1" view={viewOf()} />);
    expect(within(card()).queryByRole('button', { name: 'Read the full crux' })).toBeNull();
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
