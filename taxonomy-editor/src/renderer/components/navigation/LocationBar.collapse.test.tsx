// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1767 (docs/ux/debate-three-views.md §7): the bar's overflow behaviour for the PI's 5-crumb example, Debate > title > Brief > Cross examination > Round 2.
// jsdom has no layout, so the crumbs get the natural widths of a real bar (scrollWidth), the bar gets a width (clientWidth) and a ResizeObserver stub re-runs the fit.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within, act, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { LocationBar } from './LocationBar';

const { record } = vi.hoisted(() => ({ record: vi.fn() }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));
import type { Crumb } from '../../navigation/types';

// natural content widths, separator excluded (the hook adds 8 px of separator margin; jsdom reports a 0 px icon)
const NATURAL: Record<string, number> = { Debate: 52, 'A long debate title about open weights': 292, Brief: 62, 'Cross examination': 152, 'Round 2': 90 };
let barWidth = 1000;
let observers: Array<() => void> = [];

beforeEach(() => {
  record.mockClear();
  barWidth = 1000;
  observers = [];
  vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { observers.push(cb); } observe() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return NATURAL[this.textContent ?? ''] ?? 0;
  });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('nav-locbar-crumbs') ? barWidth + 6 : 0; // 6 = the gap the hook keeps after the tool icon
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const onBrief = vi.fn();
const onGroup = vi.fn();
const crumbs = (): Crumb[] => [
  { text: 'Debate', href: '/debate' },
  { text: 'A long debate title about open weights' },
  { key: 'view', text: 'Brief', onSelect: onBrief },
  { key: 'group', text: 'Cross examination', onSelect: onGroup },
  { key: 'section', text: 'Round 2' },
];
const shown = () => within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getAllByRole('listitem').map(li => li.textContent);
const resize = (w: number) => { barWidth = w; act(() => { observers.forEach(cb => cb()); }); };
const renderBar = () => render(<LocationBar crumbs={crumbs()} subStart={2} tool="debate" onUp={vi.fn()} />);

describe('the 5-crumb breadcrumb at different widths (t/1767 §7)', () => {
  it('wide: every crumb shows, nothing is capped or folded', () => {
    renderBar();
    expect(shown()).toEqual(['Debate', 'A long debate title about open weights', 'Brief', 'Cross examination', 'Round 2']);
    expect(document.querySelector('.nav-locbar-capped')).toBeNull();
    expect(screen.queryByRole('button', { name: 'More of the breadcrumb' })).toBeNull();
  });

  it('a little narrow: only the title is capped (its li carries --crumb-max)', () => {
    barWidth = 640; // total natural = 60 + 300 + 70 + 160 + 90 = 680
    renderBar();
    expect(shown()).toHaveLength(5);
    const capped = document.querySelectorAll('.nav-locbar-capped');
    expect(capped).toHaveLength(1);
    expect(capped[0].textContent).toBe('A long debate title about open weights');
    expect((capped[0] as HTMLElement).style.getPropertyValue('--crumb-max')).toBe(`${300 - 40 - 24}px`);
  });

  it('narrower: the group is capped after the title is at its minimum', () => {
    barWidth = 430;
    renderBar();
    const capped = Array.from(document.querySelectorAll('.nav-locbar-capped')).map(li => li.textContent);
    expect(capped).toEqual(['A long debate title about open weights', 'Cross examination']);
    expect(shown()).toHaveLength(5);
  });

  it('narrowest: Brief and Cross examination fold into … ; Debate and the deepest crumb stay, the deepest keeps aria-current', () => {
    barWidth = 330;
    renderBar();
    expect(shown()).toEqual(['Debate', 'A long debate title about open weights', '…', 'Round 2']);
    expect(screen.getByText('Round 2').closest('li')).toHaveAttribute('aria-current', 'location');
    expect(screen.queryByRole('button', { name: 'Brief' })).toBeNull();
  });

  it('a folded crumb whose key changes keeps the fold: it is not measured as 0 and the plan does not go FULL (TL review of #6527)', () => {
    barWidth = 330;
    NATURAL.Direct = 152;
    const { rerender } = renderBar();
    expect(shown()).toEqual(['Debate', 'A long debate title about open weights', '…', 'Round 2']);
    rerender(<LocationBar crumbs={crumbs().map(c => (c.key === 'group' ? { ...c, key: 'group2', text: 'Direct' } : c))} subStart={2} tool="debate" onUp={vi.fn()} />);
    expect(shown()).toEqual(['Debate', 'A long debate title about open weights', '…', 'Round 2']);
    delete NATURAL.Direct;
  });

  it('the folded-crumb fallback warns once per trail, however often the bar re-measures', () => {
    barWidth = 330;
    NATURAL.Direct = 152;
    const { rerender } = renderBar();
    const warns = () => record.mock.calls.filter(([e]) => e.component === 'breadcrumbFit' && e.level === 'warn');
    expect(warns()).toHaveLength(0); // every crumb was measured
    const rekeyed = () => <LocationBar crumbs={crumbs().map(c => (c.key === 'group' ? { ...c, key: 'group2', text: 'Direct' } : c))} subStart={2} tool="debate" onUp={vi.fn()} />;
    rerender(rekeyed());
    expect(warns()).toHaveLength(1); // not dropped
    resize(310);
    resize(300);
    rerender(rekeyed());
    expect(warns()).toHaveLength(1); // not repeated
    delete NATURAL.Direct;
  });

  it('narrower still: the title cannot keep its 12 characters, so it folds into … with the view and group (t/1791)', async () => {
    barWidth = 300;
    renderBar();
    expect(shown()).toEqual(['Debate', '…', 'Round 2']);
    expect(screen.getByText('Round 2').closest('li')).toHaveAttribute('aria-current', 'location');
    await userEvent.click(screen.getByRole('button', { name: 'More of the breadcrumb' }));
    expect(within(screen.getByRole('menu')).getAllByRole('menuitem').map(i => i.textContent)).toEqual(['A long debate title about open weights', 'Brief', 'Cross examination']);
  });

  it('a bar already folded with the title at its natural width folds the title when it narrows further (the plan fields match until titleFolded)', async () => {
    // a wide group crumb: folding view+group alone makes room for the whole title, so the first plan is {titleMax null, groupMax null, collapsed true}
    NATURAL['A short title'] = 150;
    NATURAL['A very wide group crumb name'] = 400;
    const wide: Crumb[] = [crumbs()[0], { text: 'A short title' }, crumbs()[2], { key: 'group', text: 'A very wide group crumb name', onSelect: onGroup }, crumbs()[4]];
    barWidth = 380;
    render(<LocationBar crumbs={wide} subStart={2} tool="debate" onUp={vi.fn()} />);
    expect(shown()).toEqual(['Debate', 'A short title', '…', 'Round 2']);
    resize(300);
    expect(shown()).toEqual(['Debate', '…', 'Round 2']);
    await userEvent.click(screen.getByRole('button', { name: 'More of the breadcrumb' }));
    expect(within(screen.getByRole('menu')).getAllByRole('menuitem').map(i => i.textContent)).toEqual(['A short title', 'Brief', 'A very wide group crumb name']);
    delete NATURAL['A short title'];
    delete NATURAL['A very wide group crumb name'];
  });

  it('no view or group (Debate > title > deepest): the title alone folds, and the menu holds just the title', async () => {
    barWidth = 200;
    render(<LocationBar crumbs={[crumbs()[0], crumbs()[1], crumbs()[4]]} subStart={2} tool="debate" onUp={vi.fn()} />);
    expect(shown()).toEqual(['Debate', '…', 'Round 2']);
    await userEvent.click(screen.getByRole('button', { name: 'More of the breadcrumb' }));
    expect(within(screen.getByRole('menu')).getAllByRole('menuitem').map(i => i.textContent)).toEqual(['A long debate title about open weights']);
  });

  it('widening again unfolds them', () => {
    barWidth = 330;
    renderBar();
    resize(1000);
    expect(shown()).toHaveLength(5);
    expect(screen.queryByRole('button', { name: 'More of the breadcrumb' })).toBeNull();
  });
});

describe('the … menu (t/1767 §7 step 3)', () => {
  const folded = () => { barWidth = 330; return renderBar(); };

  it('is a menu button: aria-haspopup, aria-expanded toggles, it lists the folded crumbs as menu items', async () => {
    folded();
    const more = screen.getByRole('button', { name: 'More of the breadcrumb' });
    expect(more).toHaveAttribute('aria-haspopup', 'menu');
    expect(more).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(more);
    expect(more).toHaveAttribute('aria-expanded', 'true');
    const items = within(screen.getByRole('menu', { name: 'Breadcrumb' })).getAllByRole('menuitem');
    expect(items.map(i => i.textContent)).toEqual(['Brief', 'Cross examination']);
    expect(document.activeElement).toBe(items[0]);
  });

  it('a folded crumb with an href goes up through onUp; one with no action is inert (aria-disabled) and keeps the menu open (t/1851)', async () => {
    const onUp = vi.fn();
    const withHref: Crumb[] = [crumbs()[0], crumbs()[1], crumbs()[2], { key: 'group', text: 'Cross examination', href: '/g' }, crumbs()[4]];
    barWidth = 300;
    render(<LocationBar crumbs={withHref} tool="debate" onUp={onUp} subStart={2} />);
    await userEvent.click(screen.getByRole('button', { name: 'More of the breadcrumb' }));
    const plain = screen.getByRole('menuitem', { name: 'A long debate title about open weights' });
    expect(plain).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(plain);
    expect(screen.getByRole('menu')).toBeInTheDocument();
    expect(onUp).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('menuitem', { name: 'Cross examination' }));
    expect(onUp).toHaveBeenCalledWith('/g');
  });

  it('choosing an item runs its onSelect, closes the menu and returns focus to …', async () => {
    onBrief.mockClear();
    folded();
    const more = screen.getByRole('button', { name: 'More of the breadcrumb' });
    await userEvent.click(more);
    await userEvent.click(screen.getByRole('menuitem', { name: 'Brief' }));
    expect(onBrief).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(more);
  });

  it('Enter on the focused item selects it; arrows and Home/End move; Escape closes and returns focus', async () => {
    onGroup.mockClear();
    folded();
    const more = screen.getByRole('button', { name: 'More of the breadcrumb' });
    await userEvent.click(more);
    await userEvent.keyboard('{ArrowDown}');
    expect(document.activeElement).toHaveTextContent('Cross examination');
    await userEvent.keyboard('{ArrowDown}');
    expect(document.activeElement).toHaveTextContent('Brief'); // wraps
    await userEvent.keyboard('{End}');
    expect(document.activeElement).toHaveTextContent('Cross examination');
    await userEvent.keyboard('{Enter}');
    expect(onGroup).toHaveBeenCalledTimes(1);
    await userEvent.click(more);
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(more);
  });

  it('a click outside closes it without moving focus back', async () => {
    folded();
    await userEvent.click(screen.getByRole('button', { name: 'More of the breadcrumb' }));
    await userEvent.click(document.body);
    expect(screen.queryByRole('menu')).toBeNull();
  });
});

describe('without sub-crumbs nothing changes (t/1767)', () => {
  it('a place-only trail is not capped or folded at any width', () => {
    barWidth = 120;
    render(<LocationBar crumbs={[{ text: 'Debate', href: '/debate' }, { text: 'A long debate title about open weights' }]} tool="debate" onUp={vi.fn()} />);
    expect(document.querySelector('.nav-locbar-capped')).toBeNull();
    expect(screen.queryByRole('button', { name: 'More of the breadcrumb' })).toBeNull();
  });
});

describe('what gives way when the plan misses (t/1768, DW p/13#496)', () => {
  it('only the title and group crumbs carry the yields class: the view and deepest crumbs never shrink', () => {
    renderBar();
    const yields = Array.from(document.querySelectorAll('.nav-locbar-yields')).map(li => (li as HTMLElement).dataset.crumb?.split('\u0001')[1]);
    expect(yields).toEqual(['A long debate title about open weights', 'Cross examination']);
  });

  it('the stylesheet lets only .nav-locbar-yields shrink inside a sub-trail', () => {
    const css = readFileSync(resolve(__dirname, 'LocationBar.css'), 'utf8');
    expect(css).toMatch(/\.nav-locbar-has-sub \.nav-locbar-crumb,\s*\.nav-locbar-has-sub \.nav-locbar-current\s*\{\s*flex-shrink: 0;/);
    expect(css).toMatch(/\.nav-locbar-has-sub \.nav-locbar-crumb\.nav-locbar-yields\s*\{\s*flex-shrink: 1;/);
  });
});
