// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1683 (docs/ux/debate-why-tab.md): the synthesis Why tab, BDI grounding by camp.
import { expandAllSections } from './expandAllSections.test-util';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render as rtlRender, screen, fireEvent, within, waitFor, cleanup } from '@testing-library/react';
import type { TranscriptEntry } from '@lib/debate/types';
import { buildSynthesisView } from '@lib/debate/synthesisView';

const loadTaxonomyFile = vi.fn();
vi.mock('@bridge', () => ({ api: { loadTaxonomyFile: (n: string) => loadTaxonomyFile(n), getNodeSources: vi.fn() } }));
const record = vi.fn();
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));
vi.mock('../../hooks/useTaxonomyStore', () => ({ useTaxonomyStore: (sel: (s: unknown) => unknown) => sel({ getLabelForId: () => '' }) }));
const land = vi.fn();
vi.mock('./landOnStatement', () => ({ landOnStatement: (...a: unknown[]) => land(...a) }));

import { SynthesisPanelView } from './SynthesisPanel';
import { groundingFor, groundingCategoryIn } from '@lib/debate/grounding';
import { resetWhyLookup, type GroundingLookup } from './whyGrounding';
import { groupsOf } from './WhyTab';

import { topicWrapper } from '../../topic/testing';
import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';   // t/2778: the grounding category takes the topic's camps (condition 1)
// t/2778: the Why-tab hooks (whyGrounding) read useTopic(), so every render here runs inside a TopicProvider with the built-in AI context.
const render = ((ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) => rtlRender(ui, { ...options, wrapper: topicWrapper() })) as typeof rtlRender;

const entry = (id: string, speaker: string, refs: [string, string][]): TranscriptEntry =>
  ({ id, timestamp: 't', type: 'statement', speaker, content: 'x', taxonomy_refs: refs.map(([node_id, relevance]) => ({ node_id, relevance })) }) as unknown as TranscriptEntry;

// index: 0 hidden-ish opening by accelerationist, 1 safetyist, 2 moderator (no camp), 3 skeptic, 4 safetyist again
const transcript: TranscriptEntry[] = [
  entry('e0', 'accelerationist', [['acc-beliefs-001', 'acc reason one'], ['sit-026', 'acc on the situation']]),
  entry('e1', 'safetyist', [['saf-desires-026', 'saf reason'], ['sit-026', 'saf on the situation']]),
  entry('e2', 'system', [['saf-beliefs-777', 'moderator ref must not count']]),
  entry('e3', 'skeptic', [['skp-beliefs-035', 'skp reason three'], ['skp-intentions-107', 'skp intention']]),
  entry('e4', 'safetyist', [['saf-desires-026', 'saf reason again'], ['saf-beliefs-099', 'missing from the taxonomy']]),
];
const TAXONOMY: Record<string, unknown> = {
  accelerationist: { nodes: [{ id: 'acc-beliefs-001', label: 'Acc belief one', graph_attributes: { debate_tested: { tier: 'contested' } } }] },
  safetyist: { nodes: [{ id: 'saf-desires-026', label: 'Uniform disclosure', graph_attributes: { debate_tested: { tier: 'well_tested' } } }] },
  skeptic: { nodes: [{ id: 'skp-beliefs-035', label: 'Systems fail outside training', graph_attributes: { debate_tested: { tier: 'cited' } } }, { id: 'skp-intentions-107', label: 'Coupling audits', graph_attributes: { debate_tested: { tier: 'untested' } } }] },
  situations: { nodes: [{ id: 'sit-026', label: 'Bouncing back from AI failures' }] },
};

const lookup: GroundingLookup = {
  label: id => ({ 'acc-beliefs-001': 'Acc belief one', 'sit-026': 'Sit' } as Record<string, string>)[id],
  tier: id => (id === 'acc-beliefs-001' ? 'contested' : undefined),
};

describe('groundingFor (the shared function, as the Why tab uses it)', () => {
  it('lists one node per distinct id with that camp\'s refs in transcript order, and keeps the full-transcript index', () => {
    const { nodes } = groundingFor(transcript, lookup, { camps: BUILTIN_AI_CONTEXT, speakers: ['safetyist'] });
    const sit = nodes.find(n => n.id === 'sit-026')!;
    expect(sit.refs.map(r => [r.entryId, r.index])).toEqual([['e1', 1]]);
    const des = nodes.find(n => n.id === 'saf-desires-026')!;
    expect(des.refs.map(r => r.index)).toEqual([1, 4]);
    expect(nodes.map(n => n.id)).toEqual(['saf-desires-026', 'sit-026', 'saf-beliefs-099']);
  });
  it('excludes moderator and system statements when speakers are the camps; a camp filter of none counts none', () => {
    const camps = ['accelerationist', 'safetyist', 'skeptic'];
    expect(groundingFor(transcript, lookup, { camps: BUILTIN_AI_CONTEXT, speakers: camps }).nodes.some(n => n.id === 'saf-beliefs-777')).toBe(false);
    expect(groundingFor(transcript, lookup, { camps: BUILTIN_AI_CONTEXT }).nodes.some(n => n.id === 'saf-beliefs-777')).toBe(true);
    expect(groundingFor(transcript, lookup, { camps: BUILTIN_AI_CONTEXT, speakers: [] }).nodes).toEqual([]);
  });
  it('a node with no taxonomy label is labelKnown false and carries the id; the tier key is absent when unknown', () => {
    const miss = groundingFor(transcript, lookup, { camps: BUILTIN_AI_CONTEXT }).nodes.find(n => n.id === 'saf-beliefs-099')!;
    expect([miss.label, miss.labelKnown, 'tier' in miss]).toEqual(['saf-beliefs-099', false, false]);
  });
  it('categories come from the id', () => {
    expect(['acc-beliefs-1', 'saf-desires-1', 'skp-intentions-1', 'sit-026', 'cc-x-1', 'weird'].map(id => groundingCategoryIn(BUILTIN_AI_CONTEXT, id))).toEqual(['beliefs', 'desires', 'intentions', 'situations', 'other', 'other']);
  });
  it('sorts rows by reference count (most first), then id', () => {
    const t = [entry('x0', 'skeptic', [['skp-beliefs-009', 'one']]), entry('x1', 'skeptic', [['skp-beliefs-020', 'a'], ['skp-beliefs-001', 'b']]), entry('x2', 'skeptic', [['skp-beliefs-020', 'c']])];
    const rows = groupsOf(groundingFor(t, lookup, { camps: BUILTIN_AI_CONTEXT }).nodes)[0].nodes.map(n => n.id);
    expect(rows).toEqual(['skp-beliefs-020', 'skp-beliefs-001', 'skp-beliefs-009']); // 020 has two references; the two with one sort by id
  });
  it('groups in BDI order then Situations, rows by reference count then id', () => {
    const nodes = groundingFor(transcript, lookup, { camps: BUILTIN_AI_CONTEXT }).nodes;
    const groups = groupsOf(nodes);
    expect(groups.map(g => g.category)).toEqual(['beliefs', 'desires', 'intentions', 'situations']);
    expect(groups[1].nodes.map(n => n.id)).toEqual(['saf-desires-026']);
    expect(groups[0].nodes[0].id).toBe('acc-beliefs-001'); // all one ref: by id
  });
});

const view = buildSynthesisView({ camps: BUILTIN_AI_CONTEXT,
  synthesis: {
    topic_resolution: { restated_question: 'Q?', where_it_landed: 'Landed.', what_would_resolve_it: 'Data.' },
    areas_of_agreement: [{ point: 'agree', povers: ['skeptic'] }], areas_of_disagreement: [], preferences: [], cruxes: [], unresolved_questions: [],
    argument_map: [{ claim_id: 'C1', claimant: 'skeptic' }],
  },
  debaters: ['accelerationist', 'safetyist', 'skeptic'],
});
const mount = (t: TranscriptEntry[] | null = transcript) => { const r = render(<SynthesisPanelView debateId="d1" view={view} transcript={t ?? undefined} />); expandAllSections(); return r; };
const whyTab = () => screen.getByRole('heading', { name: 'Why' });
/** t/1768: the Report is flat sections now (no tabs): the sections on the page, in order. */
const tabNames = () => [...document.querySelectorAll('[data-syn-section]')].map(e => e.getAttribute('data-syn-section'));

beforeEach(() => {
  vi.clearAllMocks(); resetWhyLookup(); localStorage.clear();
  loadTaxonomyFile.mockImplementation((n: string) => Promise.resolve(TAXONOMY[n]));
  HTMLElement.prototype.scrollIntoView = vi.fn();
});

describe('the Why tab', () => {
  it('is hidden when no camp statement cites a node, and reads no taxonomy', () => {
    mount([entry('e2', 'system', [['saf-beliefs-777', 'x']]), entry('e0', 'skeptic', [])]);
    expect(tabNames()).not.toContain('why');
    expect(loadTaxonomyFile).not.toHaveBeenCalled();
    cleanup();
    mount(null);
    expect(tabNames()).not.toContain('why');
  });
  it('sits after Strongest arguments or Common ground, with no count while loading and the distinct-node count when ready', async () => {
    loadTaxonomyFile.mockImplementation(() => new Promise(() => {}));
    mount();
    expect(whyTab()).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('Loading what each camp');
    cleanup();
    loadTaxonomyFile.mockImplementation((n: string) => Promise.resolve(TAXONOMY[n]));
    resetWhyLookup();
    mount();
    await screen.findByRole('tablist', { name: 'Why by camp' }); // six distinct nodes across the three camps: sit-026 is cited by two camps and counts once; the moderator's saf-beliefs-777 does not count
    const order = tabNames();
    expect(order.indexOf('why')).toBe(order.indexOf('common-ground') + 1);
  });
  it('sits between the argument tabs and Cruxes: Common ground, Why, Cruxes', async () => {
    const withCruxes = buildSynthesisView({ camps: BUILTIN_AI_CONTEXT,
      synthesis: {
        topic_resolution: { restated_question: 'Q?', where_it_landed: 'L.', what_would_resolve_it: 'D.' },
        areas_of_agreement: [{ point: 'agree', povers: ['skeptic'] }], areas_of_disagreement: [], preferences: [],
        cruxes: [{ question: 'A crux?', type: 'EMPIRICAL' }], unresolved_questions: ['Who pays?'],
      },
      debaters: ['accelerationist', 'safetyist', 'skeptic'],
    });
    render(<SynthesisPanelView debateId="d1" view={withCruxes} transcript={transcript} />); expandAllSections();
    await screen.findByRole('tablist', { name: 'Why by camp' });
    expect(tabNames()).toEqual(['common-ground', 'why', 'cruxes', 'open-questions']);
  });
  it('has one sub-tab per camp with its own node count, a shared node in both camps with each camp\'s own references', async () => {
    mount();
    await screen.findByRole('tablist', { name: 'Why by camp' });
    const camps = within(screen.getByRole('tablist', { name: 'Why by camp' })).getAllByRole('tab').map(t => t.textContent);
    expect(camps).toEqual(['Accelerationist (2)', 'Safetyist (3)', 'Skeptic (2)']);
    // Accelerationist is first: sit-026 with one reference
    const open = (id: string) => fireEvent.click(screen.getByText(id).closest('button') as HTMLElement);
    open('sit-026');
    expect(screen.getByText('acc on the situation')).toBeTruthy();
    expect(screen.queryByText('saf on the situation')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: /^Safetyist/ }));
    open('sit-026');
    expect(screen.getByText('saf on the situation')).toBeTruthy();
  });
  it('shows the label, no Well-tested chip, the count of references, and S-links that land on the card', async () => {
    mount();
    await screen.findByRole('tablist', { name: 'Why by camp' });
    fireEvent.click(screen.getByRole('tab', { name: /^Safetyist/ }));
    const row = screen.getByText('saf-desires-026').closest('tbody') as HTMLElement;
    expect(within(row).getByText('Uniform disclosure')).toBeTruthy();
    expect(within(row).queryByText('Well-tested')).toBeNull(); // t/2599: hidden (PI-approved)
    expect(within(row).getByText('2 references')).toBeTruthy();
    fireEvent.click(within(row).getByRole('button', { name: /saf-desires-026/ }));
    fireEvent.click(within(row).getByRole('button', { name: 'Go to statement S5' }));
    expect(land).toHaveBeenCalledWith('d1', 'e4');
    fireEvent.click(within(row).getByRole('button', { name: 'Go to statement S2' }));
    expect(land).toHaveBeenLastCalledWith('d1', 'e1');
  });
  it('only Contested is drawn (not Well-tested or Cited), no chip for an untested node, and unknown node with a WARN', async () => {
    mount();
    await screen.findByRole('tablist', { name: 'Why by camp' });
    fireEvent.click(screen.getByRole('tab', { name: /^Accelerationist/ }));
    expect(screen.getByText('Contested')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: /^Skeptic/ }));
    expect(screen.getByText('skp-beliefs-035')).toBeTruthy(); // a cited node: its row is there, with no Cited chip
    expect(screen.queryByText('Cited')).toBeNull();
    const untested = screen.getByText('skp-intentions-107').closest('tbody') as HTMLElement;
    expect(within(untested).queryByText(/Contested|Well-tested|Cited/)).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: /^Safetyist/ }));
    expect(screen.queryByText('Well-tested')).toBeNull();
    expect(screen.getByText('unknown node')).toBeTruthy();
    expect(record.mock.calls.some(c => c[0].level === 'warn' && /saf-beliefs-099/.test(c[0].message))).toBe(true);
  });
  it('keeps each camp\'s open rows when switching sub-tabs; there is no per-camp Expand all / Collapse all (t/2599)', async () => {
    mount();
    await screen.findByRole('tablist', { name: 'Why by camp' });
    fireEvent.click(screen.getByText('acc-beliefs-001').closest('button') as HTMLElement);
    fireEvent.click(screen.getByRole('tab', { name: /^Safetyist/ }));
    fireEvent.click(screen.getByRole('tab', { name: /^Accelerationist/ }));
    expect(screen.getByText('acc-beliefs-001').closest('button')).toHaveAttribute('aria-expanded', 'true');
    expect(within(screen.getByRole('region', { name: 'Why' })).queryByRole('button', { name: /^(Expand|Collapse) all/ })).toBeNull();
  });
  it('t/2708: each camp is one table with every node row, no group subheaders and no show-all or show-fewer button', async () => {
    mount();
    await screen.findByRole('tablist', { name: 'Why by camp' });
    const region = screen.getByRole('region', { name: 'Why' });
    const table = within(region).getByRole('table', { name: /Accelerationist/ });
    expect(within(table).getAllByRole('columnheader').map(h => h.textContent)).toEqual(['Node', 'Label']);
    expect(within(table).getByText('acc-beliefs-001')).toBeTruthy();
    expect(within(table).getByText('sit-026')).toBeTruthy(); // Situations is no longer closed away behind a subheader
    expect(region.querySelector('.why-group, .why-group-toggle, .why-more')).toBeNull();
    expect(within(region).queryByRole('button', { name: /Show all|Show fewer|^Beliefs|^Situations/ })).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: /^Safetyist/ }));
    expect(within(within(region).getByRole('table', { name: /Safetyist/ })).getAllByRole('rowgroup').filter(g => g.tagName === 'TBODY')).toHaveLength(3);
  });
  it('t/2708: a camp with more than five nodes in one category shows every row, in the old group order', async () => {
    const many = Array.from({ length: 7 }, (_, i) => entry(`m${i}`, 'skeptic', [[`skp-beliefs-${String(i + 1).padStart(3, '0')}`, 'r']]));
    mount([...many, entry('d0', 'skeptic', [['skp-desires-001', 'r']]), entry('i0', 'skeptic', [['skp-intentions-001', 'r']])]);
    await screen.findByRole('tablist', { name: 'Why by camp' });
    const ids = [...document.querySelectorAll('.why-table .why-node-id')].map(e => e.textContent);
    expect(ids).toEqual(['skp-beliefs-001', 'skp-beliefs-002', 'skp-beliefs-003', 'skp-beliefs-004', 'skp-beliefs-005', 'skp-beliefs-006', 'skp-beliefs-007', 'skp-desires-001', 'skp-intentions-001']);
  });
  it('t/2599: the intro says what a Contested badge means and that no badge is not a clean record', async () => {
    mount();
    await screen.findByRole('tablist', { name: 'Why by camp' });
    const intro = document.querySelector('.why-intro')?.textContent ?? '';
    expect(intro).toContain('A Contested badge marks a node that earlier debates challenged or that was revised after one.');
    expect(intro).toContain('carries no badge here');
    expect(intro).not.toMatch(/Well-tested|Cited/);
  });
  it('sub-tabs move with the arrow keys', async () => {
    mount();
    await screen.findByRole('tablist', { name: 'Why by camp' });
    const first = screen.getByRole('tab', { name: /^Accelerationist/ });
    fireEvent.keyDown(first, { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: /^Safetyist/ })).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(screen.getByRole('tab', { name: /^Safetyist/ }), { key: 'End' });
    expect(screen.getByRole('tab', { name: /^Skeptic/ })).toHaveAttribute('aria-selected', 'true');
  });
  it('shows ids without labels or chips when no taxonomy file loads, and says so in the log', async () => {
    loadTaxonomyFile.mockRejectedValue(new Error('down'));
    mount();
    await screen.findByRole('tablist', { name: 'Why by camp' });
    expect(screen.queryByText('Acc belief one')).toBeNull();
    expect(screen.queryByText('unknown node')).toBeNull();
    expect(screen.queryByText('Contested')).toBeNull();
    expect(screen.getByText('acc-beliefs-001')).toBeTruthy();
    expect(record.mock.calls.filter(c => c[0].level === 'warn' && /Failed to load taxonomy file/.test(c[0].message))).toHaveLength(4);
  });
  it('a file that throws synchronously is handled like one that rejects (ids without labels, the tab still shows)', async () => {
    loadTaxonomyFile.mockImplementation(() => { throw new Error('sync boom'); });
    mount();
    await screen.findByRole('tablist', { name: 'Why by camp' });
    expect(loadTaxonomyFile).toHaveBeenCalledTimes(4);
  });
  it('reads the taxonomy once for many debates (cached), and again after a read where nothing loaded', async () => {
    mount();
    await screen.findByRole('tablist', { name: 'Why by camp' });
    cleanup();
    mount();
    await screen.findByRole('tablist', { name: 'Why by camp' });
    expect(loadTaxonomyFile).toHaveBeenCalledTimes(4);
    cleanup(); resetWhyLookup(); loadTaxonomyFile.mockReset(); loadTaxonomyFile.mockRejectedValue(new Error('down'));
    mount();
    await waitFor(() => expect(loadTaxonomyFile).toHaveBeenCalledTimes(4));
    cleanup(); loadTaxonomyFile.mockImplementation((n: string) => Promise.resolve(TAXONOMY[n]));
    mount();
    await waitFor(() => expect(loadTaxonomyFile).toHaveBeenCalledTimes(8)); // the failed read was not kept
  });
});

describe('survivors pinned (t/1683, Quality on #6438)', () => {
  const ready = async () => { await screen.findByRole('tablist', { name: 'Why by camp' }); };
  it('the S link reads S5 as visible text, not only in its name (a raw index would read 4)', async () => {
    mount(); await ready();
    fireEvent.click(screen.getByRole('tab', { name: /^Safetyist/ }));
    const row = screen.getByText('saf-desires-026').closest('tbody') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: /saf-desires-026/ }));
    expect(within(row).getAllByRole('button', { name: /^Go to statement/ }).map(b => b.textContent)).toEqual(['S2', 'S5']);
  });
  it('open rows are per camp: opening a shared node in one camp leaves it closed in another', async () => {
    mount(); await ready();
    fireEvent.click(screen.getByText('sit-026').closest('button') as HTMLElement); // Accelerationist
    fireEvent.click(screen.getByRole('tab', { name: /^Safetyist/ }));
    expect(screen.getByText('sit-026').closest('button')).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(screen.getByRole('tab', { name: /^Accelerationist/ }));
    expect(screen.getByText('sit-026').closest('button')).toHaveAttribute('aria-expanded', 'true');
  });
  it('sits right after Strongest arguments when the synthesis has them', async () => {
    const withArgs = buildSynthesisView({ camps: BUILTIN_AI_CONTEXT,
      synthesis: { topic_resolution: { restated_question: 'Q?', where_it_landed: 'L.', what_would_resolve_it: 'D.' }, areas_of_agreement: [{ point: 'agree', povers: ['skeptic'] }], areas_of_disagreement: [], preferences: [], cruxes: [{ question: 'A crux?', type: 'EMPIRICAL' }], unresolved_questions: [] },
      debaters: ['accelerationist', 'safetyist', 'skeptic'],
      argumentNetwork: {
        nodes: [{ id: 'A1', text: 'Claim one', speaker: 'accelerationist', source_entry_id: 'e0', computed_strength: 0.9 }, { id: 'S1', text: 'Claim two', speaker: 'safetyist', source_entry_id: 'e1', computed_strength: 0.8 }],
        edges: [{ source: 'S1', target: 'A1', type: 'attacks' }],
      } as never,
    });
    render(<SynthesisPanelView debateId="d1" view={withArgs} transcript={transcript} />); expandAllSections();
    await screen.findByRole('tablist', { name: 'Why by camp' });
    expect(tabNames()).toEqual(['common-ground', 'strongest-arguments', 'why', 'cruxes']);
  });
  it('has no sub-tab for a camp with no nodes, and none for the moderator', async () => {
    const only = [entry('e0', 'skeptic', [['skp-beliefs-035', 'r']]), entry('e1', 'system', [['saf-beliefs-777', 'm']])];
    mount(only);
    await screen.findByRole('tablist', { name: 'Why by camp' });
    expect(within(screen.getByRole('tablist', { name: 'Why by camp' })).getAllByRole('tab').map(t => t.textContent)).toEqual(['Skeptic (1)']);
  });
  it('says 1 reference in the singular, and shows no chip for an untested node', async () => {
    mount(); await ready();
    fireEvent.click(screen.getByRole('tab', { name: /^Skeptic/ }));
    const untested = screen.getByText('skp-intentions-107').closest('tbody') as HTMLElement;
    expect(within(untested).getByText('1 reference')).toBeTruthy();
    expect(untested.querySelector('.why-tier')).toBeNull();
  });
  it('shows no chip and no label before the taxonomy has loaded (the loading panel)', () => {
    loadTaxonomyFile.mockImplementation(() => new Promise(() => {}));
    mount();
    expect(document.querySelector('.why-tier')).toBeNull();
    expect(document.querySelector('.why-node')).toBeNull();
  });
  it('logs the unknown-node WARN once per id even when two camps cite it', async () => {
    const t = [entry('e0', 'accelerationist', [['cc-x-001', 'a']]), entry('e1', 'safetyist', [['cc-x-001', 'b']])];
    mount(t);
    await screen.findByRole('tablist', { name: 'Why by camp' });
    const warns = record.mock.calls.filter(c => c[0].level === 'warn' && /cc-x-001/.test(c[0].message));
    expect(warns).toHaveLength(1);
  });
  it('a statement that cites one node twice lists two references with no duplicate keys', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    mount([entry('e0', 'skeptic', [['skp-beliefs-035', 'first'], ['skp-beliefs-035', 'second']])]);
    await screen.findByRole('tablist', { name: 'Why by camp' });
    fireEvent.click(screen.getByText('skp-beliefs-035').closest('button') as HTMLElement);
    expect(screen.getByText('2 references')).toBeTruthy();
    expect(screen.getByText('first')).toBeTruthy(); expect(screen.getByText('second')).toBeTruthy();
    expect(errors.mock.calls.some(c => /same key|unique "key"/.test(String(c[0])))).toBe(false);
    errors.mockRestore();
  });
  it('the camp sub-tabs scroll sideways at 390 instead of wrapping (CSS pin)', async () => {
    const { readFileSync } = await import('node:fs'); const { resolve } = await import('node:path');
    const css = readFileSync(resolve(__dirname, 'WhyTab.css'), 'utf8');
    expect(css).toMatch(/\.debate-mode-group\.why-camp-tabs \{[^}]*overflow-x: auto; flex-wrap: nowrap/);
  });
});

describe('more survivors (t/1683, Quality on #6438)', () => {
  const ready = async () => { await screen.findByRole('tablist', { name: 'Why by camp' }); };
  it('a row opened in one camp survives opening a row in another and coming back', async () => {
    mount(); await ready();
    fireEvent.click(screen.getByText('acc-beliefs-001').closest('button') as HTMLElement); // A
    fireEvent.click(screen.getByRole('tab', { name: /^Safetyist/ }));
    fireEvent.click(screen.getByText('saf-desires-026').closest('button') as HTMLElement); // B
    fireEvent.click(screen.getByRole('tab', { name: /^Accelerationist/ }));
    expect(screen.getByText('acc-beliefs-001').closest('button')).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(screen.getByRole('tab', { name: /^Safetyist/ }));
    expect(screen.getByText('saf-desires-026').closest('button')).toHaveAttribute('aria-expanded', 'true');
  });
  it('with no taxonomy loaded there is no unknown-node WARN and no chip (the ids are all that is known)', async () => {
    loadTaxonomyFile.mockRejectedValue(new Error('down'));
    mount(); await ready();
    expect(record.mock.calls.filter(c => /not in the taxonomy files/.test(c[0].message))).toHaveLength(0);
    expect(document.querySelector('.why-tier')).toBeNull();
  });
  it('the camp sub-tabs use a roving tabindex: the selected one is 0, the others -1, and it follows the arrow keys', async () => {
    mount(); await ready();
    const idx = () => within(screen.getByRole('tablist', { name: 'Why by camp' })).getAllByRole('tab').map(t => t.getAttribute('tabindex'));
    expect(idx()).toEqual(['0', '-1', '-1']);
    fireEvent.keyDown(screen.getByRole('tab', { name: /^Accelerationist/ }), { key: 'ArrowRight' });
    expect(idx()).toEqual(['-1', '0', '-1']);
  });
});

