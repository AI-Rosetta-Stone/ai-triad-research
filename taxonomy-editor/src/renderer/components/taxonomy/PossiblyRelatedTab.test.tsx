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
import { PossiblyRelatedTab } from './PossiblyRelatedTab';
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
  it('lays out ID | Label | How with explicit table roles, NO strength column and no number in the row (Design t/2558#2, TL t/2558#6)', () => {
    show(items([row({}), row({ id: 'skp-beliefs-009', label: 'Measure harms first', pov: 'skeptic', score: 0.9, rationale: null })]));
    expect(screen.getAllByRole('columnheader').map(h => h.childNodes[0].textContent)).toEqual(['ID', 'Label', 'How']);
    const rows = screen.getAllByRole('row').slice(1);
    expect(within(rows[0]).queryByText('0.92')).toBeNull();
    expect(within(rows[1]).queryByText('0.90')).toBeNull();
    expect(screen.getByRole('table').textContent).not.toMatch(/strong|weak|closer|0\.9/i);
    expect(screen.getByRole('table').querySelector('caption')?.textContent).toBe('Items in other camps that the matcher links to Progress is good');
  });

  it('shows the caption above the rows when there are cross-camp rows, and not in the empty or loading state (Design t/2558#2)', () => {
    const { unmount } = show(items([row({})]));
    expect(screen.getByText('Matched automatically by similarity. Not checked by a person; some of these are not real matches.')).toBeTruthy();
    unmount();
    const empty = show(items([]));
    expect(empty.container.textContent).not.toMatch(/Matched automatically/);
    empty.unmount();
    const loading = show(items([], 'loading'));
    expect(loading.container.textContent).not.toMatch(/Matched automatically/);
  });

  it('the raw score is only in the How row, not the table row (rows are in the order the data gives)', () => {
    show(items([row({})]));
    expect(screen.queryByText(/0\.92/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /How/ }));
    expect(screen.getByText(/Matched automatically, score 0\.92/)).toBeTruthy();
    expect(screen.getByText('Written by the matcher')).toBeTruthy();
  });

  it('the How, Retry and Knowledge Graph buttons use --accent-text, not --focus-ring (Design p/25#1296: --focus-ring was 3.3:1 in bkc)', () => {
    const css = fs.readFileSync(path.join(__dirname, 'PossiblyRelatedTab.css'), 'utf8').split(String.fromCharCode(13, 10)).join(String.fromCharCode(10));
    const start = css.indexOf('.prel-how-btn,');
    const body = css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start));
    expect(css.slice(start, css.indexOf('{', start))).toContain('.prel-text-btn');
    expect(body).toContain('color: var(--accent-text)');
    expect(body).not.toMatch(/color: var\(--focus-ring\)/);
  });

  it('names the label button as Design specified and shows the camp and category in words', () => {
    show(items([row({})]));
    expect(screen.getAllByRole('button', { name: 'Open node: Evaluate before release (saf-beliefs-002)' })).toHaveLength(2); // the ID and the Label open the same card
    expect(screen.getByText(/Safetyist · Beliefs/)).toBeTruthy();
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

  it('How keeps working beside the card: Esc on How closes What it opened and keeps focus there', () => {
    show(items([row({})]));
    const how = screen.getByRole('button', { name: /^How/ });
    how.focus();
    fireEvent.click(how);
    expect(how.getAttribute('aria-expanded')).toBe('true');
    expect(screen.queryByRole('dialog')).toBeNull(); // How is the rationale row, not the card
    fireEvent.keyDown(how, { key: 'Escape' });
    expect(how.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(how);
  });

  it('there is no inline card: opening one never adds a row to the table', () => {
    show(items([row({})]));
    const before = screen.getAllByRole('row').length;
    fireEvent.click(screen.getByText('Evaluate before release', { selector: 'button' }));
    expect(screen.getAllByRole('row').length).toBe(before);
  });

  it('How shows the rationale verbatim and the link direction; a row with no rationale has no How button', () => {
    show(items([row({ mutual: true, direction: 'both' }), row({ id: 'skp-beliefs-009', label: 'Measure harms first', pov: 'skeptic', rationale: null })]));
    const hows = screen.getAllByRole('button', { name: /^How/ });
    expect(hows).toHaveLength(1);
    fireEvent.click(hows[0]);
    expect(screen.getByText('Both camps want testing before deployment.')).toBeTruthy();
    expect(screen.getByText(/Linked in both directions\. Matched automatically, score 0\.92/)).toBeTruthy();
    fireEvent.keyDown(screen.getByRole('region', { name: /How saf-beliefs-002/ }), { key: 'Escape' });
    expect(screen.queryByText('Both camps want testing before deployment.')).toBeNull();
    expect(document.activeElement).toBe(hows[0]);
  });

  it('a link from or to this item says which way', () => {
    show(items([row({ direction: 'in' })]));
    fireEvent.click(screen.getByRole('button', { name: /^How/ }));
    expect(screen.getByText(/Link to this item\./)).toBeTruthy();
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
    expect(screen.getByText('Could not load the possibly related items.')).toBeTruthy();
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
