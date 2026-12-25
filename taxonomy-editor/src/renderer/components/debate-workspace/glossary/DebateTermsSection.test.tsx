// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1602: the reader's Terms section (docs/ux/debate-terms-section.md).

import { renderWithTopic as render } from '../../../topic/testing';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { GlossaryProvider } from './GlossaryContext';
import { TermsRowsProvider, TermsAvailabilityReporter, resetTermsCaches } from './TermsRowsContext';
import { DebateTermsSection, capitalizeFirst } from './DebateTermsSection';
import { GROUP_HELP, GROUP_LABEL } from './termsSection';
import { TranscriptOutline } from '../TranscriptOutline';
import type { DebateGlossaryEntry } from './types';

const bridge = { loadDebateGlossary: vi.fn(), saveDebateGlossary: vi.fn(), entityInfo: vi.fn(), entityName: vi.fn(), listEntityRegistry: vi.fn() };
vi.mock('./glossaryBridge', () => ({ glossaryBridge: () => bridge }));

const E = (id: string, term: string, over: Partial<DebateGlossaryEntry> = {}): DebateGlossaryEntry => ({
  id, term, aliases: [], kind: 'text', definition: 'D.', origin: 'ai', source_turns: [], updated_at: 'n', ...over,
});
const texts = [
  { turn: 0, text: 'alpha opens' },
  { turn: 1, text: 'alpha again, beta once' },
  { turn: 2, text: 'alpha third' },
];

function view(entries: DebateGlossaryEntry[], synthesis?: unknown, debateId = 'd1') {
  return (
    <GlossaryProvider debateId={debateId} generated={entries} community={false}>
      <TermsRowsProvider turnTexts={texts} synthesis={synthesis}>
        <TranscriptOutline transcript={[{ id: 'o1', type: 'opening', speaker: 'acc' }]} />
        <DebateTermsSection />
      </TermsRowsProvider>
    </GlossaryProvider>
  );
}
const settle = () => act(async () => { await new Promise(r => setTimeout(r, 0)); });

beforeEach(() => {
  resetTermsCaches();
  Object.values(bridge).forEach(f => f.mockReset());
  bridge.loadDebateGlossary.mockResolvedValue({ glossary: null, version: '' });
});

describe('DebateTermsSection', () => {
  it('lists a coined term with its first turn, mention count and turn links', async () => {
    render(view([E('g-a', 'alpha'), E('g-b', 'beta')]));
    await settle();
    const section = screen.getByRole('region', { name: /^Terms/ });
    const rows = within(section).getAllByRole('listitem').filter(li => li.className.includes('terms-row') && !li.className.includes('terms-header'));
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByText('Alpha')).toBeInTheDocument();
    expect(within(rows[0]).getByText('3 mentions')).toBeInTheDocument();
    expect(within(rows[0]).getAllByRole('button', { name: 'Go to statement S1' }).length).toBeGreaterThan(0);
    expect(within(rows[1]).getByText('1 mention')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: /Coined terms/ })).toBeInTheDocument();
  });

  it('t/2709: the first letter of a term is shown as a capital; DeepSeek, AATMF, a digit and an allow-listed coinage are unchanged', async () => {
    render(view(['the shield', 'DeepSeek', 'AATMF', '3 pillars', 'iOS'].map((t, i) => E(`g-${i}`, t))));
    await settle();
    const names = [...document.querySelectorAll('.terms-row:not(.terms-header) .terms-name')].map(el => el.textContent);
    expect(names).toEqual(expect.arrayContaining(['The shield', 'DeepSeek', 'AATMF', '3 pillars', 'iOS']));
    expect(names).not.toContain('the shield');
  });
  it('t/2709: the filter still matches the stored lower-case term', async () => {
    render(view([E('g-s', 'the shield'), ...Array.from({ length: 12 }, (_, i) => E(`g-${i}`, `term${i}`))]));
    await settle();
    fireEvent.change(screen.getByRole('textbox', { name: 'Filter terms' }), { target: { value: 'shield' } });
    expect(screen.getByText('The shield')).toBeInTheDocument();
  });
  it('capitalizeFirst changes only the first character', () => {
    expect(capitalizeFirst('the shield')).toBe('The shield');
    expect(capitalizeFirst('éclair')).toBe('Éclair');
    expect(capitalizeFirst('pH level')).toBe('pH level');
    expect(capitalizeFirst('')).toBe('');
  });

  it('adds Terms (N) as a view row after Transcript, not as a section of Brief or Transcript (t/1809)', async () => {
    render(view([E('g-a', 'alpha'), E('g-b', 'beta')]));
    await settle();
    const nav = screen.getByRole('navigation', { name: 'Debate outline' });
    const rows = [...nav.querySelectorAll('.transcript-outline-view')].map(b => b.textContent);
    expect(rows[rows.length - 2]).toMatch(/^.?Terms \(2\)$/); // How (details) is the last row (t/1812)
    expect(rows.findIndex(r => /Transcript/.test(r ?? ''))).toBe(rows.length - 3);
    const labels = [...nav.querySelectorAll('.transcript-outline-list button')].map(b => b.textContent);
    expect(labels.some(l => /^Terms/.test(l ?? ''))).toBe(false);
  });

  it('draws nothing, and no outline item, when the debate has no terms', async () => {
    render(view([]));
    await settle();
    expect(screen.queryByRole('region', { name: /^Terms/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Terms/ })).toBeNull();
  });

  it('a term that occurs nowhere still lists, with 0 mentions', async () => {
    render(view([E('g-z', 'zzz')]));
    await settle();
    expect(screen.getByText('0 mentions')).toBeInTheDocument();
  });

  it('groups a linked entity by its registry type and names the row for the entity', async () => {
    bridge.entityInfo.mockResolvedValue({ name: 'Alpha Institute', type: 'institution' });
    render(view([E('g-a', 'alpha', { kind: 'entity', entity_ref: 'ent-1', definition: undefined })]));
    await settle();
    expect(screen.getByRole('heading', { level: 3, name: /Organizations/ })).toBeInTheDocument();
    expect(screen.getByText('Alpha Institute')).toBeInTheDocument();
    expect(screen.getByText(/as “alpha”/)).toBeInTheDocument();
    expect(screen.queryByText(/Looking for organizations/)).toBeNull();
  });

  it('says it is looking while linked entities load', async () => {
    let done!: (v: unknown) => void;
    bridge.entityInfo.mockReturnValue(new Promise(r => { done = r; }));
    render(view([E('g-a', 'alpha', { kind: 'entity', entity_ref: 'ent-1', definition: undefined })]));
    await settle();
    expect(screen.getByText('Looking for organizations and people…')).toBeInTheDocument();
    await act(async () => { done(null); await Promise.resolve(); });
    expect(screen.queryByText(/Looking for organizations/)).toBeNull();
  });

  describe('group size and the filter', () => {
    const rowsNow = () => document.querySelectorAll('.terms-row:not(.terms-header)').length;
    const n = (count: number) => Array.from({ length: count }, (_, i) => E(`g-${i}`, `term${String(i).padStart(2, '0')}`));
    it('a group of exactly 10 rows shows no Show all; 11 shows ten and Show all 11', async () => {
      const { unmount } = render(view(n(10)));
      await settle();
      expect(screen.queryByRole('button', { name: /Show all/ })).toBeNull();
      unmount();
      render(view(n(11)));
      await settle();
      expect(rowsNow()).toBe(10);
      expect(screen.getByRole('button', { name: 'Show all 11' })).toBeInTheDocument();
    });
    it('filtering opens a collapsed group: 13 matches all show, with no Show all', async () => {
      render(view(n(13)));
      await settle();
      expect(rowsNow()).toBe(10);
      fireEvent.change(screen.getByRole('textbox', { name: 'Filter terms' }), { target: { value: 'term' } });
      expect(rowsNow()).toBe(13);
      expect(screen.queryByRole('button', { name: /Show all|Show fewer/ })).toBeNull();
    });
  });

  describe('a long list', () => {
    const many = Array.from({ length: 13 }, (_, i) => E(`g-${i}`, `term${String(i).padStart(2, '0')}`));
    it('shows no filter up to 12 rows, a filter above, and the filtered count', async () => {
      const { unmount } = render(view(many.slice(0, 12)));
      await settle();
      expect(screen.queryByRole('textbox', { name: 'Filter terms' })).toBeNull();
      unmount();
      render(view(many));
      await settle();
      fireEvent.change(screen.getByRole('textbox', { name: 'Filter terms' }), { target: { value: 'term0' } });
      expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Terms 10 of 13');
      fireEvent.change(screen.getByRole('textbox', { name: 'Filter terms' }), { target: { value: 'nope' } });
      expect(screen.getByText(/No term matches “nope”/)).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Clear filter' }));
      expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Terms 13');
    });
    it('t/1684: the ten shown are the first ten A-Z, however the terms were stored, and Show all keeps the order', async () => {
      const names = ['mango', 'kiwi', 'zebra', 'apple', 'Quince', 'fig', 'lime', 'date', 'grape', 'pear', 'cherry', 'banana'];
      render(view(names.map((t, i) => E(`g-${i}`, t))));
      await settle();
      const shownNames = () => [...document.querySelectorAll('.terms-row:not(.terms-header) .terms-name')].map(el => el.textContent);
      expect(shownNames()).toEqual(['Apple', 'Banana', 'Cherry', 'Date', 'Fig', 'Grape', 'Kiwi', 'Lime', 'Mango', 'Pear']);
      fireEvent.click(screen.getByRole('button', { name: 'Show all 12' }));
      expect(shownNames().slice(-2)).toEqual(['Quince', 'Zebra']);
    });
    it('a group over 10 rows shows ten and Show all', async () => {
      render(view(many));
      await settle();
      const rowsNow = () => document.querySelectorAll('.terms-row:not(.terms-header)').length;
      expect(rowsNow()).toBe(10);
      fireEvent.click(screen.getByRole('button', { name: 'Show all 13' }));
      expect(rowsNow()).toBe(13);
      fireEvent.click(screen.getByRole('button', { name: 'Show fewer' }));
      expect(rowsNow()).toBe(10);
    });
  });
});

describe('registry entities the debate mentions (t/1601)', () => {
  const registry = [
    { id: 'ent-1', name: 'METR', aliases: [], entity_type: 'institution', status: 'approved' },
    { id: 'ent-2', name: 'Beta Person', aliases: [], entity_type: 'person', status: 'approved' },
    { id: 'ent-3', name: 'zeta act', aliases: [], entity_type: 'legislation', status: 'approved' },
  ];
  const withEntities = [...texts, { turn: 3, text: 'METR said so, and METR again; Beta Person agreed; the zeta act applies.' }];
  const viewWith = (entries: DebateGlossaryEntry[], synthesis?: unknown) => (
    <GlossaryProvider debateId="d1" generated={entries} community={false}>
      <TermsRowsProvider turnTexts={withEntities} synthesis={synthesis}><DebateTermsSection /></TermsRowsProvider>
    </GlossaryProvider>
  );

  it('adds organizations, people and other entities in their groups, with counts and turn links', async () => {
    bridge.listEntityRegistry.mockResolvedValue(registry);
    render(viewWith([E('g-a', 'alpha')]));
    await settle(); await settle();
    expect(screen.getByRole('heading', { level: 3, name: /Organizations/ })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: /People/ })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: /Other entities/ })).toBeInTheDocument();
    const metr = screen.getByText('METR').closest('li') as HTMLElement;
    expect(within(metr).getByText('2 mentions')).toBeInTheDocument();
    expect(within(metr).getAllByRole('button', { name: 'Go to statement S4' }).length).toBeGreaterThan(0);
  });

  it('a glossary entry linked to the same entity is one row, the glossary card wins', async () => {
    bridge.listEntityRegistry.mockResolvedValue(registry);
    bridge.entityInfo.mockResolvedValue({ name: 'METR', type: 'institution' });
    render(viewWith([E('g-m', 'METR', { kind: 'entity', entity_ref: 'ent-1', definition: undefined })]));
    await settle(); await settle();
    expect(screen.getAllByText('METR')).toHaveLength(1);
  });

  it('a synthesis mention adds a Synthesis link and counts', async () => {
    bridge.listEntityRegistry.mockResolvedValue(registry);
    render(viewWith([], { where_it_landed: 'METR was cited here.' }));
    await settle(); await settle();
    const metr = screen.getByText('METR').closest('li') as HTMLElement;
    expect(within(metr).getByText('3 mentions')).toBeInTheDocument();
    expect(within(metr).getByRole('button', { name: 'Go to the synthesis' })).toBeInTheDocument();
  });

  it('a registry that cannot be read keeps the glossary rows and offers Try again', async () => {
    bridge.listEntityRegistry.mockRejectedValueOnce(new Error('registry down'));
    render(viewWith([E('g-a', 'alpha')]));
    await settle();
    expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t look up organizations and people for this debate.');
    expect(screen.getByText('Alpha')).toBeInTheDocument();
    bridge.listEntityRegistry.mockResolvedValue(registry);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await settle(); await settle();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('METR')).toBeInTheDocument();
  });

  it('the comma before Synthesis belongs to the link before it', async () => {
    bridge.listEntityRegistry.mockResolvedValue(registry);
    render(viewWith([], { where_it_landed: 'METR was cited here.' }));
    await settle(); await settle();
    const where = (screen.getByText('METR').closest('li') as HTMLElement).querySelector('.terms-where') as HTMLElement;
    const syn = within(where).getByRole('button', { name: 'Go to the synthesis' });
    // The <wbr> line-break hint (t/1660) sits between the items, so look at the element before it.
    let before = syn.previousElementSibling;
    if (before?.tagName === 'WBR') before = before.previousElementSibling;
    expect((before?.textContent ?? '').trim()).toMatch(/,$/);
  });
  it('the Synthesis link scrolls the pane to the synthesis panel, never the page (t/1663)', async () => {
    bridge.listEntityRegistry.mockResolvedValue(registry);
    const pane = document.createElement('div'); pane.className = 'debate-scroll-content';
    const target = document.createElement('div'); target.id = 'synthesis-v2-top';
    pane.append(target); document.body.append(pane);
    const scrollTo = vi.fn(); pane.scrollTo = scrollTo as never;
    const intoView = vi.fn(); target.scrollIntoView = intoView;
    Object.defineProperty(pane, 'clientHeight', { value: 300, configurable: true });
    Object.defineProperty(pane, 'scrollHeight', { value: 3000, configurable: true });
    const box = (top: number, height: number) => () => ({ top, bottom: top + height, height, left: 0, right: 0, width: 0, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
    pane.getBoundingClientRect = box(0, 300); target.getBoundingClientRect = box(640, 50);
    render(viewWith([], { where_it_landed: 'METR was cited here.' }));
    await settle(); await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Go to the synthesis' }));
    await act(async () => { await new Promise(r => requestAnimationFrame(() => r(null))); }); // the link waits a frame for the Report to be on the page (t/1768)
    expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ top: 640 }));
    expect(intoView).not.toHaveBeenCalled();
    pane.remove();
  });
  it('t/1684: each About button carries its own group sentence', async () => {
    bridge.listEntityRegistry.mockResolvedValue(registry);
    render(viewWith([E('g-a', 'alpha')]));
    await settle(); await settle();
    const texts = new Set<string>();
    for (const g of ['coined', 'organizations', 'people', 'other'] as const) {
      const btn = screen.getByRole('button', { name: `About ${GROUP_LABEL[g]}` });
      const text = document.getElementById(btn.getAttribute('aria-describedby') as string)?.textContent;
      expect(text).toBe(GROUP_HELP[g]);
      texts.add(text as string);
    }
    expect(texts.size).toBe(4); // four different sentences, none reused
  });
  it('t/1684: every group heading has an About button', async () => {
    bridge.listEntityRegistry.mockResolvedValue(registry);
    render(viewWith([E('g-a', 'alpha')]));
    await settle(); await settle();
    for (const g of ['Coined terms', 'Organizations', 'People', 'Other entities']) {
      expect(screen.getByRole('button', { name: `About ${g}` })).toBeInTheDocument();
    }
  });
  it('t/1690: "+N more," is one nowrap unit and carries the space before Synthesis', async () => {
    const many = Array.from({ length: 9 }, (_, i) => ({ turn: i, text: 'alpha is here' }));
    render(
      <GlossaryProvider debateId="d1" generated={[E('g-a', 'alpha')]} community={false}>
        <TermsRowsProvider turnTexts={many} synthesis={{ topic_resolution: { where_it_landed: 'alpha won.' } }}>
          <DebateTermsSection />
        </TermsRowsProvider>
      </GlossaryProvider>,
    );
    await settle(); await settle();
    const where = document.querySelector('.terms-where') as HTMLElement;
    const more = [...where.querySelectorAll('.glossary-muted')].find(el => /more/.test(el.textContent ?? '')) as HTMLElement;
    expect(more.textContent).toMatch(/^ \+4 more, $/);
    expect(more.classList.contains('glossary-turn-item')).toBe(true); // white-space: nowrap
    expect((where.textContent ?? '').replace(/\s+/g, ' ')).toMatch(/\+4 more, Synthesis$/);
  });
  it('reads the registry once per debate, not on every render', async () => {
    bridge.listEntityRegistry.mockResolvedValue(registry);
    const { rerender } = render(viewWith([E('g-a', 'alpha')]));
    await settle(); await settle();
    rerender(viewWith([E('g-a', 'alpha')]));
    await settle();
    expect(bridge.listEntityRegistry).toHaveBeenCalledTimes(1);
  });
});

describe('TermsAvailabilityReporter (t/1809)', () => {
  it('tells the level above the glossary scope how many terms there are', async () => {
    const onChange = vi.fn();
    render(
      <GlossaryProvider debateId="d1" generated={[E('g-a', 'alpha'), E('g-b', 'beta')]} community={false}>
        <TermsRowsProvider turnTexts={texts}><TermsAvailabilityReporter onChange={onChange} /></TermsRowsProvider>
      </GlossaryProvider>,
    );
    await settle();
    expect(onChange).toHaveBeenLastCalledWith({ available: true, count: 2 });
  });
  it('reports no terms for a debate with none', async () => {
    const onChange = vi.fn();
    render(
      <GlossaryProvider debateId="d1" generated={[]} community={false}>
        <TermsRowsProvider turnTexts={texts}><TermsAvailabilityReporter onChange={onChange} /></TermsRowsProvider>
      </GlossaryProvider>,
    );
    await settle();
    expect(onChange).toHaveBeenLastCalledWith({ available: false, count: 0 });
  });
});
