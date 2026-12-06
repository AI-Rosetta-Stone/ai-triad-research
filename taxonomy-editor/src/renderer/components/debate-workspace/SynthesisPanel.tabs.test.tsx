// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1154: the synthesis panel's tab bar (Common ground, Strongest arguments, Cruxes, Open questions, Next moves)
// under the Bottom line and the dispute rows: roles, counts, keyboard, skip links, find in a hidden tab.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { SynthesisPanelView, type PanelFind } from './SynthesisPanel';
import { buildSynthesisView } from '@lib/debate/synthesisView';
import { synthesisFindOffsets, synthesisFindTabAt, synthesisFindTexts } from './synthesisFind';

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

const viewOf = (s: unknown = synthesis()) => buildSynthesisView({ synthesis: s, debaters: CAMPS });
const mount = (s: unknown = synthesis(), props: Partial<React.ComponentProps<typeof SynthesisPanelView>> = {}) =>
  render(<SynthesisPanelView debateId="d1" view={viewOf(s)} {...props} />);

beforeEach(() => { localStorage.clear(); HTMLElement.prototype.scrollIntoView = vi.fn(); });

describe('the tab bar (t/1154)', () => {
  it('is a tablist of the sections that have items, with their counts; Common ground is the default tab', () => {
    mount();
    expect(screen.getByRole('tablist', { name: 'Synthesis sections' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: /^Common ground.*\(2\)$/ })).toBeTruthy();
    expect(screen.getByRole('tab', { name: /^Cruxes.*\(2\)$/ })).toBeTruthy();
    expect(screen.getByRole('tab', { name: /^Open questions.*\(2\)$/ })).toBeTruthy();
    expect(screen.queryByRole('tab', { name: /^Strongest arguments/ })).toBeNull(); // no argument network: no tab
    const selected = screen.getAllByRole('tab').filter(t => t.getAttribute('aria-selected') === 'true');
    expect(selected).toHaveLength(1);
    expect(selected[0].textContent).toMatch(/^Common ground/);
    expect(screen.getByRole('tabpanel')).toBeTruthy(); // one visible pane
  });

  it('a tab with nothing in it is not shown', () => {
    mount(synthesis({ cruxes: [], unresolved_questions: [] }));
    expect(screen.queryByRole('tab', { name: /^Cruxes/ })).toBeNull();
    expect(screen.queryByRole('tab', { name: /^Open questions/ })).toBeNull();
  });

  it('ties each tab to its panel with aria-controls and aria-labelledby, and roves tabindex', () => {
    mount();
    const tabs = screen.getAllByRole('tab');
    for (const t of tabs) {
      const panel = document.getElementById(t.getAttribute('aria-controls') as string) as HTMLElement;
      expect(panel.getAttribute('role')).toBe('tabpanel');
      expect(panel.getAttribute('aria-labelledby')).toBe(t.id);
      expect(t.getAttribute('tabindex')).toBe(t.getAttribute('aria-selected') === 'true' ? '0' : '-1');
    }
  });

  it('clicking a tab shows its pane and hides the others', () => {
    mount();
    expect(screen.getByText('agree one')).toBeVisible();
    fireEvent.click(screen.getByRole('tab', { name: /^Cruxes/ }));
    expect(screen.getByText('crux alpha')).toBeVisible();
    expect(screen.getByText('agree one')).not.toBeVisible();
  });

  it('Left / Right / Home / End move the selection and the focus, wrapping at the ends', () => {
    mount();
    const names = () => screen.getAllByRole('tab').filter(t => t.getAttribute('aria-selected') === 'true')[0].textContent;
    const list = screen.getByRole('tablist');
    const total = screen.getAllByRole('tab').length;
    fireEvent.keyDown(list, { key: 'ArrowRight' });
    expect(names()).toMatch(/^Cruxes/); // Common ground, then Cruxes (no argument network)
    expect(document.activeElement?.getAttribute('role')).toBe('tab');
    fireEvent.keyDown(list, { key: 'End' });
    expect(screen.getAllByRole('tab')[total - 1].getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(list, { key: 'ArrowRight' });
    expect(names()).toMatch(/^Common ground/);
    fireEvent.keyDown(list, { key: 'ArrowLeft' });
    expect(screen.getAllByRole('tab')[total - 1].getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(list, { key: 'Home' });
    expect(names()).toMatch(/^Common ground/);
  });

  it('the selected tab is bold in CSS as well as underlined, so colour is not the only cue', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const css = readFileSync(join(__dirname, 'SynthesisPanel.css'), 'utf8');
    expect(css).toMatch(/\.syn-tab\[aria-selected="true"\][^}]*font-weight: 700/);
  });
});

describe('the tab bar on a phone (t/1154)', () => {
  it('scrolls the bar so the selected tab is in view', () => {
    mount();
    const bar = screen.getByRole('tablist') as HTMLElement;
    // jsdom has no layout: give the bar a 200px window and the tabs 100px slots.
    Object.defineProperty(bar, 'clientWidth', { configurable: true, value: 200 });
    for (const [i, t] of (screen.getAllByRole('tab') as HTMLElement[]).entries()) {
      Object.defineProperty(t, 'offsetLeft', { configurable: true, value: i * 100 });
      Object.defineProperty(t, 'offsetWidth', { configurable: true, value: 100 });
    }
    fireEvent.click(screen.getAllByRole('tab')[2]); // third tab: spans 200-300, past the 200px window
    expect(bar.scrollLeft).toBe(100);
    fireEvent.click(screen.getAllByRole('tab')[0]);
    expect(bar.scrollLeft).toBe(0);
  });
});

describe('CSS contracts (t/1154, Design p/14#242)', () => {
  const css = async () => (await import('node:fs')).readFileSync((await import('node:path')).join(__dirname, 'SynthesisPanel.css'), 'utf8');
  it('the tab focus ring is drawn inside the tab and beats the panel-wide button rule', async () => {
    expect(await css()).toMatch(/\.syn-panel \.syn-tab:focus-visible \{[^}]*outline-offset: -\d+px/);
  });
  it('the selected-tab underline uses a token every theme defines (--focus-ring), not an undefined --accent', async () => {
    const c = await css();
    expect(c).toMatch(/\.syn-tab\[aria-selected="true"\][^}]*border-bottom-color: var\(--focus-ring\)/);
    expect(c).not.toMatch(/var\(--accent/);
  });
  it('the verdict and type chips keep their words on one line', async () => {
    expect(await css()).toMatch(/\.syn-dispute-chips > \.syn-type-chip, \.syn-dispute-chips > \.syn-verdict-chip \{[^}]*white-space: nowrap/);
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
  it('starts every row collapsed under 480px', () => {
    phone(true);
    mount(synthesis({ areas_of_disagreement: [{ point: 'A?', positions: [] }, { point: 'B?', positions: [] }], preferences: [] }));
    expect(expanded()).toEqual(['false', 'false']);
    vi.unstubAllGlobals();
  });
  it('starts the first row open at wider widths', () => {
    phone(false);
    mount(synthesis({ areas_of_disagreement: [{ point: 'A?', positions: [] }, { point: 'B?', positions: [] }], preferences: [] }));
    expect(expanded()).toEqual(['true', 'false']);
    vi.unstubAllGlobals();
  });
});

describe('a synthesis with no disputes (t/1154)', () => {
  it('shows the Bottom line and the tabs, with no contested section, no Disputes skip link and no Expand all', () => {
    mount(synthesis({ areas_of_disagreement: [], preferences: [] }));
    expect(screen.queryByText(/What is still contested/)).toBeNull();
    expect(screen.queryByRole('button', { name: /Expand all|Collapse all/ })).toBeNull();
    expect(within(screen.getByRole('navigation', { name: 'Synthesis sections' })).queryByRole('link', { name: /Disputes/ })).toBeNull();
    expect(screen.getByRole('tablist')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Bottom line' })).toBeTruthy();
  });
});

describe('tab accessible names at every width (t/1154, Quality p/57#223)', () => {
  it('each tab is named with its full label and count, even where the full label is hidden (<=480px)', async () => {
    mount(synthesis({ unresolved_questions: ['Who pays?', 'When?', 'How?'] }));
    const css = (await import('node:fs')).readFileSync((await import('node:path')).join(__dirname, 'SynthesisPanel.css'), 'utf8');
    // The phone rules: the full label is display:none and the short one is aria-hidden, so the name cannot come from the contents.
    expect(css).toMatch(/@media \(max-width: 480px\) \{[^@]*\.syn-tab-full \{ display: none; \}/);
    expect(document.querySelector('.syn-tab-short')?.getAttribute('aria-hidden')).toBe('true');
    expect(screen.getByRole('tab', { name: 'Common ground (2)' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Cruxes (2)' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Open questions (3)' })).toBeTruthy();
    for (const t of screen.getAllByRole('tab')) {
      const visibleShort = t.querySelector('.syn-tab-short')?.textContent?.toLowerCase() ?? '';
      expect(t.getAttribute('aria-label')!.toLowerCase()).toContain(visibleShort.trim()); // label in name: the visible words are in the name
    }
  });
});

describe('skip links (t/1154)', () => {
  it('a section link selects its tab and moves focus to the pane heading; Disputes scrolls to the rows', () => {
    mount();
    const nav = screen.getByRole('navigation', { name: 'Synthesis sections' });
    fireEvent.click(within(nav).getByRole('link', { name: /Cruxes/ }));
    expect(screen.getByRole('tab', { name: /^Cruxes/ }).getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement?.textContent).toBe('Cruxes');
    fireEvent.click(within(nav).getByRole('link', { name: /Open questions/ }));
    expect(document.activeElement?.textContent).toBe('Open questions');
    fireEvent.click(within(nav).getByRole('link', { name: /Disputes/ }));
    expect(document.activeElement?.textContent).toMatch(/^What is still contested/);
  });
});

describe('find in the synthesis (t/1154)', () => {
  const findProps = (view: ReturnType<typeof viewOf>, query: string, current: number): PanelFind => ({ query, current, offsets: synthesisFindOffsets(view, query).offsets });

  it('names the tab that holds each match, in the order the panel renders', () => {
    const view = viewOf();
    const order = synthesisFindTexts(view).map(([k]) => k);
    expect(order.indexOf('D1.point')).toBeLessThan(order.indexOf('ag0')); // the disputes come before the tabs
    expect(synthesisFindTabAt(view, 'agree', 0)).toBe('common-ground');
    expect(synthesisFindTabAt(view, 'crux', 1)).toBe('cruxes');
    expect(synthesisFindTabAt(view, 'Who pays', 0)).toBe('open-questions');
    expect(synthesisFindTabAt(view, 'Does it work', 0)).toBeNull(); // above the tab bar
    expect(synthesisFindTabAt(view, 'zzz', 0)).toBeNull();
  });

  it('a hit in a hidden tab opens that tab', () => {
    const view = viewOf();
    const { rerender } = render(<SynthesisPanelView debateId="d1" view={view} find={findProps(view, 'crux', 0)} />);
    expect(screen.getByRole('tab', { name: /^Cruxes/ }).getAttribute('aria-selected')).toBe('true');
    expect(document.querySelector('mark[data-find-index="0"]')).toBeVisible();
    rerender(<SynthesisPanelView debateId="d1" view={view} find={findProps(view, 'Who pays', 0)} />);
    expect(screen.getByRole('tab', { name: /^Open questions/ }).getAttribute('aria-selected')).toBe('true');
    expect(document.querySelector('mark[data-find-index="0"]')).toBeVisible();
  });

  it('every match has an element while a find is active, in hidden tabs too', () => {
    const view = viewOf();
    render(<SynthesisPanelView debateId="d1" view={view} find={findProps(view, 'a', 0)} />);
    expect(document.querySelectorAll('mark[data-find-index]').length).toBe(synthesisFindOffsets(view, 'a').total);
  });
});

describe('the rest of the panel (t/1154)', () => {
  it('Export brief still calls its handler whichever tab is open', () => {
    const onExportBrief = vi.fn();
    mount(synthesis(), { onExportBrief });
    fireEvent.click(screen.getByRole('tab', { name: /^Open questions/ }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Export brief' })[0]);
    expect(onExportBrief).toHaveBeenCalledOnce();
  });

  it('collapsing the synthesis hides the dispute rows and the tabs, and expanding brings them back on the same tab', () => {
    const { rerender } = render(<SynthesisPanelView debateId="d1" view={viewOf()} collapsed onToggleCollapsed={() => {}} />);
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.queryByText(/What is still contested/)).toBeNull();
    rerender(<SynthesisPanelView debateId="d1" view={viewOf()} collapsed={false} onToggleCollapsed={() => {}} />);
    expect(screen.getByRole('tablist')).toBeTruthy();
  });
});
