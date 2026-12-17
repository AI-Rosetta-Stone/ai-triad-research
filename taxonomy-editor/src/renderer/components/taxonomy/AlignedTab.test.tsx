// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2513 (t/2509; Design t/2514#2/#3): the Aligned tab: table and columns, the number alone, the inline BDI card, How, the same-camp group, and the loading/empty/error states.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
const NODES = new Map<string, Record<string, unknown>>([
  ['saf-beliefs-002', { id: 'saf-beliefs-002', label: 'Evaluate before release' }],
  ['skp-beliefs-009', { id: 'skp-beliefs-009', label: 'Measure harms first' }],
  ['acc-beliefs-007', { id: 'acc-beliefs-007', label: 'Same camp item' }],
]);
vi.mock('../../hooks/useTaxonomyStore', () => ({ useTaxonomyStore: (sel: (s: unknown) => unknown) => sel({}) }));
vi.mock('../../hooks/useTaxonomyStore/superseded', () => ({ allNodesById: () => NODES }));
vi.mock('./TaxonomyRefDetail', () => ({ TaxonomyRefDetail: ({ nodeId }: { nodeId: string }) => <div data-testid="card">card for {nodeId}</div> }));

import { AlignedTab } from './AlignedTab';
import type { AlignedItems } from './useAlignedItems';
import type { AlignedRow } from '../../bridge/types';

const row = (over: Partial<AlignedRow>): AlignedRow => ({
  id: 'saf-beliefs-002', label: 'Evaluate before release', pov: 'safetyist', category: 'Beliefs', score: 0.9234, mutual: false, direction: 'out',
  rationale: 'Both camps want testing before deployment.', sameCamp: false, ...over,
});
const items = (rows: AlignedRow[], status: AlignedItems['status'] = 'ready', reload = vi.fn()): AlignedItems => ({ status, rows, crossCount: status === 'ready' ? rows.filter(r => !r.sameCamp).length : null, reload });
const show = (aligned: AlignedItems, onKg = vi.fn()) => render(<AlignedTab nodeId="acc-beliefs-001" nodeLabel="Progress is good" pov="accelerationist" aligned={aligned} onOpenKnowledgeGraph={onKg} />);

describe('AlignedTab (t/2513)', () => {
  it('lays out ID | Label | Alignment with explicit table roles, the number to two decimals and no bar or word', () => {
    show(items([row({}), row({ id: 'skp-beliefs-009', label: 'Measure harms first', pov: 'skeptic', score: 0.9, rationale: null })]));
    expect(screen.getAllByRole('columnheader').map(h => h.childNodes[0].textContent)).toEqual(['ID', 'Label', 'Alignment', 'How']);
    const rows = screen.getAllByRole('row').slice(1);
    expect(within(rows[0]).getByText('0.92')).toBeTruthy();
    expect(within(rows[1]).getByText('0.90')).toBeTruthy();
    expect(screen.getByRole('table').textContent).not.toMatch(/strong|weak/i);
    expect(screen.getByRole('table').querySelector('caption')?.textContent).toBe('Items in other camps that agree with Progress is good');
  });

  it('names the label button as Design specified and shows the camp and category in words', () => {
    show(items([row({})]));
    expect(screen.getByRole('button', { name: 'Open node: Evaluate before release (saf-beliefs-002)' }).getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByText(/Safetyist · Beliefs/)).toBeTruthy();
  });

  it('opens the BDI card inline under the row on the label, never navigating; Esc closes it and returns focus to the label', () => {
    show(items([row({})]));
    const btn = screen.getByRole('button', { name: /Open node: Evaluate before release/ });
    fireEvent.click(btn);
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByTestId('card').textContent).toContain('saf-beliefs-002');
    fireEvent.keyDown(screen.getByTestId('card'), { key: 'Escape' });
    expect(screen.queryByTestId('card')).toBeNull();
    expect(document.activeElement).toBe(btn);
  });

  it('Esc on the Label or the How button closes what it opened and keeps focus there (live keyboard walk, Design p/25#1249)', () => {
    show(items([row({})]));
    const label = screen.getByRole('button', { name: /Open node: Evaluate before release/ });
    label.focus();
    fireEvent.click(label);
    fireEvent.keyDown(label, { key: 'Escape' });
    expect(screen.queryByTestId('card')).toBeNull();
    expect(document.activeElement).toBe(label);
    const how = screen.getByRole('button', { name: /^How/ });
    how.focus();
    fireEvent.click(how);
    expect(how.getAttribute('aria-expanded')).toBe('true');
    fireEvent.keyDown(how, { key: 'Escape' });
    expect(how.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(how);
  });

  it('the ID cell opens the same card as a mouse convenience (not a button)', () => {
    show(items([row({})]));
    fireEvent.click(screen.getByText('saf-beliefs-002', { selector: 'td' }));
    expect(screen.getByTestId('card')).toBeTruthy();
    expect(screen.getByText('saf-beliefs-002', { selector: 'td' }).closest('button')).toBeNull();
  });

  it('each row is its own disclosure: opening a second card keeps the first', () => {
    show(items([row({}), row({ id: 'skp-beliefs-009', label: 'Measure harms first', pov: 'skeptic' })]));
    fireEvent.click(screen.getByRole('button', { name: /Open node: Evaluate before release/ }));
    fireEvent.click(screen.getByRole('button', { name: /Open node: Measure harms first/ }));
    expect(screen.getAllByTestId('card')).toHaveLength(2);
  });

  it('How shows the rationale verbatim and the link direction; a row with no rationale has no How button', () => {
    show(items([row({ mutual: true, direction: 'both' }), row({ id: 'skp-beliefs-009', label: 'Measure harms first', pov: 'skeptic', rationale: null })]));
    const hows = screen.getAllByRole('button', { name: /^How/ });
    expect(hows).toHaveLength(1);
    fireEvent.click(hows[0]);
    expect(screen.getByText('Both camps want testing before deployment.')).toBeTruthy();
    expect(screen.getByText(/Linked in both directions\. Approved link, score 0\.92/)).toBeTruthy();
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
    expect(screen.getByText('Agreement within Accelerationist, not across the divide.')).toBeTruthy();
    expect(screen.getByText('Same camp item')).toBeTruthy();
  });

  it('with only same-camp rows it shows the empty state and keeps the group collapsed beneath it', () => {
    show(items([row({ id: 'acc-beliefs-007', label: 'Same camp item', pov: 'accelerationist', sameCamp: true })]));
    expect(screen.getByText('No close agreement with another camp is recorded for this item.')).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Same camp \(1\)/ }).getAttribute('aria-expanded')).toBe('false');
  });

  it('the empty state reads the floor from the selection constant and points to Knowledge Graph', () => {
    const onKg = vi.fn();
    show(items([]), onKg);
    expect(screen.getByText(/Only approved links scoring 0\.90 or higher count as agreement\. Other connections are under/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Knowledge Graph' }));
    expect(onKg).toHaveBeenCalledTimes(1);
  });

  it('the info tooltip states the floor and that it is not a probability', () => {
    show(items([row({})]));
    expect(screen.getByRole('tooltip').textContent).toBe('Confidence of the approved link between the two items, from 0.90 to 1. It is not the probability that people agree.');
  });

  it('while loading it shows skeleton rows (aria-busy) and no empty frame, error text or table', () => {
    const { container } = show(items([], 'loading'));
    expect(container.querySelector('.aligned-tab')?.getAttribute('aria-busy')).toBe('true');
    expect(container.querySelectorAll('.aligned-skeleton-row')).toHaveLength(3);
    expect(screen.queryByText(/No close agreement/)).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('on error it says so with a Retry and shows no table', () => {
    const reload = vi.fn();
    show(items([], 'error', reload));
    expect(screen.getByText('Could not load the aligned items.')).toBeTruthy();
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
