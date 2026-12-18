// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1731, t/2599 (docs/ux/debate-why-tab.md §2a): a group shows its first five nodes until asked for more (Show all N), the groups are subheaders (Beliefs open), and a node title opens its card.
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

const headText = (el: HTMLElement) => (el.textContent ?? '').replace(/^[▾▸]/, '');

describe('Why tab: first five per group (t/2599)', () => {
  it('shows five rows of a six-node group and a Show all 6 button; the counts stay whole; no top-N note', async () => {
    mount(); await openWhy();
    expect(rowIds()).toEqual(['skp-beliefs-001', 'skp-beliefs-002', 'skp-beliefs-003', 'skp-beliefs-004', 'skp-beliefs-005']);
    expect(headText(within(beliefs()).getByRole('heading'))).toBe('Beliefs (6)');
    expect(within(beliefs()).getByRole('button', { name: 'Show all 6' }).getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByRole('tab', { name: /^Skeptic/ }).textContent).toContain('(7)');
  });
  it('Beliefs is open and Desires closed by default; the Desires subheader opens its one node, with no Show button', async () => {
    mount(); await openWhy();
    const head = (name: RegExp) => screen.getByRole('button', { name });
    expect(head(/^Beliefs/)).toHaveAttribute('aria-expanded', 'true');
    expect(head(/^Desires/)).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('skp-desires-001')).toBeNull();
    fireEvent.click(head(/^Desires/));
    const desires = screen.getByRole('region', { name: 'Desires: Skeptic' });
    expect(within(desires).getByText('skp-desires-001')).toBeTruthy();
    expect(within(desires).queryByRole('button', { name: /^Show/ })).toBeNull();
    expect(headText(within(desires).getByRole('heading'))).toBe('Desires (1)');
  });
  it('Show all N shows the whole group in place and becomes Show fewer, keeping focus on the button', async () => {
    mount(); await openWhy();
    const more = within(beliefs()).getByRole('button', { name: 'Show all 6' });
    more.focus();
    fireEvent.click(more);
    expect(rowIds()).toHaveLength(6);
    const fewer = within(beliefs()).getByRole('button', { name: 'Show fewer' });
    expect(fewer.getAttribute('aria-expanded')).toBe('true');
    expect(fewer).toHaveFocus();
    fireEvent.click(fewer);
    expect(rowIds()).toHaveLength(5);
  });
  it('there is no Expand all or Collapse all in the camp pane', async () => {
    mount(); await openWhy();
    expect(within(screen.getByRole('region', { name: 'Why' })).queryByRole('button', { name: /^(Expand|Collapse) all/ })).toBeNull();
  });
  it('a find match inside a hidden row shows its group in full and opens the row', async () => {
    mount({ query: 'unlisted', current: 0 });
    await screen.findByRole('tablist', { name: 'Why by camp' });
    await waitFor(() => expect(rowIds()).toHaveLength(6));
    expect(within(beliefs()).getByRole('button', { name: /skp-beliefs-999/ }).getAttribute('aria-expanded')).toBe('true');
    expect(document.querySelector('[data-find-index="0"]')?.textContent).toBe('unlisted');
    // the find holds the group open, so Show fewer is disabled rather than a button that visibly does nothing
    const fewer = within(beliefs()).getByRole('button', { name: 'Show fewer' });
    expect(fewer).toBeDisabled();
    expect(fewer.getAttribute('aria-expanded')).toBe('true');
  });
  it('a find match inside a closed group opens that group (and holds it open)', async () => {
    mount({ query: 'a desire', current: 0 });
    await screen.findByRole('tablist', { name: 'Why by camp' });
    const head = screen.getByRole('button', { name: /^Desires/ });
    await waitFor(() => expect(head).toHaveAttribute('aria-expanded', 'true'));
    expect(head).toBeDisabled();
    expect(document.querySelector('[data-find-index="0"]')?.textContent).toBe('a desire');
  });
  it('a closed group stays closed when the find has no match in it', async () => {
    mount({ query: 'first reason', current: 0 });
    await screen.findByRole('tablist', { name: 'Why by camp' });
    expect(screen.getByRole('button', { name: /^Desires/ })).toHaveAttribute('aria-expanded', 'false');
  });
});

describe('Why tab: group of exactly five', () => {
  it('a group of exactly five nodes has no Show button', async () => {
    const t5 = [entry('e0', [['skp-beliefs-001', 'a'], ['skp-beliefs-002', 'b'], ['skp-beliefs-003', 'c'], ['skp-beliefs-004', 'd'], ['skp-beliefs-005', 'e']])];
    renderWithTopic(<SynthesisPanelView debateId="d1" view={view} transcript={t5} />);
    expandAllSections();
    await openWhy();
    expect(rowIds()).toHaveLength(5);
    expect(within(beliefs()).queryByRole('button', { name: /^Show/ })).toBeNull();
    expect(headText(within(beliefs()).getByRole('heading'))).toBe('Beliefs (5)');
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
    expect(title.parentElement).toBe(toggle.parentElement);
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
    fireEvent.click(within(beliefs()).getByRole('button', { name: 'Show all 6' }));
    expect(within(beliefs()).getByText('unknown node')).toBeTruthy();
    expect(within(beliefs()).getAllByRole('button', { name: /^Open card for/ })).toHaveLength(5);
  });
  it('is compact (Design p/14#726, CSS): the 390 row has its id, chip and count on one line with the title directly under it, and the subheader is not a tall block', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const css = readFileSync(resolve(__dirname, 'WhyTab.css'), 'utf8');
    const narrow = css.slice(css.indexOf('@media (max-width: 480px)'), css.indexOf('@media (min-width: 640px)'));
    expect(/\.why-node-title\s*\{[^}]*order:\s*2[^}]*min-height:\s*0[^}]*padding:\s*0 0 var\(--sp-2\)/.test(narrow)).toBe(true);
    expect(/\.why-node-toggle\s*\{[^}]*min-height:\s*0/.test(narrow)).toBe(true);
    expect(/\.why-group-toggle\s*\{[^}]*min-height:\s*32px/.test(css)).toBe(true);
    expect(/\.why-group-toggle\s*\{[^}]*min-height:\s*44px/.test(narrow)).toBe(true); // a tap target at 390 (Design p/14#728)
  });
  it('puts the toggle, title, chip and count in columns at 640 px and wider, with no Card column (CSS)', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const css = readFileSync(resolve(__dirname, 'WhyTab.css'), 'utf8');
    const wide = css.slice(css.indexOf('@media (min-width: 640px)'));
    expect(wide).toMatch(/\.why-node-line\s*\{[^}]*grid-template-columns:\s*auto minmax\(0, 1fr\) 6\.5rem 7\.5rem/);
    for (const col of ['why-node-title', 'why-tier', 'why-node-count']) expect(wide).toContain(`.why-node-line > .${col}`);
    expect(css).not.toContain('why-node-card-btn');
    expect(css).not.toMatch(/why-tier-(well-tested|cited)/);
  });
});
