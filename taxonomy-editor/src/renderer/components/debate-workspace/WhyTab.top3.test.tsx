// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1731, t/2708 (docs/ux/debate-why-tab.md §2a): a camp's nodes are one table with every row (no groups, no show-all cap), and a node title opens its card.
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

import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';   // t/2778: the grounding category takes the topic's camps (condition 1)
// Five skeptic beliefs (skp-beliefs-001 cited most so it sorts first), one desire, one belief the taxonomy does not know.
const entry = (id: string, refs: [string, string][]): TranscriptEntry =>
  ({ id, timestamp: 't', type: 'statement', speaker: 'skeptic', content: 'x', taxonomy_refs: refs.map(([node_id, relevance]) => ({ node_id, relevance })) }) as unknown as TranscriptEntry;
const transcript: TranscriptEntry[] = [
  entry('e0', [['skp-beliefs-001', 'first reason'], ['skp-beliefs-002', 'second'], ['skp-beliefs-003', 'third'], ['skp-beliefs-004', 'fourth reason hidden'], ['skp-beliefs-005', 'fifth'], ['skp-desires-001', 'a desire'], ['skp-beliefs-999', 'unlisted']]),
  entry('e1', [['skp-beliefs-001', 'again']]),
];
const LABELS: Record<string, string> = { 'skp-beliefs-001': 'Belief one', 'skp-beliefs-002': 'Belief two', 'skp-beliefs-003': 'Belief three', 'skp-beliefs-004': 'Belief four', 'skp-beliefs-005': 'Belief five', 'skp-desires-001': 'Desire one' };
const TAXONOMY = { skeptic: { nodes: Object.entries(LABELS).map(([id, label]) => ({ id, label })) }, accelerationist: { nodes: [] }, safetyist: { nodes: [] }, situations: { nodes: [] } };
const view = buildSynthesisView({ camps: BUILTIN_AI_CONTEXT,
  synthesis: { topic_resolution: { restated_question: 'Q?', where_it_landed: 'L.', what_would_resolve_it: 'D.' }, areas_of_agreement: [], areas_of_disagreement: [], preferences: [], cruxes: [], unresolved_questions: [] },
  debaters: ['accelerationist', 'safetyist', 'skeptic'],
});

const mount = (find?: { query: string; current: number }) => {
  let f;
  if (find) {
    const lookup: GroundingLookup = { label: id => LABELS[id], tier: () => undefined };
    const why: WhyState = { status: 'ready', taxonomyLoaded: true, total: 7, camps: WHY_CAMPS.map(camp => ({ camp, nodes: groundingFor(transcript, lookup, { camps: BUILTIN_AI_CONTEXT, speakers: [camp.id] }).nodes })).filter(c => c.nodes.length > 0) };
    f = { ...find, offsets: synthesisFindOffsets(view, find.query, why).offsets };
  }
  const r = renderWithTopic(<SynthesisPanelView debateId="d1" view={view} transcript={transcript} find={f} />);
  expandAllSections();
  return r;
};
const openWhy = async () => { await screen.findByRole('tablist', { name: 'Why by camp' }); };
const beliefs = () => screen.getByRole('table', { name: /Skeptic/ });
const rowIds = () => [...beliefs().querySelectorAll('tbody.why-node')].map(tb => tb.querySelector('.why-node-id')?.textContent);

beforeEach(() => {
  vi.clearAllMocks(); resetWhyLookup(); localStorage.clear();
  loadTaxonomyFile.mockImplementation((n: string) => Promise.resolve((TAXONOMY as Record<string, unknown>)[n]));
  HTMLElement.prototype.scrollIntoView = vi.fn();
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1000 });
});

const ALL = ['skp-beliefs-001', 'skp-beliefs-002', 'skp-beliefs-003', 'skp-beliefs-004', 'skp-beliefs-005', 'skp-beliefs-999', 'skp-desires-001'];

describe('Why tab: every row in one table (t/2708)', () => {
  it('shows all seven nodes of the camp in one table, in the old group order, with the total on the tab', async () => {
    mount(); await openWhy();
    expect(rowIds()).toEqual(['skp-beliefs-001', 'skp-beliefs-002', 'skp-beliefs-003', 'skp-beliefs-004', 'skp-beliefs-005', 'skp-beliefs-999', 'skp-desires-001']);
    expect(rowIds().slice().sort()).toEqual(ALL.slice().sort());
    expect(screen.getByRole('tab', { name: /^Skeptic/ }).textContent).toContain('(7)');
  });
  it('has real column headers, no group subheaders and no Show button', async () => {
    mount(); await openWhy();
    const region = screen.getByRole('region', { name: 'Why' });
    expect(within(beliefs()).getAllByRole('columnheader').map(h => [h.textContent, h.getAttribute('scope')])).toEqual([['Node', 'col'], ['Label', 'col']]);
    expect(within(region).queryByRole('heading', { name: /Beliefs|Desires/ })).toBeNull();
    expect(within(region).queryByRole('button', { name: /^Show/ })).toBeNull();
    expect(within(region).queryByRole('button', { name: /^(Beliefs|Desires)/ })).toBeNull();
  });
  it('there is no Expand all or Collapse all in the camp pane', async () => {
    mount(); await openWhy();
    expect(within(screen.getByRole('region', { name: 'Why' })).queryByRole('button', { name: /^(Expand|Collapse) all/ })).toBeNull();
  });
  it('a find match inside a row opens that row and holds it open', async () => {
    mount({ query: 'unlisted', current: 0 });
    await screen.findByRole('tablist', { name: 'Why by camp' });
    await waitFor(() => expect(within(beliefs()).getByRole('button', { name: /skp-beliefs-999/ }).getAttribute('aria-expanded')).toBe('true'));
    expect(document.querySelector('[data-find-index="0"]')?.textContent).toBe('unlisted');
  });
  it('a find that matches nothing in a row leaves that row closed', async () => {
    mount({ query: 'first reason', current: 0 });
    await screen.findByRole('tablist', { name: 'Why by camp' });
    expect(within(beliefs()).getByRole('button', { name: /skp-desires-001/ })).toHaveAttribute('aria-expanded', 'false');
  });
});

describe('Why tab: the node card (the title is the link)', () => {
  it('opens the card of the row it sits on, not the first row\'s', async () => {
    mount(); await openWhy();
    fireEvent.click(within(beliefs()).getByRole('button', { name: 'Open card for Belief two' }));
    const card = await screen.findByTestId('why-node-card');
    expect(card.textContent).toContain('skp-beliefs-002');
    expect(card.textContent).not.toContain('skp-beliefs-001');
  });
  it('the title is a button named Open card for {label}, a sibling of the toggle, and there is no Card button', async () => {
    mount(); await openWhy();
    const title = within(beliefs()).getByRole('button', { name: 'Open card for Belief one' });
    expect(title.textContent).toBe('Belief one');
    expect(within(beliefs()).queryByRole('button', { name: 'Card' })).toBeNull();
    const toggle = within(beliefs()).getByRole('button', { name: /skp-beliefs-001/ });
    expect(toggle.contains(title)).toBe(false);
    expect(title.closest('tr')).toBe(toggle.closest('tr')); // one row: the id cell, then the label cell
    expect(title.compareDocumentPosition(toggle) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy(); // toggle first in tab order
    fireEvent.click(title);
    expect(await screen.findByTestId('why-node-card')).toBeTruthy();
    expect(toggle.getAttribute('aria-expanded')).toBe('false'); // the card did not toggle the references
  });
  it('pressing the toggle (the caret and id) does not open the card', async () => {
    mount(); await openWhy();
    fireEvent.click(within(beliefs()).getByRole('button', { name: /skp-beliefs-001/ }));
    expect(screen.queryByTestId('why-node-card')).toBeNull();
  });
  it('a node the taxonomy cannot find has no title button', async () => {
    mount(); await openWhy();
    expect(within(beliefs()).getByText('unknown node')).toBeTruthy();
    expect(within(beliefs()).getAllByRole('button', { name: /^Open card for/ })).toHaveLength(6);
  });
  it('is a table at every width (CSS): two columns, the id narrower at 390, rows at least 44px, no horizontal scroll', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const css = readFileSync(resolve(__dirname, 'WhyTab.css'), 'utf8');
    expect(css).toMatch(/\.why-table\s*\{[^}]*width:\s*100%[^}]*table-layout:\s*fixed/);
    expect(css).toMatch(/\.why-node-toggle\s*\{[^}]*min-height:\s*44px/);
    expect(css).toMatch(/@media \(max-width: 480px\)\s*\{[^@]*\.why-th-id, \.why-node-idcell \{ width: 6\.5rem/);
    expect(css).not.toMatch(/why-group|why-more|why-count/);
    expect(css).not.toContain('why-node-card-btn');
    expect(css).not.toMatch(/why-tier-(well-tested|cited)/);
  });
});
