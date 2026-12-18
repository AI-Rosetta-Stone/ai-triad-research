// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/825 (spec §13.3 Strongest arguments) and t/829 (spec §13.7 crux Details) in the synthesis panel.

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { SynthesisPanelView } from './SynthesisPanel';
import { expandAllSections } from './expandAllSections.test-util';
import { buildSynthesisView } from '@lib/debate/synthesisView';
import { synthesisFindOffsets } from './synthesisFind';
import { usePreferencesStore } from '../../store/preferencesStore';
vi.mock('../../utils/scrollWithin', async (orig) => {
  const actual = await orig<typeof import('../../utils/scrollWithin')>();
  return { ...actual, scrollWithin: vi.fn(actual.scrollWithin) };
});
import { scrollWithin } from '../../utils/scrollWithin';

const CAMPS = ['accelerationist', 'safetyist', 'skeptic'];

function synthesis(over: Record<string, unknown> = {}) {
  return {
    topic_resolution: { restated_question: 'Q?', where_it_landed: 'It landed.' },
    areas_of_agreement: ['a1', 'a2', 'a3', 'a4', 'a5'].map(point => ({ point })),
    areas_of_disagreement: [
      { point: 'Does it work?', type: 'EMPIRICAL', positions: [] },
      { point: 'Is it fair?', type: 'VALUES', positions: [] },
    ],
    cruxes: ['c1', 'c2', 'c3', 'c4'].map(question => ({ question })),
    unresolved_questions: ['Who pays?', 'When?'],
    ...over,
  };
}

const nodes = [
  { id: 'A1', text: 'Accelerationist claim one', speaker: 'accelerationist', source_entry_id: 'e1', computed_strength: 0.9 },
  { id: 'S1', text: 'Safetyist claim one', speaker: 'safetyist', source_entry_id: 'e2', computed_strength: 0.8 },
  { id: 'S2', text: 'Safetyist claim two', speaker: 'safetyist', source_entry_id: 'e3', computed_strength: 0.5 },
  { id: 'K0', text: 'Skeptic claim with no edges', speaker: 'skeptic', source_entry_id: 'e4', computed_strength: 1 },
];
const edges = [
  { source: 'S1', target: 'A1', type: 'attacks' },
  { source: 'S2', target: 'A1', type: 'supports' },
  { source: 'S2', target: 'S1', type: 'supports' },
];

const viewWith = (argumentNetwork: unknown, s: unknown = synthesis()) =>
  buildSynthesisView({ synthesis: s, debaters: CAMPS, argumentNetwork: argumentNetwork as never });
/** t/1154: the strongest arguments sit in a tab; pick it when there is one. */
const withNetwork = (argumentNetwork: unknown) => {
  const r = render(<SynthesisPanelView debateId="d1" view={viewWith(argumentNetwork)} />); expandAllSections();
  const tab = screen.queryByRole('tab', { name: /^Strongest arguments/ });
  if (tab) fireEvent.click(tab);
  return r;
};

describe('Strongest arguments (spec 13.3, t/825)', () => {
  const campTab = (name: RegExp | string) => screen.getByRole('tab', { name });
  it('t/1370: one tab per camp that has arguments, in camp order, counts in parentheses; the first camp is shown; a camp with none has no tab', () => {
    withNetwork({ nodes, edges });
    const tabs = within(screen.getByRole('tablist', { name: 'Strongest arguments by camp' })).getAllByRole('tab');
    expect(tabs.map(t => t.textContent)).toEqual(['Accelerationist (1)', 'Safetyist (2)']); // Skeptic has no engaged argument
    expect(tabs.map(t => t.getAttribute('aria-selected'))).toEqual(['true', 'false']);
    expect(tabs.map(t => t.getAttribute('tabindex'))).toEqual(['0', '-1']);
    const panel = screen.getByRole('tabpanel', { name: 'Accelerationist (1)' });
    expect(within(panel).getAllByRole('listitem')).toHaveLength(1);
    expect(screen.queryByText('Safetyist claim one')).toBeNull();
    fireEvent.click(campTab('Safetyist (2)'));
    const panel2 = screen.getByRole('tabpanel', { name: 'Safetyist (2)' });
    expect(within(panel2).getAllByRole('listitem').map(li => li.querySelector('p')?.textContent)).toEqual(['Safetyist claim one', 'Safetyist claim two']);
    expect(screen.queryByText('Skeptic claim with no edges')).toBeNull();
    // the camp with no argument is named in one muted line under the switch (Design, #6112)
    expect(document.querySelector('.syn-arg-none')?.textContent).toBe('No strongest argument from Skeptic.');
  });

  it('t/1370: Left/Right/Home/End move and select with a roving tab stop', () => {
    withNetwork({ nodes, edges });
    const first = campTab('Accelerationist (1)');
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowRight' });
    expect(campTab('Safetyist (2)').getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(campTab('Safetyist (2)'));
    fireEvent.keyDown(campTab('Safetyist (2)'), { key: 'ArrowRight' }); // wraps
    expect(campTab('Accelerationist (1)').getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(campTab('Accelerationist (1)'), { key: 'End' });
    expect(campTab('Safetyist (2)').getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(campTab('Safetyist (2)'), { key: 'Home' });
    expect(campTab('Accelerationist (1)').getAttribute('aria-selected')).toBe('true');
  });

  it('t/1370: with only one camp having arguments there is no tab row, only that camp chip and its list', () => {
    const two = [nodes[0], { ...nodes[0], id: 'A2', text: 'Second accelerationist claim', source_entry_id: 'e9' }];
    const { container } = withNetwork({ nodes: two, edges: [{ source: 'A2', target: 'A1', type: 'supports' }] });
    expect(container.querySelector('[role=tablist][aria-label="Strongest arguments by camp"]')).toBeNull();
    const sec = container.querySelector('section.syn-arg-camp');
    expect(sec?.getAttribute('aria-label')).toBe('Strongest arguments: Accelerationist');
    expect(within(sec as HTMLElement).getAllByRole('listitem').length).toBeGreaterThan(0);
  });

  it('t/1370: find moves to the camp tab that holds the current match', () => {
    const view = viewWith({ nodes, edges });
    const q = 'Safetyist claim two';
    const { offsets } = synthesisFindOffsets(view, q);
    const r = render(<SynthesisPanelView debateId="d1" view={view} find={{ query: q, current: 0, offsets }} />);
    expect(r.container.querySelector('mark[data-find-index="0"]')).not.toBeNull();
    expect(screen.getByRole('tab', { name: 'Safetyist (2)' }).getAttribute('aria-selected')).toBe('true');
  });

  it('the muted line is Supported by / Challenged by, or Engages N when both are zero', () => {
    withNetwork({ nodes, edges });
    expect(screen.getByText('Supported by 1 · Challenged by 1')).toBeTruthy(); // A1
    fireEvent.click(campTab('Safetyist (2)'));
    expect(screen.getByText('Supported by 1')).toBeTruthy(); // S1, supported by S2
    expect(screen.getByText('Engages 2 other arguments')).toBeTruthy(); // S2 is only a source
  });

  it('t/2598: Show in transcript sits inside the one meta line, after the relations; with no relations the line is just the link', () => {
    withNetwork({ nodes, edges });
    const meta = [...document.querySelectorAll('.syn-arg-meta')];
    expect(meta).toHaveLength(1); // A1, the only Accelerationist argument
    expect(meta[0].querySelector('.syn-arg-meta-text')?.textContent).toBe('Supported by 1 · Challenged by 1');
    expect(meta[0].querySelector('a.syn-arg-link')?.textContent).toBe('Show in transcript');
    expect(document.querySelectorAll('.syn-arg > a')).toHaveLength(0); // nothing outside the line
  });

  it('t/2598: a camp shows its first 2 arguments, then Show 1 more; Show fewer folds back', () => {
    const many = [0, 1, 2].map(i => ({ id: `B${i}`, text: `Safetyist argument ${i}`, speaker: 'safetyist', source_entry_id: `eb${i}`, computed_strength: 0.9 - i / 10 }));
    withNetwork({ nodes: [...many, nodes[0]], edges: [{ source: 'B0', target: 'A1', type: 'attacks' }, { source: 'B1', target: 'B2', type: 'supports' }, { source: 'B2', target: 'B0', type: 'supports' }] });
    fireEvent.click(campTab(/^Safetyist/));
    const panel = screen.getByRole('tabpanel', { name: /^Safetyist/ });
    expect(within(panel).getAllByRole('listitem')).toHaveLength(2);
    fireEvent.click(within(panel).getByRole('button', { name: 'Show 1 more' }));
    expect(within(panel).getAllByRole('listitem')).toHaveLength(3);
    fireEvent.click(within(panel).getByRole('button', { name: 'Show fewer' }));
    expect(within(panel).getAllByRole('listitem')).toHaveLength(2);
  });

  it('Show in transcript scrolls to the source statement and its link names the claim', () => {
    withNetwork({ nodes, edges });
    const target = document.createElement('div');
    target.id = 'debate-entry-e1';
    document.body.appendChild(target);
    vi.mocked(scrollWithin).mockClear();
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => { cb(0); return 0; }); // t/848: scrolls after a frame
    fireEvent.click(screen.getByRole('link', { name: 'Show in transcript: Accelerationist claim one' }));
    raf.mockRestore();
    // t/2523: the test card has no text to match, so the whole card is shown and outlined, with the note.
    expect(target.classList.contains('stmt-landed')).toBe(true);
    expect(target.querySelector('.debate-reveal-note')).not.toBeNull();
    target.remove();
  });

  it('the section and its nav link are hidden without a network or without engaged nodes', () => {
    const { unmount } = withNetwork(undefined);
    expect(screen.queryByRole('heading', { name: 'Strongest arguments' })).toBeNull();
    expect(screen.queryByRole('link', { name: /Strongest arguments/ })).toBeNull();
    unmount();
    withNetwork({ nodes, edges: [] });
    expect(screen.queryByRole('heading', { name: 'Strongest arguments' })).toBeNull();
  });

  it('is a section between Common ground and Cruxes (t/1768)', () => {
    withNetwork({ nodes, edges });
    expect([...document.querySelectorAll('[data-syn-section]')].map(e => e.getAttribute('data-syn-section')).slice(0, 3)).toEqual(['common-ground', 'strongest-arguments', 'cruxes']);
  });

  it('find reaches the argument text', () => {
    const view = viewWith({ nodes, edges });
    const { total, offsets } = synthesisFindOffsets(view, 'claim two');
    expect(total).toBe(1);
    render(<SynthesisPanelView debateId="d1" view={view} find={{ query: 'claim two', current: 0, offsets }} />);
    expect(document.querySelectorAll('mark[data-find-index]')).toHaveLength(1);
  });
});

describe('Crux details (spec 13.7, t/829)', () => {
  const cruxes = [
    { question: 'Both?', type: 'EMPIRICAL', if_yes: 'The safetyist position weakens.', if_no: 'The skeptic position weakens.' },
    { question: 'Only yes?', type: 'VALUES', if_yes: 'Only the yes line.' },
    { question: 'Neither?', type: 'VALUES' },
  ];
  const mountCruxes = (list: unknown[]) => {
    const r = render(<SynthesisPanelView debateId="d1" view={viewWith(undefined, synthesis({ cruxes: list }))} />); expandAllSections();
    return r;
  };

  it('shows Details only where a field exists, with the lines in order and aria-expanded', () => {
    mountCruxes(cruxes);
    expect(screen.getAllByRole('button', { name: / details$/ })).toHaveLength(2);
    const first = screen.getAllByRole('button', { name: / details$/ })[0];
    expect(first.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(first);
    expect(first.getAttribute('aria-expanded')).toBe('true');
    const body = document.getElementById(first.getAttribute('aria-controls') as string) as HTMLElement;
    expect(Array.from(body.querySelectorAll('p')).map(p => p.textContent)).toEqual([
      'If yes: The safetyist position weakens.', 'If no: The skeptic position weakens.',
    ]);
    const second = screen.getAllByRole('button', { name: / details$/ })[1];
    fireEvent.click(second);
    const body2 = document.getElementById(second.getAttribute('aria-controls') as string) as HTMLElement;
    expect(Array.from(body2.querySelectorAll('p')).map(p => p.textContent)).toEqual(['If yes: Only the yes line.']);
  });

  it('the label row is the expand control: no Details button, name = visible label + " details" (t/1366)', () => {
    mountCruxes(cruxes);
    expect(screen.queryByText(/^Details/)).toBeNull();
    const toggle = screen.getAllByRole('button', { name: / details$/ })[0];
    const parts = [...toggle.querySelectorAll('.syn-crux-n, .syn-type-chip')].map(e => e.textContent);
    expect(toggle.getAttribute('aria-label')).toBe(`${parts.join(' ')} details`); // WCAG 2.5.3: the name contains the visible text
    expect(toggle.querySelector('.syn-crux-n')).not.toBeNull();
    expect(toggle.closest('.syn-crux')?.querySelector('.syn-crux-actions')).not.toBeNull(); // the actions row is outside the toggle and the closed part
  });

  it('a find match inside a collapsed Details opens it', () => {
    const view = viewWith(undefined, synthesis({ cruxes }));
    const { offsets } = synthesisFindOffsets(view, 'skeptic position');
    render(<SynthesisPanelView debateId="d1" view={view} find={{ query: 'skeptic position', current: 0, offsets }} />);
    expect(document.querySelectorAll('mark[data-find-index]')).toHaveLength(1);
  });

  it('Show fewer resets every open Details', () => {
    mountCruxes([...cruxes, { question: 'Fourth?', if_yes: 'y4' }]);
    fireEvent.click(screen.getByRole('button', { name: 'Show 1 more cruxes' }));
    const btn = screen.getAllByRole('button', { name: / details$/ })[0];
    fireEvent.click(btn);
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Show fewer' }));
    expect(screen.getAllByRole('button', { name: / details$/ })[0].getAttribute('aria-expanded')).toBe('false');
  });
});

describe('t/2598 meta line separator (Design p/14#726, CSS)', () => {
  it('the middle dot trails the relations text, so a wrapped line never begins with it', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const css = readFileSync(resolve(__dirname, 'SynthesisPanel.css'), 'utf8');
    expect(/\.syn-arg-meta-text::after\s*\{[^}]*content:\s*" \\00b7"/.test(css)).toBe(true);
    expect(/\.syn-arg-link::before/.test(css)).toBe(false);
  });
});

describe('t/2598 What this drew on sits in the meta line (Quality on #7923)', () => {
  const transcript = [{ id: 'e1', timestamp: 't', type: 'statement', speaker: 'accelerationist', content: 'x', taxonomy_refs: [{ node_id: 'n1', label: 'Node 1', relevance: 'why', relevance_score: 1 }] }];
  const mountWith = (mode: 'advanced' | 'simple') => {
    usePreferencesStore.setState({ viewMode: mode });
    const r = render(<SynthesisPanelView debateId="d1" view={viewWith({ nodes, edges })} transcript={transcript as never} />);
    expandAllSections();
    return r;
  };
  it('Advanced: the link is inside .syn-arg-meta; Simple: it is absent', () => {
    const adv = mountWith('advanced');
    expect(adv.container.querySelector('.syn-arg-meta .syn-drew-link')).not.toBeNull();
    adv.unmount();
    const simple = mountWith('simple');
    expect(simple.container.querySelector('.syn-drew-link')).toBeNull();
    usePreferencesStore.setState({ viewMode: 'advanced' });
  });
});
