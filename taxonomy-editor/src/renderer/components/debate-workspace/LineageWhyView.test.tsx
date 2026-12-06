// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1321: the Why view's Intellectual Lineage tab: items (name, matched phrase), the popup, the empty state, and the tab label.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

const { mockExtract, mockInfo, mockAll, mockOpenExternal } = vi.hoisted(() => ({
  mockExtract: vi.fn(), mockInfo: vi.fn(), mockAll: vi.fn(), mockOpenExternal: vi.fn(),
}));
vi.mock('../../utils/lineageMatcher', () => ({ extractLineageNames: mockExtract }));
vi.mock('../../data/lineageLookup', () => ({ getLineageInfo: mockInfo, getAllLineages: mockAll }));
vi.mock('@bridge', () => ({ api: { openExternal: mockOpenExternal } }));

import { LineageWhyView, LINEAGE_EMPTY } from './LineageWhyView';
import { lineageItemsOf, firstPhrase, upgradeLineageName } from './lineageItems';
import { whyTabsFor } from './WhyTabs';

const INFO: Record<string, unknown> = {
  'Kantian ethics': { summary: 'Duty-based ethics.', example: 'Never lie.', links: [{ label: 'SEP', url: 'https://plato.stanford.edu/kant' }] },
  Utilitarianism: { summary: 'Greatest good.' },
};

describe('lineage items', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockInfo.mockImplementation((n: string) => INFO[n]);
    mockAll.mockReturnValue(INFO);
  });

  it('keeps the first occurrence of the statement’s own words, whatever its case', () => {
    expect(firstPhrase('We follow kantian ethics, and Kantian Ethics again.', 'Kantian ethics')).toBe('kantian ethics');
    expect(firstPhrase('nothing here', 'Kantian ethics')).toBeNull();
    expect(firstPhrase('a (b) c', '(b)')).toBeNull(); // regex characters in a name are escaped, not interpreted
  });

  it('lists one item per entry with name, phrase, summary, example and links', () => {
    mockExtract.mockReturnValue(['Kantian ethics', 'Utilitarianism']);
    const items = lineageItemsOf('Our view rests on kantian ethics and Utilitarianism.');
    expect(items.map(i => [i.name, i.phrase, i.summary])).toEqual([
      ['Kantian ethics', 'kantian ethics', 'Duty-based ethics.'], ['Utilitarianism', 'Utilitarianism', 'Greatest good.'],
    ]);
    expect(items[0].example).toBe('Never lie.');
    expect(items[0].links).toEqual([{ label: 'SEP', url: 'https://plato.stanford.edu/kant' }]);
  });

  it('a name that already has a summary keeps its own name even when a shorter key shares its depluralized stem', () => {
    const has = new Set(['regulatory sandboxes', 'regulatory sandbox']);
    mockInfo.mockImplementation((n: string) => (has.has(n) ? { summary: 'S' } : undefined));
    mockAll.mockReturnValue({ 'regulatory sandboxes': { summary: 'S' }, 'regulatory sandbox': { summary: 'T' } });
    expect(upgradeLineageName('regulatory sandboxes')).toBe('regulatory sandboxes');
    mockExtract.mockReturnValue(['regulatory sandboxes']);
    expect(lineageItemsOf('We want regulatory sandboxes.').map(i => i.name)).toEqual(['regulatory sandboxes']);
  });

  it('a name with no summary upgrades to the shortest longer key with one, and two names that upgrade alike show once', () => {
    mockInfo.mockImplementation((n: string) => (n === 'regulatory sandbox concept' ? { summary: 'S' } : undefined));
    mockAll.mockReturnValue({ 'regulatory sandbox concept': { summary: 'S' }, 'regulatory sandbox framework': { summary: 'F' } });
    expect(upgradeLineageName('regulatory sandboxes')).toBe('regulatory sandbox concept');
    mockExtract.mockReturnValue(['regulatory sandboxes', 'regulatory sandbox']);
    expect(lineageItemsOf('regulatory sandboxes and a regulatory sandbox').map(i => i.name)).toEqual(['regulatory sandbox concept']);
  });
});

describe('LineageWhyView', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockInfo.mockImplementation((n: string) => INFO[n]);
    mockAll.mockReturnValue(INFO);
    mockExtract.mockReturnValue(['Kantian ethics']);
  });
  const text = 'Duty matters: kantian ethics says so.';

  it('shows the empty-state line when the statement names no lineage', () => {
    mockExtract.mockReturnValue([]);
    render(<LineageWhyView content="plain" />);
    expect(screen.getByText(LINEAGE_EMPTY)).toBeInTheDocument();
    expect(LINEAGE_EMPTY).toBe('No intellectual lineage recorded for this statement.');
  });

  it('each row is one popup button with the matched phrase under it, always visible', () => {
    render(<LineageWhyView content={text} />);
    const btn = screen.getByRole('button', { name: 'Kantian ethics' });
    expect(btn.getAttribute('aria-haspopup')).toBe('dialog');
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByText(/Matched in the statement: .kantian ethics./)).toBeInTheDocument();
  });

  it('pressing the row opens the popup (summary, example, an external link); Esc closes it and focus returns', () => {
    render(<LineageWhyView content={text} />);
    const btn = screen.getByRole('button', { name: 'Kantian ethics' });
    btn.focus();
    fireEvent.click(btn);
    const dlg = screen.getByRole('dialog', { name: 'Kantian ethics' });
    expect(dlg.textContent).toContain('Duty-based ethics.');
    expect(dlg.textContent).toContain('Never lie.');
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: /SEP/ }));
    expect(mockOpenExternal).toHaveBeenCalledWith('https://plato.stanford.edu/kant');
    expect(screen.getByRole('button', { name: /SEP/ }).textContent).toContain('opens in your browser');
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(btn).toHaveFocus();
  });

  it('pressing the open row again closes it', () => {
    render(<LineageWhyView content={text} />);
    const btn = screen.getByRole('button', { name: 'Kantian ethics' });
    fireEvent.click(btn);
    fireEvent.click(btn);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('whyTabsFor (t/1321)', () => {
  it('Vocabulary only with terms; Intellectual Lineage always, with the count when there is one', () => {
    expect(whyTabsFor(false, 0).map(t => t.label)).toEqual(['BDI', 'Intellectual Lineage']);
    expect(whyTabsFor(true, 3).map(t => [t.id, t.label])).toEqual([['why', 'BDI'], ['terms', 'Vocabulary'], ['lineage', 'Intellectual Lineage (3)']]);
  });
});
