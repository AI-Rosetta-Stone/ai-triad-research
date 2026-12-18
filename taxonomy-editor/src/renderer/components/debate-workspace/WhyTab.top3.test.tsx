// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1731 (docs/ux/debate-why-tab.md §2a): a group shows its top three nodes until asked for more, and each node opens its card from its own button.
import { expandAllSections } from './expandAllSections.test-util';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, within, waitFor } from '@testing-library/react';
import { renderWithTopic } from '../../topic/testing';
import type { TranscriptEntry } from '@lib/debate/types';
import { buildSynthesisView } from '@lib/debate/synthesisView';

const loadTaxonomyFile = vi.fn();
vi.mock('@bridge', () => ({ api: { loadTaxonomyFile: (n: string) => loadTaxonomyFile(n), getNodeSources: vi.fn() } }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../../hooks/useTaxonomyStore', () => ({
  useTaxonomyStore: (sel: (s: Record<string, unknown>) => unknown) => sel({
    getLabelForId: () => '',
    lookupPinnedData: (id: string) => ({ type: 'pov', pov: 'skeptic', node: { id, label: 'Card title', category: 'Beliefs', description: 'Desc' } }),
  }),
}));
vi.mock('../../navigation/restore', () => ({ goToPath: vi.fn() }));

import { SynthesisPanelView } from './SynthesisPanel';
import { synthesisFindOffsets } from './synthesisFind';
import { resetWhyLookup, WHY_CAMPS, type WhyState, type GroundingLookup } from './whyGrounding';
import { groundingFor } from '@lib/debate/grounding';

// Five skeptic beliefs (skp-beliefs-001 cited most so it sorts first), one desire, one belief the taxonomy does not know.
const entry = (id: string, refs: [string, string][]): TranscriptEntry =>
  ({ id, timestamp: 't', type: 'statement', speaker: 'skeptic', content: 'x', taxonomy_refs: refs.map(([node_id, relevance]) => ({ node_id, relevance })) }) as unknown as TranscriptEntry;
const transcript: TranscriptEntry[] = [
  entry('e0', [['skp-beliefs-001', 'first reason'], ['skp-beliefs-002', 'second'], ['skp-beliefs-003', 'third'], ['skp-beliefs-004', 'fourth reason hidden'], ['skp-beliefs-005', 'fifth'], ['skp-desires-001', 'a desire'], ['skp-beliefs-999', 'unlisted']]),
  entry('e1', [['skp-beliefs-001', 'again']]),
];
const LABELS: Record<string, string> = { 'skp-beliefs-001': 'Belief one', 'skp-beliefs-002': 'Belief two', 'skp-beliefs-003': 'Belief three', 'skp-beliefs-004': 'Belief four', 'skp-beliefs-005': 'Belief five', 'skp-desires-001': 'Desire one' };
const TAXONOMY = { skeptic: { nodes: Object.entries(LABELS).map(([id, label]) => ({ id, label })) }, accelerationist: { nodes: [] }, safetyist: { nodes: [] }, situations: { nodes: [] } };
const view = buildSynthesisView({
  synthesis: { topic_resolution: { restated_question: 'Q?', where_it_landed: 'L.', what_would_resolve_it: 'D.' }, areas_of_agreement: [], areas_of_disagreement: [], preferences: [], cruxes: [], unresolved_questions: [] },
  debaters: ['accelerationist', 'safetyist', 'skeptic'],
});

const mount = (find?: { query: string; current: number }) => {
  let f;
  if (find) {
    const lookup: GroundingLookup = { label: id => LABELS[id], tier: () => undefined };
    const why: WhyState = { status: 'ready', taxonomyLoaded: true, total: 7, camps: WHY_CAMPS.map(camp => ({ camp, nodes: groundingFor(transcript, lookup, { speakers: [camp.id] }).nodes })).filter(c => c.nodes.length > 0) };
    f = { ...find, offsets: synthesisFindOffsets(view, find.query, why).offsets };
  }
  const r = renderWithTopic(<SynthesisPanelView debateId="d1" view={view} transcript={transcript} find={f} />);
  expandAllSections();
  return r;
};
const openWhy = async () => { await screen.findByRole('tablist', { name: 'Why by camp' }); };
const beliefs = () => screen.getByRole('region', { name: 'Beliefs: Skeptic' });
const rowIds = () => within(beliefs()).getAllByRole('listitem').filter(li => li.classList.contains('why-node')).map(li => li.querySelector('.why-node-id')?.textContent);

beforeEach(() => {
  vi.clearAllMocks(); resetWhyLookup(); localStorage.clear();
  loadTaxonomyFile.mockImplementation((n: string) => Promise.resolve((TAXONOMY as Record<string, unknown>)[n]));
  HTMLElement.prototype.scrollIntoView = vi.fn();
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1000 });
});

describe('Why tab: top three per group', () => {
  it('shows three rows of a six-node group with the heading note and a Show 3 more button; the counts stay whole', async () => {
    mount(); await openWhy();
    expect(rowIds()).toEqual(['skp-beliefs-001', 'skp-beliefs-002', 'skp-beliefs-003']);
    expect(within(beliefs()).getByRole('heading').textContent).toBe('Beliefs (6) · top 3 shown');
    expect(within(beliefs()).getByRole('button', { name: 'Show 3 more' }).getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByRole('tab', { name: /^Skeptic/ }).textContent).toContain('(7)');
    // the desire group has one node: no button, no note
    const desires = screen.getByRole('region', { name: 'Desires: Skeptic' });
    expect(within(desires).queryByRole('button', { name: /Show/ })).toBeNull();
    expect(within(desires).getByRole('heading').textContent).toBe('Desires (1)');
  });
  it('Show N more shows the whole group in place and becomes Show fewer, keeping focus on the button', async () => {
    mount(); await openWhy();
    const more = within(beliefs()).getByRole('button', { name: 'Show 3 more' });
    more.focus();
    fireEvent.click(more);
    expect(rowIds()).toHaveLength(6);
    expect(within(beliefs()).getByRole('heading').textContent).toBe('Beliefs (6)');
    const fewer = within(beliefs()).getByRole('button', { name: 'Show fewer' });
    expect(fewer.getAttribute('aria-expanded')).toBe('true');
    expect(fewer).toHaveFocus();
    fireEvent.click(fewer);
    expect(rowIds()).toHaveLength(3);
  });
  it('Expand all shows the hidden rows too and Collapse all puts the group back to three', async () => {
    mount(); await openWhy();
    fireEvent.click(within(screen.getByRole('region', { name: 'Why' })).getByRole('button', { name: 'Expand all' }));
    expect(rowIds()).toHaveLength(6);
    fireEvent.click(within(screen.getByRole('region', { name: 'Why' })).getByRole('button', { name: 'Collapse all' }));
    expect(rowIds()).toHaveLength(3);
  });
  it('a find match inside a hidden row shows its group in full and opens the row', async () => {
    mount({ query: 'fourth reason', current: 0 });
    await screen.findByRole('tablist', { name: 'Why by camp' });
    await waitFor(() => expect(rowIds()).toHaveLength(6));
    expect(within(beliefs()).getByRole('button', { name: /skp-beliefs-004/ }).getAttribute('aria-expanded')).toBe('true');
    expect(document.querySelector('[data-find-index="0"]')?.textContent).toBe('fourth reason');
    // the find holds the group open, so Show fewer is disabled rather than a button that visibly does nothing
    const fewer = within(beliefs()).getByRole('button', { name: 'Show fewer' });
    expect(fewer).toBeDisabled();
    expect(fewer.getAttribute('aria-expanded')).toBe('true');
  });
});

describe('Why tab: group of exactly three and the Expand all label', () => {
  it('a group of exactly three nodes has no Show button and no top-3 note', async () => {
    const t3 = [entry('e0', [['skp-beliefs-001', 'a'], ['skp-beliefs-002', 'b'], ['skp-beliefs-003', 'c']])];
    renderWithTopic(<SynthesisPanelView debateId="d1" view={view} transcript={t3} />);
    expandAllSections();
    await openWhy();
    expect(rowIds()).toHaveLength(3);
    expect(within(beliefs()).queryByRole('button', { name: /Show/ })).toBeNull();
    expect(within(beliefs()).getByRole('heading').textContent).toBe('Beliefs (3)');
  });
  it('the label stays Expand all while hidden rows remain, even with every shown row open', async () => {
    mount(); await openWhy();
    for (const b of within(beliefs()).getAllByRole('button', { name: /skp-beliefs-00[123]/ })) fireEvent.click(b);
    expect(screen.getByRole('button', { name: 'Expand all' })).toBeTruthy();
  });
});

describe('Why tab: Expand all with hidden rows', () => {
  it('reads Expand all again once Show fewer hides rows that Expand all had opened', async () => {
    mount(); await openWhy();
    fireEvent.click(within(screen.getByRole('region', { name: 'Why' })).getByRole('button', { name: 'Expand all' }));
    expect(within(screen.getByRole('region', { name: 'Why' })).getAllByRole('button', { name: 'Collapse all' })).toHaveLength(1);
    fireEvent.click(within(beliefs()).getByRole('button', { name: 'Show fewer' }));
    expect(within(screen.getByRole('region', { name: 'Why' })).getByRole('button', { name: 'Expand all' })).toBeTruthy();
  });
});

describe('Why tab: the node card', () => {
  it('opens the card of the row it sits on, not the first row\'s', async () => {
    mount(); await openWhy();
    fireEvent.click(within(beliefs()).getByRole('button', { name: 'Open card for Belief two' }));
    const card = await screen.findByTestId('why-node-card');
    expect(card.textContent).toContain('skp-beliefs-002');
    expect(card.textContent).not.toContain('skp-beliefs-001');
  });
  it('opens from its own Card button, a sibling of the toggle with the name Open card for {label}', async () => {
    mount(); await openWhy();
    const card = within(beliefs()).getByRole('button', { name: 'Open card for Belief one' });
    expect(card.textContent).toBe('Card');
    const toggle = within(beliefs()).getByRole('button', { name: /skp-beliefs-001/ });
    expect(toggle.contains(card)).toBe(false);
    expect(card.parentElement).toBe(toggle.parentElement);
    expect(card.compareDocumentPosition(toggle) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy(); // toggle first in tab order
    fireEvent.click(card);
    expect(await screen.findByTestId('why-node-card')).toBeTruthy();
    expect(toggle.getAttribute('aria-expanded')).toBe('false'); // the card did not toggle the references
  });
  it('pressing the toggle (the id or label) does not open the card', async () => {
    mount(); await openWhy();
    fireEvent.click(within(beliefs()).getByRole('button', { name: /skp-beliefs-001/ }));
    expect(screen.queryByTestId('why-node-card')).toBeNull();
  });
  it('a node the taxonomy cannot find has no Card button', async () => {
    mount(); await openWhy();
    fireEvent.click(within(beliefs()).getByRole('button', { name: 'Show 3 more' }));
    expect(within(beliefs()).getByText('unknown node')).toBeTruthy();
    expect(within(beliefs()).getAllByRole('button', { name: /^Open card for/ })).toHaveLength(5);
  });
  it('the Card button is at least 44 px high (CSS)', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const css = readFileSync(resolve(__dirname, 'WhyTab.css'), 'utf8');
    expect(/\.why-node-card-btn\s*\{[^}]*min-height:\s*44px/.test(css)).toBe(true);
  });
  it('puts Card, the chip and the count in fixed right-aligned columns at 640 px and wider (CSS)', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const css = readFileSync(resolve(__dirname, 'WhyTab.css'), 'utf8');
    const wide = css.slice(css.indexOf('@media (min-width: 640px)'));
    expect(wide).toMatch(/\.why-node-line\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\) 3rem 6\.5rem 7\.5rem/);
    for (const col of ['why-node-card-btn', 'why-tier', 'why-node-count']) expect(wide).toContain(`.why-node-line > .${col}`);
  });
});
