// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/809: the synthesis panel v2 renders the view-model: sections, nav, expanders, no raw tags,
// no controls without a backing action, saved checkbox state, collapse, skip link, find, the
// top-of-page pointer row and the default-off switch (spec §3-§8, §12).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within, renderHook, cleanup } from '@testing-library/react';
import { SynthesisPanelView, type PanelFind } from './SynthesisPanel';
import { SynthesisTop, useSynthesisTop, findSynthesisEntry, panelFindOffsets } from './SynthesisTop';
import { buildSynthesisView } from '@lib/debate/synthesisView';
import { synthesisFindOffsets } from './synthesisFind';
vi.mock('../../utils/scrollWithin', async (orig) => {
  const actual = await orig<typeof import('../../utils/scrollWithin')>();
  return { ...actual, scrollWithin: vi.fn(actual.scrollWithin) };
});
import { scrollWithin } from '../../utils/scrollWithin';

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

const viewOf = (s: unknown = synthesis()) => buildSynthesisView({ synthesis: s, debaters: CAMPS });
const mount = (s: unknown = synthesis(), props: Partial<React.ComponentProps<typeof SynthesisPanelView>> = {}) =>
  render(<SynthesisPanelView debateId="d1" view={viewOf(s)} {...props} />);

beforeEach(() => localStorage.clear());

describe('SynthesisPanelView', () => {
  it('shows each dispute once with its verdict, translated labels, and no raw tags', () => {
    const { container } = mount();
    expect(screen.getByRole('heading', { name: /Does it work\?/ })).toBeTruthy();
    expect(container.querySelectorAll('[data-dispute]')).toHaveLength(2);
    // t/1679: the first row starts open, so its verdict is on the winning position's pill, not in a header chip; the reason is in that pill's popover.
    expect(screen.queryByText('Skeptic stronger')).toBeNull();
    expect(screen.getAllByText('No verdict')).toHaveLength(2); // the card chip and the legend entry
    fireEvent.click(screen.getByRole('button', { name: /Skeptic · Stronger/ }));
    const dialog = screen.getByRole('dialog', { name: "Why the Skeptic's argument was stronger" });
    expect(dialog.querySelector('.syn-reason-body')?.textContent).toBe('Its argument cited more or better evidence.');
    expect(dialog.querySelector('.pov-name.pov-skp')?.textContent).toBe("Skeptic's"); // t/846
    expect(document.querySelector('.syn-why')).toBeNull();
    expect(screen.getByText("about what's true").closest('.syn-dispute-chips')).not.toBeNull(); // the qualifier sits with the chips
    expect(container.textContent).not.toMatch(/\[EMPIRICAL\]|\{belief\}|D2-skeptic/);
  });

  it('the outcome strip names the heading as a model assessment and spells out each outcome', () => {
    mount();
    expect(screen.getByText(/Which camp made the stronger case \(model.s assessment\)/)).toBeTruthy();
    expect(screen.getByRole('group', { name: 'D1: Skeptic stronger. D2: no verdict.' })).toBeTruthy();
  });

  it('the strip legend colours each camp name and leaves the other outcomes plain (t/873)', () => {
    const { container } = mount();
    const items = [...container.querySelectorAll('.syn-legend-item')].map(li => ({
      text: li.textContent, coloured: [...li.querySelectorAll('.pov-name')].map(s => `${s.textContent}|${s.className}`),
    }));
    const camp: Record<string, string> = { Accelerationist: 'pov-acc', Safetyist: 'pov-saf', Skeptic: 'pov-skp' };
    const campItems = items.filter(i => Object.keys(camp).some(c => i.text!.startsWith(c)));
    expect(campItems.length).toBeGreaterThan(0);
    for (const i of campItems) {
      const name = Object.keys(camp).find(c => i.text!.startsWith(c))!;
      expect(i.coloured).toEqual([`${name}|pov-name ${camp[name]}`]);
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

  it('common ground shows 3 then Show all N points with aria-expanded', () => {
    mount();
    expect(screen.queryByText('a4')).toBeNull();
    const btn = screen.getByRole('button', { name: 'Show all 5 points' });
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(btn);
    expect(screen.getByText('a5')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Show fewer' }).getAttribute('aria-expanded')).toBe('true');
  });

  it('cruxes are numbered C1.. and capped at 3 with Show N more cruxes', () => {
    mount();
    expect(screen.getByText('C3')).toBeTruthy();
    expect(screen.queryByText('C4')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show 1 more cruxes' }));
    expect(screen.getByText('C4')).toBeTruthy();
  });

  it('a dispute row opens to show both sides in place; the first row starts open (t/1154)', () => {
    mount();
    const rows = screen.getAllByRole('button', { name: /D\d/ }).filter(b => b.classList.contains('syn-dispute-toggle'));
    expect(rows.map(r => r.getAttribute('aria-expanded'))).toEqual(['true', 'false']);
    expect(screen.getByText('Yes.')).toBeVisible();
    fireEvent.click(rows[0]);
    expect(rows[0].getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByText('Yes.')).not.toBeVisible();
    fireEvent.click(rows[0]);
    expect(screen.getByText('Yes.')).toBeVisible();
  });

  it('Expand all / Collapse all open and close every dispute row', () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Expand all' }));
    expect(document.querySelectorAll('.syn-dispute-toggle[aria-expanded="true"]')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Collapse all' }));
    expect(document.querySelectorAll('.syn-dispute-toggle[aria-expanded="true"]')).toHaveLength(0);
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

  it('open-question checkboxes are labelled and their state is saved by debate id', () => {
    const { unmount } = mount();
    const box = screen.getByLabelText('Who pays?') as HTMLInputElement;
    expect(box.checked).toBe(false);
    fireEvent.click(box);
    expect(JSON.parse(localStorage.getItem('synthesisV2.questions.d1') as string)).toEqual(['Q1']);
    unmount();
    mount();
    expect((screen.getByLabelText('Who pays?') as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('When?') as HTMLInputElement).checked).toBe(false);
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
    expect(document.querySelectorAll('mark[data-find-index]')).toHaveLength(2) // the dispute and its next-move title;
  });

});

describe('D# links (spec §13.1, t/823)', () => {
  it('each strip segment is a link to its dispute, with the full question as its tooltip', () => {
    mount();
    const nav = screen.getByRole('group', { name: /D1:/ });
    const link = within(nav).getByRole('link', { name: 'Dispute D1' });
    expect(link.getAttribute('href')).toBe('#syn-dispute-D1');
    const tip = document.getElementById(link.getAttribute('aria-describedby') as string) as HTMLElement;
    expect(tip.getAttribute('role')).toBe('tooltip');
    expect(tip.textContent).toBe('Does it work?');
  });

  it('clicking a D# scrolls to the dispute card and focuses its heading', () => {
    mount();
    vi.mocked(scrollWithin).mockClear();
    fireEvent.click(within(screen.getByRole('group', { name: /D1:/ })).getByRole('link', { name: 'Dispute D2' }));
    expect(document.activeElement?.id).toBe('syn-dispute-D2');
    expect(document.activeElement?.textContent).toContain('Is it fair?');
    expect(document.querySelector('[data-dispute="D2"] .syn-dispute-toggle')?.getAttribute('aria-expanded')).toBe('true'); // the link opens its row
    expect(scrollWithin).toHaveBeenCalledWith(document.activeElement, { block: 'start' });
  });

  it('the D# references in settle rows and next-move chips are links too', () => {
    mount();
    expect(screen.getAllByRole('link', { name: 'D1' }).length).toBeGreaterThanOrEqual(2); // settle row, Answers D1 (the strip's own link reads 'Dispute D1')
    expect(screen.getAllByRole('link', { name: 'D2' }).length).toBeGreaterThanOrEqual(2);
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
    fireEvent.click(screen.getByRole('button', { name: 'Show 1 more cruxes' }));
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
    expect(panelFindOffsets(top, 'fair').total).toBe(2);
    expect(panelFindOffsets(null, 'fair').total).toBe(0);
    expect(findSynthesisEntry([entry('concluding') as never])).toBeNull();
  });
});

describe('synthesis card wording (t/1759, PI request t/1757)', () => {
  it('the card is Conclusions, with a Disputes label above the strip and strip segments reading Dispute D1', () => {
    mount();
    expect(screen.getByRole('region', { name: 'Conclusions' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Conclusions' }).tagName).toBe('H3');
    expect(screen.queryByText('Bottom line')).toBeNull();
    const label = screen.getByRole('heading', { name: 'Disputes' });
    expect(label.tagName).toBe('H4');
    const strip = document.querySelector('.syn-strip') as HTMLElement;
    expect(label.compareDocumentPosition(strip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy(); // the label sits above the strip
    expect(label.nextElementSibling).toBe(strip);
    expect([...strip.querySelectorAll('.syn-seg .syn-ref-link')].map(a => a.textContent)).toEqual(['Dispute D1', 'Dispute D2']);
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
  it('one sentence per layer: singular for one dispute, plural for several, the layer in bold, no heading, chip or arrow', () => {
    const s = synthesis({
      areas_of_disagreement: [
        { point: 'Does it work?', type: 'EMPIRICAL', bdi_layer: 'belief', positions: [] },
        { point: 'Is it fair?', type: 'VALUES', positions: [] },
        { point: 'Is it safe?', type: 'EMPIRICAL', positions: [] },
      ],
    });
    const { container } = mount(s);
    expect(rowsOf()).toEqual([
      '(D1, D3) are disputes about beliefs which can be resolved via new evidence',
      '(D2) is a dispute about desires which can be resolved via a judgment call',
    ]);
    expect([...container.querySelectorAll('.syn-settle strong')].map(b => b.textContent)).toEqual(['beliefs', 'desires']);
    expect(screen.queryByText('What it takes to settle them')).toBeNull();
    expect(container.querySelector('.syn-settle .syn-type-chip')).toBeNull();
    expect(container.querySelector('.syn-settle')?.textContent).not.toContain('→');
  });
  it('the dispute ids in a sentence are links that jump to the dispute', () => {
    mount();
    vi.mocked(scrollWithin).mockClear();
    const link = within(document.querySelector('.syn-settle') as HTMLElement).getByRole('link', { name: 'D2' });
    fireEvent.click(link);
    expect(document.activeElement?.id).toBe('syn-dispute-D2');
  });
  it('shows no settle box when no dispute has a layer or type', () => {
    const { container } = mount(synthesis({ areas_of_disagreement: [{ point: 'Odd?', positions: [] }] }));
    expect(container.querySelector('.syn-settle')).toBeNull();
  });
});

describe('strip segments with four or more disputes under 480 px (Design p/14#477)', () => {
  const dispute = (point: string) => ({ point, type: 'EMPIRICAL', positions: [] });
  // (the fixture's preference row adds a fifth dispute row for 'Does it work?'; any count of four or more will do)
  const four = () => synthesis({ areas_of_disagreement: ['One?', 'Two?', 'Three?', 'Four?'].map(dispute) });
  const setWidth = (narrow: boolean) => {
    window.matchMedia = ((q: string) => ({ matches: narrow && q.includes('max-width'), media: q, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => false })) as never;
  };
  const labels = () => [...document.querySelectorAll('.syn-seg .syn-ref-link')].map(a => [a.textContent, a.getAttribute('aria-label'), a.getAttribute('title')]);
  it('reads D1.. for every segment, with the full name kept in the link name and title', () => {
    setWidth(true); mount(four());
    expect(labels()).toEqual(['D1', 'D2', 'D3', 'D4', 'D5'].map(d => [d, `Dispute ${d}`, `Dispute ${d}`]));
  });
  it('keeps Dispute D1.. when the window is wide, or when there are fewer than four disputes', () => {
    setWidth(false); const wide = mount(four());
    expect(labels().map(l => l[0])).toEqual(['Dispute D1', 'Dispute D2', 'Dispute D3', 'Dispute D4', 'Dispute D5']);
    wide.unmount();
    setWidth(true); mount();
    expect(labels().map(l => l[0])).toEqual(['Dispute D1', 'Dispute D2']);
  });
});

describe('strip label edges and settle sentences (t/1759 follow-ups, Quality on #6518, t/1768#3)', () => {
  const dispute = (point: string, extra: Record<string, unknown> = {}) => ({ point, type: 'EMPIRICAL', positions: [], ...extra });
  const withN = (n: number) => synthesis({ areas_of_disagreement: Array.from({ length: n }, (_, i) => dispute(`Q${i}?`)), preferences: [] });
  const setWidth = (px: number) => {
    window.matchMedia = ((q: string) => {
      const max = /max-width:\s*(\d+)px/.exec(q);
      return { matches: !!max && px <= Number(max[1]), media: q, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => false };
    }) as never;
  };
  const segTexts = () => [...document.querySelectorAll('.syn-seg .syn-ref-link')].map(a => a.textContent);
  it('three disputes keep Dispute D1.. under 480 px; four switch to D1..; both sides of the 4 edge', () => {
    setWidth(390);
    mount(withN(3));
    expect(segTexts()).toEqual(['Dispute D1', 'Dispute D2', 'Dispute D3']);
    cleanup();
    mount(withN(4));
    expect(segTexts()).toEqual(['D1', 'D2', 'D3', 'D4']);
  });
  it('479 px is under the breakpoint and 480 px is not', () => {
    setWidth(479);
    mount(withN(4));
    expect(segTexts()[0]).toBe('D1');
    cleanup();
    setWidth(480);
    mount(withN(4));
    expect(segTexts()[0]).toBe('Dispute D1');
  });
  it('the long label carries no aria-label or title of its own; the short one carries the full name', () => {
    setWidth(1000);
    mount(withN(4));
    const link = document.querySelector('.syn-seg .syn-ref-link') as HTMLElement;
    expect(link.getAttribute('aria-label')).toBeNull();
    expect(link.getAttribute('title')).toBeNull();
    cleanup();
    setWidth(390);
    mount(withN(4));
    const short = document.querySelector('.syn-seg .syn-ref-link') as HTMLElement;
    expect([short.getAttribute('aria-label'), short.getAttribute('title')]).toEqual(['Dispute D1', 'Dispute D1']);
  });
  it('a dispute with a bdi_layer but no type is in the settle sentences, under its layer', () => {
    mount(synthesis({ areas_of_disagreement: [{ point: 'Layered?', bdi_layer: 'intention', positions: [] }], preferences: [] }));
    const sentence = document.querySelector('.syn-settle li')?.textContent ?? '';
    expect(sentence).toContain('is a dispute about intentions');
    expect(sentence).toContain("which can be resolved via a comparison of the plans' costs and risks");
  });
});
