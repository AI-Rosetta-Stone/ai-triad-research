// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/809: the synthesis panel v2 renders the view-model: sections, nav, expanders, no raw tags,
// no controls without a backing action, saved checkbox state, collapse, skip link, find, the
// top-of-page pointer row and the default-off switch (spec §3-§8, §12).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render as rtlRender, screen, fireEvent, within, renderHook as rtlRenderHook, cleanup } from '@testing-library/react';
import { SynthesisPanelView, type PanelFind } from './SynthesisPanel';
import { expandAllSections } from './expandAllSections.test-util';
import { SynthesisTop, useSynthesisTop, findSynthesisEntry, panelFindOffsets } from './SynthesisTop';
import { buildSynthesisView } from '@lib/debate/synthesisView';
import { synthesisFindOffsets } from './synthesisFind';
vi.mock('../../utils/scrollWithin', async (orig) => {
  const actual = await orig<typeof import('../../utils/scrollWithin')>();
  return { ...actual, scrollWithin: vi.fn(actual.scrollWithin) };
});
import { scrollWithin } from '../../utils/scrollWithin';

import { topicWrapper } from '../../topic/testing';
import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';   // t/2778: the synthesis view takes the topic's camps (condition 1)
// t/2778: useSynthesisTop reads useTopic(), so every render here runs inside a TopicProvider with the built-in AI context.
const render = ((ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) => rtlRender(ui, { ...options, wrapper: topicWrapper() })) as typeof rtlRender;
const renderHook = ((cb: Parameters<typeof rtlRenderHook>[0], options?: Parameters<typeof rtlRenderHook>[1]) => rtlRenderHook(cb, { ...options, wrapper: topicWrapper() })) as typeof rtlRenderHook;

const ARGUMENT_MAP = [{ claim_id: 'C1', claimant: 'skeptic' }, { claim_id: 'C2', claimant: 'safetyist' }];
const CAMPS = ['accelerationist', 'safetyist', 'skeptic'];

function synthesis(over: Record<string, unknown> = {}) {
  return {
    topic_resolution: { restated_question: 'Should we pause?', where_it_landed: 'It landed here.', what_would_resolve_it: 'Data.' },
    argument_map: ARGUMENT_MAP,
    areas_of_agreement: ['a1', 'a2', 'a3', 'a4', 'a5'].map(point => ({ point, povers: ['skeptic'] })),
    areas_of_disagreement: [
      { point: 'Does it work?', type: 'EMPIRICAL', bdi_layer: 'belief', positions: [{ pover: 'skeptic', stance: 'No.' }, { pover: 'safetyist', stance: 'Yes.' }] },
      { point: 'Is it fair?', type: 'VALUES', positions: [] },
    ],
    preferences: [{ conflict: 'Does it work?', prevails: 'C1', criterion: 'empirical_evidence', rationale: 'r' }],
    cruxes: ['c1', 'c2', 'c3', 'c4'].map(question => ({ question, type: 'EMPIRICAL' })),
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

beforeEach(() => localStorage.clear());

describe('SynthesisPanelView lead slot (t/2276)', () => {
  it('puts the lead image after the stale notice and before At a glance (Design, t/2276#1)', () => {
    mount(synthesis(), { notice: <div data-testid="notice">stale</div>, lead: <figure data-testid="lead">img</figure> });
    const notice = screen.getByTestId('notice');
    const lead = screen.getByTestId('lead');
    const conclusions = screen.getByRole('region', { name: 'At a glance' });
    expect(notice.compareDocumentPosition(lead) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(lead.compareDocumentPosition(conclusions) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
  it('renders nothing extra without a lead', () => {
    mount(synthesis(), { notice: <div data-testid="notice">stale</div> });
    expect(screen.queryByTestId('lead')).toBeNull();
  });
});

describe('SynthesisPanelView', () => {
  it('shows each dispute once with its verdict, translated labels, and no raw tags', () => {
    const { container } = mount();
    expect(screen.getByRole('heading', { name: /Does it work\?/ })).toBeTruthy();
    expect(container.querySelectorAll('[data-dispute]')).toHaveLength(2);
    // t/1679, t/1806: the first row starts open, so its verdict is on the winning camp's plain badge, not in a header chip; the reason is the line under the badge, always visible.
    expect(screen.queryByText('Skeptic stronger')).toBeNull();
    expect(screen.getAllByText('No verdict')).toHaveLength(2); // the card chip and the legend entry
    expect(screen.getByText('Skeptic · Stronger').tagName).toBe('SPAN');
    expect(container.querySelector('.syn-stronger-reason')?.textContent).toBe('Stronger: its argument cited more or better evidence.');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.querySelector('.syn-why')).toBeNull();
    expect(document.querySelector('.syn-dispute-kind')?.textContent).toBe('Beliefs: a question about what is true'); // the quiet kind line replaces the type chip, the qualifier and the sentence (t/2597)
    expect(screen.queryByText(/^A dispute about/)).toBeNull();
    expect(container.textContent).not.toMatch(/\[EMPIRICAL\]|\{belief\}|D2-skeptic/);
  });

  it('the strip legend colours each camp name and leaves the other outcomes plain (t/873)', () => {
    const { container } = mount();
    const items = [...container.querySelectorAll('.syn-legend-item')].map(li => ({
      text: li.textContent, coloured: [...li.querySelectorAll('.pov-name')].map(s =>       `${s.textContent}|${s.className}|${(s as HTMLElement).style.getPropertyValue('--camp-name')}`),
    }));
          const camp: Record<string, string> = { Accelerationist: 'acc', Safetyist: 'saf', Skeptic: 'skp' };
    const campItems = items.filter(i => Object.keys(camp).some(c => i.text!.startsWith(c)));
    expect(campItems.length).toBeGreaterThan(0);
    for (const i of campItems) {
      const name = Object.keys(camp).find(c => i.text!.startsWith(c))!;
      expect(i.coloured).toEqual([`${name}|pov-name|var(--color-${camp[name]})`]);
    }
    const others = items.filter(i => !campItems.includes(i));
    expect(others.map(i => i.text)).toContain('No verdict 1');
    for (const i of others) expect(i.coloured).toEqual([]);
  });

  it('does not render Share, Run another round or Debate this (no backing action), nor Export brief without a handler', () => {
    mount();
    for (const name of [/share/i, /export brief/i, /run another round/i, /debate this/i]) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
  });

  it('there is no Export brief button anywhere in the synthesis (t/1325 header row, t/1367 foot), and no closing line (t/1768)', () => {
    mount(synthesis());
    expect(screen.queryByRole('button', { name: /export brief/i })).toBeNull();
    expect(screen.queryByText('Synthesis of the full debate transcript.')).toBeNull();
  });

  it('a next-move card has a fixed title with no dispute text, and the full dispute in the card (t/835)', () => {
    const point = 'Above what trade size a separate model can be enforced without entrenching incumbents';
    mount(synthesis({ areas_of_disagreement: [{ point, type: 'EMPIRICAL', positions: [] }], preferences: [] }));
    expect(screen.getByText('Find a way to measure it')).toBeTruthy();
    expect(screen.getAllByText(point).length).toBeGreaterThan(1); // the dispute card and the next-move card's context
    expect(screen.queryByText(/Find a way to measure above/)).toBeNull();
  });

  it('common ground shows every point, with no Show all button (t/2706)', () => {
    mount();
    for (const t of ['a1', 'a2', 'a3', 'a4', 'a5']) expect(screen.getByText(t)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Show all|Show fewer/ })).toBeNull();
  });

  it('cruxes are numbered C1.. and all shown, with no Show more cruxes button (t/2703)', () => {
    mount();
    expect(screen.getByText('C4')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Show .*more cruxes|Show fewer/ })).toBeNull();
  });

  it('every dispute row starts open and its own toggle closes and reopens it (t/2705)', () => {
    mount();
    const rows = screen.getAllByRole('button', { name: /D\d/ }).filter(b => b.classList.contains('syn-dispute-toggle'));
    expect(rows.map(r => r.getAttribute('aria-expanded'))).toEqual(['true', 'true']);
    expect(screen.getByText('Yes.')).toBeVisible();
    fireEvent.click(rows[0]);
    expect(rows[0].getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByText('Yes.')).not.toBeVisible();
    fireEvent.click(rows[0]);
    expect(screen.getByText('Yes.')).toBeVisible();
  });

  it('there is no Open all disputes / Close all disputes button (t/2705)', () => {
    mount();
    expect(screen.queryByRole('button', { name: /all disputes/ })).toBeNull();
  });

  it('omits a section and its nav link when it has no items', () => {
    mount(synthesis({ cruxes: [], unresolved_questions: [] }));
    expect(screen.queryByRole('heading', { name: 'Cruxes' })).toBeNull();
    expect(screen.queryByRole('link', { name: /Cruxes/ })).toBeNull();
  });

  it('shows the unreadable line in place of the agreements (t/774)', () => {
    mount(synthesis({ areas_of_agreement: [], unreadable_lists: ['areas_of_agreement'] }));
    expect(screen.getByText("Agreements couldn't be read for this synthesis.")).toBeTruthy();
  });

  it('Open questions are plain text: no checkbox and no stored state (t/1817)', () => {
    mount();
    expect(document.querySelector('.syn-question input')).toBeNull();
    expect(document.querySelectorAll('.syn-question .syn-question-text').length).toBeGreaterThan(0);
    expect(screen.getByText('Who pays?').closest('li')?.className).toContain('syn-question');
    expect(localStorage.getItem('synthesisV2.questions.d1')).toBeNull();
  });

  it('a long bottom line shows whole, with no Read more (t/1813)', () => {
    mount(synthesis({ topic_resolution: { where_it_landed: 'One. Two. Three. Four here.' } }));
    expect(screen.queryByRole('button', { name: /Read (more|less)/ })).toBeNull();
    const p = document.querySelector('.syn-bottom') as HTMLElement;
    expect(p.textContent).toBe('One. Two. Three. Four here.');
    expect(p.querySelector('[hidden]')).toBeNull();
  });

  it('a find in progress shows the panel fully expanded even when collapsed', () => {
    const view = viewOf();
    const find: PanelFind = { query: 'fair', current: 0, offsets: synthesisFindOffsets(view, 'fair').offsets };
    render(<SynthesisPanelView debateId="d1" view={view} collapsed onToggleCollapsed={vi.fn()} find={find} />);
    expect(screen.getByRole('heading', { name: /Is it fair/ })).toBeTruthy();
    expect(document.querySelectorAll('mark[data-find-index]')).toHaveLength(2); // the dispute and its next-move title (the dispute tiles are gone, t/2596)
  });

});

describe('D# links (spec §13.1, t/823)', () => {
  it('clicking a D# scrolls to the dispute card and focuses its heading', () => {
    mount();
    vi.mocked(scrollWithin).mockClear();
    fireEvent.click(screen.getAllByRole('link', { name: 'D2' })[0]);
    expect(document.activeElement?.id).toBe('syn-dispute-D2');
    expect(document.activeElement?.textContent).toContain('Is it fair?');
    expect(document.querySelector('[data-dispute="D2"] .syn-dispute-toggle')?.getAttribute('aria-expanded')).toBe('true'); // the link opens its row
    expect(scrollWithin).toHaveBeenCalledWith(document.activeElement, { block: 'start' });
  });

  it('the D# references in next-move chips are links too', () => {
    mount();
    expect(screen.getAllByRole('link', { name: 'D1' }).length).toBeGreaterThanOrEqual(1); // Answers D1
    expect(screen.getAllByRole('link', { name: 'D2' }).length).toBeGreaterThanOrEqual(1);
  });
});

describe('Debate this question (spec §13.2, t/824)', () => {
  it('is not rendered without a handler', () => {
    mount();
    expect(screen.queryByRole('button', { name: /Debate this question/ })).toBeNull();
  });

  it('every open question and crux gets the button, which only opens the dialog with that question as the topic', () => {
    const onDebateTopic = vi.fn();
    mount(synthesis(), { onDebateTopic });
    expect(screen.getAllByRole('button', { name: /^Debate this question:/ })).toHaveLength(6); // the 4 cruxes and the 2 open questions (t/1768: all on the page)
    fireEvent.click(screen.getByRole('button', { name: 'Debate this question: Who pays?' }));
    expect(onDebateTopic).toHaveBeenCalledOnce();
    expect(onDebateTopic).toHaveBeenCalledWith('Who pays?');
    fireEvent.click(screen.getByRole('button', { name: 'Debate this question: c2' }));
    expect(onDebateTopic).toHaveBeenLastCalledWith('c2');
  });
});

describe('SynthesisTop placement (spec §12)', () => {
  const entry = (type: string, extra: Record<string, unknown> = {}) => ({ id: type, type, speaker: 'system', content: 'x', ...extra });
  const debate = (transcript: unknown[]) => ({ id: 'd1', active_povers: CAMPS, topic: { final: 'T' }, transcript }) as never;

  it('the panel is on by default once a concluding entry with a synthesis exists, and nothing is built before', () => {
    const concluded = debate([entry('statement'), entry('concluding', { metadata: { synthesis: synthesis() } })]);
    expect(renderHook(() => useSynthesisTop(concluded)).result.current?.view.disputes).toHaveLength(2);
    expect(renderHook(() => useSynthesisTop(debate([entry('statement')]))).result.current).toBeNull(); // still running
    expect(renderHook(() => useSynthesisTop(debate([entry('concluding', { metadata: {} })]))).result.current).toBeNull(); // failed
    // an empty or fully degraded synthesis has nothing to show: the entry keeps its own text (Quality, #5655)
    expect(renderHook(() => useSynthesisTop(debate([entry('concluding', { metadata: { synthesis: {} } })]))).result.current).toBeNull();
    expect(renderHook(() => useSynthesisTop(debate([entry('concluding', { metadata: { synthesis: { degraded: true, degraded_phases: ['extract', 'map'] } } })]))).result.current).toBeNull();
    expect(findSynthesisEntry([entry('concluding', { metadata: { synthesis: {} } }) as never])).toBeNull();
    expect(renderHook(() => useSynthesisTop(null)).result.current).toBeNull();
  });

  it('passes the transcript ids to the builder, so a position links only to a statement in this debate, and rebuilds when the transcript changes (t/848)', () => {
    const s = synthesis({ areas_of_disagreement: [{ point: 'Does it work?', type: 'EMPIRICAL', positions: [{ pover: 'skeptic', stance: 'No.', entry_id: 'statement' }] }] });
    const concluding = entry('concluding', { metadata: { synthesis: s } });
    const firstPosition = (top: ReturnType<typeof useSynthesisTop>) => top?.view.disputes[0].positions[0];
    const { result, rerender } = renderHook(({ d }) => useSynthesisTop(d), { initialProps: { d: debate([concluding]) } });
    expect(firstPosition(result.current)?.sourceEntryId).toBeUndefined(); // the statement isn't in this transcript
    rerender({ d: debate([entry('statement'), concluding]) }); // same synthesis object, new transcript
    expect(firstPosition(result.current)?.sourceEntryId).toBe('statement');
    expect(firstPosition(result.current)?.statementLabel).toBe('S1');
  });

  it('find offsets: the panel counts first and a missing panel counts nothing', () => {
    const top = { entry: entry('concluding') as never, view: viewOf() };
    expect(panelFindOffsets(top, 'fair').total).toBe(2); // the dispute, the next-move title (the tiles are gone, t/2596)
    expect(panelFindOffsets(null, 'fair').total).toBe(0);
    expect(findSynthesisEntry([entry('concluding') as never])).toBeNull();
  });
});

describe('synthesis card wording (t/1759, PI request t/1757)', () => {
  it('the card is At a glance: the text, the decisive crux on a labelled line and one tally strip; no tiles, no strip heading, no settle footnote (t/2596)', () => {
    mount();
    expect(screen.getByRole('region', { name: 'At a glance' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'At a glance' }).tagName).toBe('H3');
    expect(screen.queryByText('Bottom line')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Conclusions' })).toBeNull();
    expect(document.querySelector('.syn-tile, .syn-tiles, .syn-strip-heading')).toBeNull();
    expect(screen.queryByText(/Which camp made the stronger case/)).toBeNull();
    expect(document.querySelector('.syn-settle')).toBeNull();
    expect(screen.queryByText(/is a dispute about|are disputes about/)).toBeNull(); // the kind is on each card now
    expect(document.querySelector('.syn-tally-label')?.textContent).toBe('Stronger case, by dispute:');
  });
  it('the dispute section is What is disputed (N) and the dispute rows keep D1', () => {
    mount();
    expect(screen.getByRole('heading', { name: /^What is disputed \(2\)$/ })).toBeTruthy();
    expect(screen.queryByText(/still contested/)).toBeNull();
    expect(document.querySelector('[data-dispute="D1"]')?.textContent).toContain('D1');
  });
});

describe('the settle box as BDI sentences (t/1759, settleByLayer from t/1758)', () => {
  const rowsOf = () => [...document.querySelectorAll('.syn-settle li')].map(li => { const c = li.cloneNode(true) as HTMLElement; c.querySelectorAll('[role="tooltip"]').forEach(t => t.remove()); return c.textContent?.replace(/\s+/g, ' ').trim(); });
  it('shows no settle box when no dispute has a layer or type', () => {
    const { container } = mount(synthesis({ areas_of_disagreement: [{ point: 'Odd?', positions: [] }] }));
    expect(container.querySelector('.syn-settle')).toBeNull();
  });
});
