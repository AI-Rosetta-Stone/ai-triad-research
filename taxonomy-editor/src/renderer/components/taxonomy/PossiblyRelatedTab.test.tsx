// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2513 (t/2509; Design t/2514#2/#3): the Possibly related tab: table and columns, the pop-out BDI card (t/2579), How, the same-camp group, and the loading/empty/error states.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
const NODES = new Map<string, Record<string, unknown>>([
  ['saf-beliefs-002', { id: 'saf-beliefs-002', label: 'Evaluate before release' }],
  ['skp-beliefs-009', { id: 'skp-beliefs-009', label: 'Measure harms first' }],
  ['acc-beliefs-007', { id: 'acc-beliefs-007', label: 'Same camp item' }],
]);
const PINNED: Record<string, unknown> = {
  'saf-beliefs-002': { type: 'pov', pov: 'safetyist', node: { id: 'saf-beliefs-002', label: 'Evaluate before release', category: 'Beliefs', description: 'Test before deploying.' } },
};
vi.mock('../../hooks/useTaxonomyStore', () => ({ useTaxonomyStore: (sel: (s: unknown) => unknown) => sel({ lookupPinnedData: (id: string) => PINNED[id] ?? null }) }));
vi.mock('../../hooks/useTaxonomyStore/superseded', () => ({ allNodesById: () => NODES }));

import fs from 'fs';
import path from 'path';
import { PossiblyRelatedTab, POSSIBLY_RELATED_CAPTION } from './PossiblyRelatedTab';
import { TopicProvider } from '../../topic/TopicProvider';
import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';
import type { PossiblyRelated } from './usePossiblyRelated';
import type { AlignedRow } from '../../bridge/types';

const row = (over: Partial<AlignedRow>): AlignedRow => ({
  id: 'saf-beliefs-002', label: 'Evaluate before release', pov: 'safetyist', category: 'Beliefs', score: 0.9234, mutual: false, direction: 'out',
  rationale: 'Both camps want testing before deployment.', sameCamp: false, ...over,
});
const items = (rows: AlignedRow[], status: PossiblyRelated['status'] = 'ready', reload = vi.fn()): PossiblyRelated => ({ status, rows, crossCount: status === 'ready' ? rows.filter(r => !r.sameCamp).length : null, reload });
const show = (aligned: PossiblyRelated, onKg = vi.fn()) => render(<TopicProvider topic={BUILTIN_AI_CONTEXT}><PossiblyRelatedTab nodeId="acc-beliefs-001" nodeLabel="Progress is good" pov="accelerationist" aligned={aligned} onOpenKnowledgeGraph={onKg} /></TopicProvider>);

describe('PossiblyRelatedTab (t/2513)', () => {
  it('lays out ID | Label | chevron with explicit table roles, NO strength column and no number in the row (Design t/2558#2, TL t/2558#6)', () => {
    show(items([row({}), row({ id: 'skp-beliefs-009', label: 'Measure harms first', pov: 'skeptic', score: 0.9, rationale: null })]));
    expect(screen.getAllByRole('columnheader').map(h => h.childNodes[0].textContent)).toEqual(['ID', 'Label', 'Rationale']);
    // Design p/25#1311: the chevron column's header cell must be a visible cell (only its text is screen-reader only), or its bottom border is clipped and the header rule stops short.
    expect(screen.getAllByRole('columnheader')[2].className).not.toContain('prel-sr-only');
    const rows = screen.getAllByRole('row').slice(1);
    expect(within(rows[0]).queryByText('0.92')).toBeNull();
    expect(within(rows[1]).queryByText('0.90')).toBeNull();
    expect(screen.getByRole('table').textContent).not.toMatch(/strong|weak|closer|0\.9/i);
    expect(screen.getByRole('table').querySelector('caption')?.textContent).toBe('Items in other camps that the matcher links to Progress is good');
  });

  it('shows the caption above the rows when there are cross-camp rows, and not in the empty or loading state (Design t/2558#2)', () => {
    const { unmount } = show(items([row({})]));
    expect(screen.getByText('An AI model judged one item to support the other. Not checked by a person; some of these are not real matches.')).toBeTruthy(); // Design t/2580#2
    unmount();
    const empty = show(items([]));
    expect(empty.container.textContent).not.toMatch(/Matched automatically/);
    empty.unmount();
    const loading = show(items([], 'loading'));
    expect(loading.container.textContent).not.toMatch(/Matched automatically/);
  });

  it('a row carries NO camp/category line, no provenance or score line and no heading: the expanded row is just the quote (PI, Design t/2581#3)', () => {
    show(items([row({ mutual: true, direction: 'both' })]));
    expect(screen.queryByText(/Safetyist · Beliefs/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Show rationale for/ }));
    expect(screen.getByText('Both camps want testing before deployment.')).toBeTruthy();
    for (const gone of [/Written by the matcher/, /Matched automatically, score/, /Linked in both directions/, /Link from this item/, /score 0\.92/]) expect(screen.queryByText(gone)).toBeNull();
    expect(screen.queryByRole('button', { name: /^How/ })).toBeNull();
  });

  it('the Retry, Knowledge Graph, chevron and Expand all buttons use --accent-text or the secondary token, never --focus-ring as a colour (Design p/25#1296)', () => {
    const css = fs.readFileSync(path.join(__dirname, 'PossiblyRelatedTab.css'), 'utf8').split(String.fromCharCode(13, 10)).join(String.fromCharCode(10));
    const start = css.indexOf('.prel-label-btn,');
    const body = css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start));
    expect(css.slice(start, css.indexOf('{', start))).toContain('.prel-text-btn');
    expect(body).toContain('color: var(--accent-text)');
    expect(body).not.toMatch(/color: var\(--focus-ring\)/);
  });

  it('the ID and the Label share one accessible name, "Open node: <label> (<id>)"', () => {
    show(items([row({})]));
    expect(screen.getAllByRole('button', { name: 'Open node: Evaluate before release (saf-beliefs-002)' })).toHaveLength(2); // the ID and the Label open the same card
  });

  it('clicking the LABEL opens the pop-out node card (the one a debate reference opens), anchored to it; Esc closes it and returns focus to the label (t/2579)', () => {
    show(items([row({})]));
    const label = screen.getByText('Evaluate before release', { selector: 'button' });
    label.focus();
    fireEvent.click(label);
    expect(label.getAttribute('aria-expanded')).toBe('true');
    const card = screen.getByRole('dialog');
    expect(card.textContent).toContain('saf-beliefs-002');
    expect(card.textContent).toContain('Test before deploying.');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(label.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(label);
  });

  it('clicking the ID opens the same card, and Esc returns focus to the ID (t/2579)', () => {
    show(items([row({})]));
    const id = screen.getByText('saf-beliefs-002', { selector: 'button' });
    id.focus();
    fireEvent.click(id);
    expect(id.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('dialog').textContent).toContain('Evaluate before release');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(id);
  });

  it('the ID and the Label are real buttons: Enter and Space open the card (native button behaviour)', () => {
    show(items([row({})]));
    for (const t of ['saf-beliefs-002', 'Evaluate before release']) {
      const btn = screen.getByText(t, { selector: 'button' });
      expect(btn.tagName).toBe('BUTTON');
      expect(btn.getAttribute('type')).toBe('button');
      expect(btn.getAttribute('aria-haspopup')).toBe('dialog');
    }
  });

  it('the chevron is the ONE keyboard toggle: a real button named Show/Hide rationale for <label>, aria-expanded, aria-controls the rationale row; Enter and Space are the native button keys (Design t/2581#3)', () => {
    show(items([row({})]));
    const chev = screen.getByRole('button', { name: 'Show rationale for Evaluate before release' });
    expect(chev.tagName).toBe('BUTTON');
    expect(chev.getAttribute('aria-expanded')).toBe('false');
    expect(chev.getAttribute('aria-controls')).toBeNull();
    fireEvent.click(chev);
    const open = screen.getByRole('button', { name: 'Hide rationale for Evaluate before release' });
    expect(open.getAttribute('aria-expanded')).toBe('true');
    const panel = document.getElementById(open.getAttribute('aria-controls') as string);
    expect(panel?.textContent).toBe('Both camps want testing before deployment.');
    fireEvent.click(open);
    expect(screen.queryByText('Both camps want testing before deployment.')).toBeNull();
    // no second tab stop: nothing else in the row is focusable besides the ID, the Label and the chevron
    const row0 = screen.getAllByRole('row')[1];
    expect(row0.querySelectorAll('[tabindex]')).toHaveLength(0);
    expect(row0.querySelectorAll('button')).toHaveLength(3);
  });

  it('a click anywhere on the row except the ID, the Label and the chevron toggles it (mouse and touch); the ID and Label open the card instead (Design t/2581#3)', () => {
    show(items([row({})]));
    const rowEl = screen.getAllByRole('row')[1];
    fireEvent.click(rowEl.querySelector('.prel-cell-label') as HTMLElement); // the cell's empty area, not the button
    expect(screen.getByText('Both camps want testing before deployment.')).toBeTruthy();
    fireEvent.click(rowEl.querySelector('.prel-cell-chevron') as HTMLElement);
    expect(screen.queryByText('Both camps want testing before deployment.')).toBeNull();
    fireEvent.click(screen.getByText('Evaluate before release', { selector: 'button' })); // the Label: the card, NOT the toggle
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.queryByText('Both camps want testing before deployment.')).toBeNull();
    fireEvent.click(screen.getByText('saf-beliefs-002', { selector: 'button' }));
    expect(screen.queryByText('Both camps want testing before deployment.')).toBeNull();
  });

  it('a click INSIDE the pop-out card does not toggle the row (the card is portaled but React events bubble through it)', () => {
    show(items([row({})]));
    fireEvent.click(screen.getByText('Evaluate before release', { selector: 'button' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByText('saf-beliefs-002'));
    expect(screen.queryByText('Both camps want testing before deployment.')).toBeNull();
  });

  it('a row with no rationale has no chevron and is not clickable', () => {
    show(items([row({ id: 'skp-beliefs-009', label: 'Measure harms first', pov: 'skeptic', rationale: null })]));
    expect(screen.queryByRole('button', { name: /rationale for/ })).toBeNull();
    const rowEl = screen.getAllByRole('row')[1];
    expect(rowEl.className).not.toContain('prel-row-toggle');
    fireEvent.click(rowEl.querySelector('.prel-cell-label') as HTMLElement);
    expect(screen.getAllByRole('row')).toHaveLength(2);
  });

  it('only a row that has a rationale gets the pointer and the hover tint (the class that carries them)', () => {
    show(items([row({}), row({ id: 'skp-beliefs-009', label: 'Measure harms first', pov: 'skeptic', rationale: null })]));
    const rows = screen.getAllByRole('row').slice(1);
    expect(rows[0].className).toContain('prel-row-toggle');
    expect(rows[1].className).not.toContain('prel-row-toggle');
  });

  it('clicking the SAME ID or Label button a second time closes the card; moving from one to the other re-anchors it (Quality p/57#1026)', () => {
    show(items([row({})]));
    const label = screen.getByText('Evaluate before release', { selector: 'button' });
    const id = screen.getByText('saf-beliefs-002', { selector: 'button' });
    fireEvent.click(label);
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    fireEvent.click(label);
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(label);
    fireEvent.click(id); // another trigger of the same row: one card, now anchored to the ID
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(id.getAttribute('aria-expanded')).toBe('true');
    expect(label.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(id);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('there is no inline card: opening one never adds a row to the table', () => {
    show(items([row({})]));
    const before = screen.getAllByRole('row').length;
    fireEvent.click(screen.getByText('Evaluate before release', { selector: 'button' }));
    expect(screen.getAllByRole('row').length).toBe(before);
  });

  const two = () => [row({}), row({ id: 'skp-beliefs-009', label: 'Measure harms first', pov: 'skeptic', rationale: 'A second rationale.' })];

  it('ONE Expand all button on the caption line: "Expand all" while any is closed (also with none open), "Collapse all" when every one is open; it acts on all rows and announces it', () => {
    show(items(two()));
    const ctl = screen.getByRole('button', { name: 'Expand all' });
    expect(screen.getAllByRole('button', { name: /Collapse all|Expand all/ })).toHaveLength(1);
    expect(ctl.closest('.prel-caption-row')).toBe(screen.getByText(POSSIBLY_RELATED_CAPTION).closest('.prel-caption-row'));
    fireEvent.click(ctl);
    expect(screen.getByText('Both camps want testing before deployment.')).toBeTruthy();
    expect(screen.getByText('A second rationale.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Collapse all' })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('All rationales shown.');
    fireEvent.click(screen.getByRole('button', { name: 'Collapse all' }));
    expect(screen.queryByText('A second rationale.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Expand all' })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('All rationales hidden.');
  });

  it('with one row open the control still says Expand all (not every rationale is open); it is not a toggle state (no aria-pressed)', () => {
    show(items(two()));
    fireEvent.click(screen.getAllByRole('button', { name: /^Show rationale for/ })[0]);
    const ctl = screen.getByRole('button', { name: 'Expand all' });
    expect(ctl.getAttribute('aria-pressed')).toBeNull();
    fireEvent.click(ctl);
    expect(screen.getByRole('button', { name: 'Collapse all' })).toBeTruthy();
  });

  it('the control is hidden with fewer than two rationales (one row, or one rationale among several rows)', () => {
    const { unmount } = show(items([row({})]));
    expect(screen.queryByRole('button', { name: /Expand all|Collapse all/ })).toBeNull();
    unmount();
    show(items([row({}), row({ id: 'skp-beliefs-009', label: 'Measure harms first', pov: 'skeptic', rationale: null })]));
    expect(screen.queryByRole('button', { name: /Expand all|Collapse all/ })).toBeNull();
  });

  it('Expand all acts on the rows shown: same-camp rows only while their group is open (a closed group is untouched)', () => {
    show(items([...two(), row({ id: 'acc-beliefs-007', label: 'Same camp item', pov: 'accelerationist', sameCamp: true, rationale: 'Same camp rationale.' })]));
    fireEvent.click(screen.getByRole('button', { name: 'Expand all' }));
    expect(screen.getByText('A second rationale.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Same camp \(1\)/ })); // opening the group: its row is closed, so the control offers Expand all again
    expect(screen.queryByText('Same camp rationale.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Expand all' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Expand all' }));
    expect(screen.getByText('Same camp rationale.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Collapse all' })).toBeTruthy();
  });

  it('the same-camp group is collapsed under a labelled disclosure, with the count and its note when opened', () => {
    show(items([row({}), row({ id: 'acc-beliefs-007', label: 'Same camp item', pov: 'accelerationist', sameCamp: true })]));
    const group = screen.getByRole('button', { name: /^Same camp \(1\)/ });
    expect(group.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('Same camp item')).toBeNull();
    fireEvent.click(group);
    expect(screen.getByText('Matched within Accelerationist, not across camps.')).toBeTruthy();
    expect(screen.getByText('Same camp item')).toBeTruthy();
  });

  it('with only same-camp rows it shows the empty state and keeps the group collapsed beneath it', () => {
    show(items([row({ id: 'acc-beliefs-007', label: 'Same camp item', pov: 'accelerationist', sameCamp: true })]));
    expect(screen.getByText('No possible match with another camp is recorded for this item.')).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Same camp \(1\)/ }).getAttribute('aria-expanded')).toBe('false');
  });

  it('the empty state reads the floor from the selection constant and points to Knowledge Graph', () => {
    const onKg = vi.fn();
    show(items([]), onKg);
    expect(screen.getByText(/Only links the matcher scored 0\.90 or higher are listed\. Other connections are under/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Knowledge Graph' }));
    expect(onKg).toHaveBeenCalledTimes(1);
  });

  it('while loading it shows skeleton rows (aria-busy) and no empty frame, error text or table', () => {
    const { container } = show(items([], 'loading'));
    expect(container.querySelector('.prel-tab')?.getAttribute('aria-busy')).toBe('true');
    expect(container.querySelectorAll('.prel-skeleton-row')).toHaveLength(3);
    expect(screen.queryByText(/No possible match/)).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('on error it says so with a Retry and shows no table', () => {
    const reload = vi.fn();
    show(items([], 'error', reload));
    expect(screen.getByText('Could not load the possibly aligned items.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(reload).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('an id the taxonomy no longer has reads "(unknown node)" with no button and no card', () => {
    show(items([row({ id: 'saf-beliefs-404', label: 'Gone' })]));
    expect(screen.getByText('saf-beliefs-404 (unknown node)')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Open node: Gone/ })).toBeNull();
  });
});
