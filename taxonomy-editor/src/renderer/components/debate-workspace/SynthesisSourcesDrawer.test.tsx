// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1201 (t/1196): the "What this argument drew on" link and drawer. SourcesPanel is stubbed (its own tests live with it);
// api.getNodeSources is the only bridge call the drawer makes, and it reads no sign-in state, so the same drawer loads for
// an anonymous session (the route is on the anon allowlist: server/security/anonGetAllowlist.ts, '/api/node-source-index/:nodeId').

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render as rtlRender, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import type { TranscriptEntry } from '@lib/debate/types';
import { buildSynthesisView } from '@lib/debate/synthesisView';

const getNodeSources = vi.fn();
vi.mock('@bridge', () => ({ api: { getNodeSources: (id: string) => getNodeSources(id), loadTaxonomyFile: () => Promise.resolve({ nodes: [{ id: 'n1', label: 'Grounding file label one' }, { id: 'n2', label: 'Grounding file label two' }] }) } })); // the panel's Why tab (t/1683) reads the taxonomy files
const labelFor = vi.fn((id: string) => (id === 'n2' ? 'Taxonomy label two' : ''));
vi.mock('../../hooks/useTaxonomyStore', () => ({ useTaxonomyStore: (sel: (s: unknown) => unknown) => sel({ getLabelForId: labelFor }) }));
const record = vi.fn();
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));
const panelProps = vi.fn();
vi.mock('../policy/SourcesPanel', () => ({
  SourcesPanel: (p: { nodeId: string; sources?: unknown; hideSummary?: boolean }) => {
    panelProps(p);
    return <div data-testid={`sp-${p.nodeId}`}>sources panel {p.nodeId}</div>;
  },
}));

import { SynthesisPanelView } from './SynthesisPanel';
import { expandAllSections } from './expandAllSections.test-util';
import * as T from './synthesisSourcesText';
import { PerspectiveProfileHost } from '../perspectiveProfile/PerspectiveProfileHost';
import { usePreferencesStore } from '../../store/preferencesStore';

import { topicWrapper } from '../../topic/testing';
import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';   // t/2778: the synthesis view takes the topic's camps (condition 1)
// t/2778: the Why-tab hooks (whyGrounding) read useTopic(), so every render here runs inside a TopicProvider with the built-in AI context.
const render = ((ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) => rtlRender(ui, { ...options, wrapper: topicWrapper() })) as typeof rtlRender;

const docs = (n: number) => ({ sources: Array.from({ length: n }, (_, i) => ({ canonicalDocId: `doc-${i}` })), cards: {}, indexVersion: 1 });
const refsOf = (n: number) => Array.from({ length: n }, (_, i) => ({ node_id: `n${i + 1}`, label: `Node ${i + 1}`, relevance: `why ${i + 1}`, relevance_score: 1 - i / 20 }));
const transcriptWith = (refs: unknown[]): TranscriptEntry[] => [
  { id: 'e1', timestamp: 't', type: 'statement', speaker: 'safetyist', content: 'We need a pause.', taxonomy_refs: refs } as unknown as TranscriptEntry,
];
function mount(refs: unknown[], withTranscript = true) {
  const view = buildSynthesisView({ camps: BUILTIN_AI_CONTEXT,
    synthesis: {
      topic_resolution: { restated_question: 'Q?', where_it_landed: 'Landed.', what_would_resolve_it: 'Data.' },
      areas_of_agreement: [{ point: 'agree', povers: ['safetyist', 'skeptic'] }],
      areas_of_disagreement: [{ point: 'A dispute?', type: 'EMPIRICAL', positions: [{ pover: 'safetyist', stance: 'Pause now.', entry_id: 'e1' }] }],
      preferences: [], cruxes: [], unresolved_questions: [],
    },
    debaters: ['accelerationist', 'safetyist', 'skeptic'], transcriptIds: ['e1'],
  });
  const r = render(<SynthesisPanelView debateId="d1" view={view} transcript={withTranscript ? transcriptWith(refs) : undefined} />);
  expandAllSections(); // the sections start closed (t/2624)
  return r;
}
const openLink = () => screen.getByRole('button', { name: /drew on/ });

beforeEach(() => { vi.clearAllMocks(); localStorage.clear(); HTMLElement.prototype.scrollIntoView = vi.fn(); usePreferencesStore.setState({ viewMode: 'advanced' }); }); // t/1806: the links are Advanced only

describe('the link', () => {
  it('shows the count of listed positions and names the statement', () => {
    getNodeSources.mockResolvedValue(docs(1));
    mount(refsOf(3));
    expect(openLink().textContent).toBe('What this drew on (3)');
    expect(openLink().getAttribute('aria-haspopup')).toBe('dialog');
    expect(openLink().getAttribute('aria-label')).toMatch(/^What S\d+ \(Safetyist\) drew on$/);
    expect(getNodeSources).not.toHaveBeenCalled(); // no fetch just to count
  });
  it('t/1806: Advanced only: in the Simple view no link renders, and no empty wrapper is left behind', () => {
    getNodeSources.mockResolvedValue(docs(1));
    usePreferencesStore.setState({ viewMode: 'simple' });
    const { container } = mount(refsOf(3));
    expect(screen.queryByRole('button', { name: /drew on/ })).toBeNull();
    expect(container.querySelector('.syn-drew-link')).toBeNull();
    expect(screen.getAllByRole('link', { name: /^Show in transcript/ }).length).toBeGreaterThan(0); // the rest of the position is intact
    usePreferencesStore.setState({ viewMode: 'advanced' });
  });
  it('t/1806 (Quality p/57#735): Advanced shows the link, and a switch either way updates the open panel without a reload', () => {
    getNodeSources.mockResolvedValue(docs(1));
    usePreferencesStore.setState({ viewMode: 'advanced' });
    mount(refsOf(3));
    expect(screen.getAllByRole('button', { name: /drew on/ }).length).toBeGreaterThan(0);
    act(() => { usePreferencesStore.setState({ viewMode: 'simple' }); });
    expect(screen.queryByRole('button', { name: /drew on/ })).toBeNull();
    expect(screen.getAllByRole('link', { name: /^Show in transcript/ }).length).toBeGreaterThan(0);
    act(() => { usePreferencesStore.setState({ viewMode: 'advanced' }); });
    expect(screen.getAllByRole('button', { name: /drew on/ }).length).toBeGreaterThan(0);
  });
  it('is absent without a transcript (nothing implied)', () => {
    mount(refsOf(3), false);
    expect(screen.queryByRole('button', { name: /drew on/ })).toBeNull();
  });
  it('is present, and the drawer says so, for a statement that listed no positions', async () => {
    mount([]);
    fireEvent.click(openLink());
    expect(screen.getByRole('note').textContent).toBe(T.DREW_ON_NO_REFS_NOTICE);
    expect(getNodeSources).not.toHaveBeenCalled();
  });
});

describe('drawer camp chip (t/1450, Design p/409#53 option A)', () => {
  it('closes the drawer and opens the profile in one action; focus returns to the link that opened the drawer, which stays closed', async () => {
    getNodeSources.mockResolvedValue(docs(1));
    mount([{ node_id: 'saf-beliefs-001', label: 'Safety first', relevance: 'why', relevance_score: 1 }]);
    render(<PerspectiveProfileHost />);
    const link = openLink();
    link.focus();
    fireEvent.click(link);
    const chip = await screen.findByRole('button', { name: 'Safetyist perspective, read the profile' });
    expect(chip.getAttribute('aria-haspopup')).toBeNull(); // no card inside the modal
    fireEvent.click(chip);
    expect(screen.queryByRole('dialog', { name: T.DREW_ON_TITLE })).toBeNull();
    const profile = screen.getByRole('dialog');
    expect(profile.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(link);
    await new Promise(r => setTimeout(r, 30)); // a stray next-frame focus would show here
    expect(document.activeElement).toBe(link);
    expect(screen.queryByRole('dialog', { name: T.DREW_ON_TITLE })).toBeNull(); // not reopened
  });
  it("keeps the drawer's own Escape: it closes the drawer only and opens no profile", async () => {
    getNodeSources.mockResolvedValue(docs(1));
    mount([{ node_id: 'saf-beliefs-001', label: 'Safety first', relevance: 'why', relevance_score: 1 }]);
    render(<PerspectiveProfileHost />);
    fireEvent.click(openLink());
    const dlg = await screen.findByRole('dialog', { name: T.DREW_ON_TITLE });
    fireEvent.keyDown(dlg, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('synthesis camp chips (t/1398)', () => {
  it("a position's camp chip opens the About this perspective card", () => {
    mount(refsOf(1));
    const chip = screen.getByRole('button', { name: 'Safetyist about this perspective', hidden: true });
    expect(chip.classList.contains('syn-camp-chip')).toBe(true);
    fireEvent.click(chip);
    expect(screen.getByRole('dialog', { name: 'About this perspective' })).toBeTruthy();
  });
});

describe('the drawer', () => {
  it('t/1377: hands SourcesPanel the response it fetched, with hideSummary, so each node is fetched once', async () => {
    const res = docs(2);
    getNodeSources.mockResolvedValue(res);
    mount(refsOf(1));
    fireEvent.click(openLink());
    await screen.findByTestId('sp-n1');
    const last = panelProps.mock.calls.at(-1)?.[0];
    expect(last).toMatchObject({ nodeId: 'n1', hideSummary: true });
    expect(last.sources).toEqual(res);
    expect(getNodeSources).toHaveBeenCalledTimes(1);
  });
  it('is a labelled modal dialog with the agreed title and explanation, and no word of a quote', async () => {
    getNodeSources.mockResolvedValue(docs(2));
    mount(refsOf(2));
    fireEvent.click(openLink());
    const dlg = await screen.findByRole('dialog', { name: T.DREW_ON_TITLE });
    expect(dlg.getAttribute('aria-modal')).toBe('true');
    expect(within(dlg).getByText(T.DREW_ON_EXPLANATION)).toBeTruthy();
    expect(within(dlg).getByText('We need a pause.')).toBeTruthy();
    // t/1365: the AI relevance is labelled 'Why the debater cited this (written by AI)'; the statement is labelled too.
    expect(within(dlg).getAllByText(T.DREW_ON_WHY_CITED)).toHaveLength(2);
    expect(within(dlg).getByText('why 1')).toBeTruthy();
    expect(within(dlg).getByText(T.DREW_ON_THIS_STATEMENT)).toBeTruthy();
  });

  it('fetches at most 5 nodes on open, and the rest only on Show N more', async () => {
    getNodeSources.mockResolvedValue(docs(1));
    mount(refsOf(7));
    fireEvent.click(openLink());
    await waitFor(() => expect(getNodeSources).toHaveBeenCalledTimes(5));
    fireEvent.click(screen.getByRole('button', { name: 'Show 2 more' }));
    await waitFor(() => expect(getNodeSources).toHaveBeenCalledTimes(7));
    expect(getNodeSources.mock.calls.map(c => c[0])).toEqual(['n1', 'n2', 'n3', 'n4', 'n5', 'n6', 'n7']);
  });

  it('partly sourced: headings with counts, sourced first; a sourced row shows its sources under a plain heading with the counts in words, the other none (t/1365)', async () => {
    getNodeSources.mockImplementation((id: string) => Promise.resolve(id === 'n2' ? docs(3) : docs(0)));
    mount(refsOf(2));
    fireEvent.click(openLink());
    await screen.findByText(T.groupWithDocuments(1));
    expect(screen.getByText(T.groupNoSource(1))).toBeTruthy();
    const n2 = (await screen.findByTestId('sp-n2')).closest('li')!;
    expect(within(n2).getByRole('heading', { name: T.DREW_ON_SOURCES_HEADING })).toBeTruthy();
    expect(within(n2).getByText('3 documents, 3 references')).toBeTruthy();
    const n1 = screen.getAllByRole('listitem').find(li => li.getAttribute('data-node-id') === 'n1')!;
    expect(within(n1).queryByRole('heading', { name: T.DREW_ON_SOURCES_HEADING })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Documents \(/ })).toBeNull(); // no underlined toggle any more
  });

  it('none sourced: the rows still list, with the none notice', async () => {
    getNodeSources.mockResolvedValue(docs(0));
    mount(refsOf(2));
    fireEvent.click(openLink());
    expect((await screen.findByRole('note')).textContent).toBe(T.DREW_ON_NONE_NOTICE);
    expect(screen.getByText('Node 1')).toBeTruthy();
    expect(screen.queryByText(/With documents/)).toBeNull();
  });

  it('a failed row says so, never "none"; Try again refetches that node only; one WARN is recorded', async () => {
    getNodeSources.mockImplementation((id: string) => (id === 'n1' ? Promise.reject(new Error('boom')) : Promise.resolve(docs(1))));
    mount(refsOf(2));
    fireEvent.click(openLink());
    expect(await screen.findByText(new RegExp(T.DREW_ON_ROW_FAILED))).toBeTruthy();
    expect(screen.queryByRole('note')).toBeNull();
    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0][0]).toMatchObject({ type: 'system.error', level: 'warn', component: 'synthesis-sources-drawer' });
    getNodeSources.mockResolvedValue(docs(1));
    fireEvent.click(screen.getByRole('button', { name: T.DREW_ON_RETRY }));
    await waitFor(() => expect(screen.queryByText(new RegExp(T.DREW_ON_ROW_FAILED))).toBeNull());
    expect(getNodeSources.mock.calls.filter(c => c[0] === 'n1')).toHaveLength(2);
    expect(getNodeSources.mock.calls.filter(c => c[0] === 'n2')).toHaveLength(1);
  });

  it('every row failed: one line at the top with Try again all', async () => {
    getNodeSources.mockRejectedValue(new Error('down'));
    mount(refsOf(2));
    fireEvent.click(openLink());
    expect(await screen.findByText(new RegExp(T.DREW_ON_ALL_FAILED))).toBeTruthy();
    expect(screen.getByRole('button', { name: T.DREW_ON_RETRY_ALL })).toBeTruthy();
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('Esc closes it and focus returns to the link; the scrim closes it too', async () => {
    getNodeSources.mockResolvedValue(docs(1));
    mount(refsOf(1));
    const link = openLink();
    link.focus();
    fireEvent.click(link);
    const dlg = await screen.findByRole('dialog');
    fireEvent.keyDown(dlg, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(link));
    fireEvent.click(link);
    fireEvent.click(await screen.findByTestId('syn-drew-scrim'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('keeps Tab inside the dialog', async () => {
    getNodeSources.mockResolvedValue(docs(0));
    mount(refsOf(1));
    fireEvent.click(openLink());
    const dlg = await screen.findByRole('dialog');
    const close = within(dlg).getByRole('button', { name: T.DREW_ON_CLOSE });
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(dlg, { key: 'Tab', shiftKey: true });
    expect(dlg.contains(document.activeElement)).toBe(true);
  });

  it('loads with no sign-in state at all: api.getNodeSources is the only call (anonymous session)', async () => {
    getNodeSources.mockResolvedValue(docs(2));
    mount(refsOf(1));
    fireEvent.click(openLink());
    expect(await screen.findByText('2 documents, 2 references')).toBeTruthy();
    expect(getNodeSources).toHaveBeenCalledWith('n1');
  });
});

describe('the node row title', () => {
  it('shows the taxonomy label, the id in a mono tag under it; the id alone when nothing resolves; a camp chip with the camp name for a camp node (t/1365)', async () => {
    getNodeSources.mockResolvedValue(docs(0));
    mount([{ node_id: 'n2', relevance: 'r' }, { node_id: 'saf-beliefs-001', relevance: 'r' }, { node_id: 'sit-091', relevance: 'r' }]);
    fireEvent.click(openLink());
    const rows = await screen.findAllByRole('listitem');
    const byId = (id: string) => rows.find(r => r.getAttribute('data-node-id') === id)!;
    expect(byId('n2').querySelector('.syn-drew-node')?.textContent).toBe('Taxonomy label two');
    expect(byId('n2').querySelector('.syn-drew-id')?.tagName).toBe('CODE');
    expect(byId('n2').querySelector('.syn-drew-id')?.textContent).toBe('n2');
    expect(byId('sit-091').querySelector('.syn-drew-node')?.textContent).toBe('sit-091');
    expect(byId('sit-091').querySelector('.syn-drew-id')).toBeNull();
    expect(byId('sit-091').querySelector('.syn-drew-dot')).toBeNull();
    expect(byId('saf-beliefs-001').querySelector('.syn-drew-dot.syn-camp-saf')).toBeTruthy();
    // t/1450: the chip is a button named '<Camp> perspective, read the profile'; its visible text is the camp name.
    const campChip = byId('saf-beliefs-001').querySelector('.syn-drew-camp-chip');
    expect(campChip?.tagName).toBe('BUTTON');
    expect(campChip?.textContent).toBe('Safetyist perspective, read the profile');
    expect(campChip?.querySelector('.perspective-chip-sr')?.textContent).toBe('perspective, read the profile');
    expect(byId('sit-091').querySelector('.syn-drew-camp-chip')).toBeNull();
  });
});

describe('the strings', () => {
  it('no string claims the statement is cited in, or comes from, a document', () => {
    const all = Object.values(T).map(v => (typeof v === 'string' ? v : v(2 as never, 'x' as never))).join(' ');
    expect(all).not.toMatch(/\b(cited in|comes from)\b/i);
  });
});

// t/1210: pins for Quality's mutation survivors on #5905. A failed fetch is never counted as "none".
describe('a failed fetch is never counted as none (t/1210, TL condition)', () => {
  const fail = (...ids: string[]) => (id: string) => (ids.includes(id) ? Promise.reject(new Error('down')) : Promise.resolve(docs(0)));

  it('one node fails, the rest have no documents: no none notice, no No-source heading, the failed row says so', async () => {
    getNodeSources.mockImplementation(fail('n1'));
    mount(refsOf(2));
    fireEvent.click(openLink());
    expect(await screen.findByText(new RegExp(T.DREW_ON_ROW_FAILED))).toBeTruthy();
    expect(screen.queryByRole('note')).toBeNull();
    expect(screen.queryByText(/No source recorded/)).toBeNull();
    expect(screen.queryByText(new RegExp(T.DREW_ON_ALL_FAILED))).toBeNull(); // only one of two failed
  });

  it('a failed row stays out of the No source recorded group even when another row is sourced and a third has none', async () => {
    getNodeSources.mockImplementation((id: string) => (id === 'n1' ? Promise.reject(new Error('down')) : Promise.resolve(id === 'n2' ? docs(2) : docs(0))));
    mount(refsOf(3));
    fireEvent.click(openLink());
    expect(await screen.findByText(new RegExp(T.DREW_ON_ROW_FAILED))).toBeTruthy();
    await waitFor(() => expect(getNodeSources).toHaveBeenCalledTimes(3));
    expect(screen.queryByText(/No source recorded/)).toBeNull(); // headings wait until nothing is pending or failed
    expect(screen.getByText('2 documents, 2 references')).toBeTruthy();
    // Order is the group: the failed row is with the unsettled rows (score order), the none row is last.
    expect(within(screen.getByRole('dialog')).getAllByRole('listitem').map(li => li.getAttribute('data-node-id'))).toEqual(['n1', 'n2', 'n3']);
  });

  it('after Try again succeeds with no documents the row joins the none state', async () => {
    getNodeSources.mockImplementationOnce(() => Promise.reject(new Error('down'))).mockResolvedValue(docs(0));
    mount(refsOf(1));
    fireEvent.click(openLink());
    fireEvent.click(await screen.findByRole('button', { name: T.DREW_ON_RETRY }));
    expect((await screen.findByRole('note')).textContent).toBe(T.DREW_ON_NONE_NOTICE);
  });

  it('a slow fetch shows Loading and no none notice', async () => {
    getNodeSources.mockImplementation(() => new Promise(() => {}));
    mount(refsOf(2));
    fireEvent.click(openLink());
    expect(await screen.findAllByText(T.DREW_ON_LOADING)).toHaveLength(2);
    expect(screen.queryByRole('note')).toBeNull();
  });
});

describe('the none and all-failed clauses (t/1210)', () => {
  it('the none notice waits for the hidden rows: 7 refs, 5 without documents, not shown until Show 2 more settles', async () => {
    getNodeSources.mockResolvedValue(docs(0));
    mount(refsOf(7));
    fireEvent.click(openLink());
    await waitFor(() => expect(getNodeSources).toHaveBeenCalledTimes(5));
    await screen.findAllByText('Node 1');
    expect(screen.queryByRole('note')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show 2 more' }));
    expect((await screen.findByRole('note')).textContent).toBe(T.DREW_ON_NONE_NOTICE);
  });

  it('a statement with no refs shows the no-refs notice only, never the none notice, and no failure line', async () => {
    mount([]);
    fireEvent.click(openLink());
    expect(screen.getAllByRole('note')).toHaveLength(1);
    expect(screen.getByRole('note').textContent).toBe(T.DREW_ON_NO_REFS_NOTICE);
    expect(screen.queryByText(new RegExp(T.DREW_ON_ALL_FAILED))).toBeNull();
  });

  it('the all-failed line appears only when every shown row failed, and Retry all refetches every row', async () => {
    getNodeSources.mockRejectedValue(new Error('down'));
    mount(refsOf(2));
    fireEvent.click(openLink());
    await screen.findByText(new RegExp(T.DREW_ON_ALL_FAILED));
    getNodeSources.mockResolvedValue(docs(1));
    getNodeSources.mockClear();
    fireEvent.click(screen.getByRole('button', { name: T.DREW_ON_RETRY_ALL }));
    await waitFor(() => expect(getNodeSources.mock.calls.map(c => c[0]).sort()).toEqual(['n1', 'n2']));
    await waitFor(() => expect(screen.queryByText(new RegExp(T.DREW_ON_ALL_FAILED))).toBeNull());
  });
});

describe('focus wrap in the drawer (t/1210)', () => {
  it('Shift+Tab on the first control wraps to the last, and Tab on the last wraps to the first', async () => {
    getNodeSources.mockResolvedValue(docs(1));
    mount(refsOf(2));
    fireEvent.click(openLink());
    const dlg = await screen.findByRole('dialog');
    await screen.findAllByText('1 document, 1 reference');
    const ctrls = [...dlg.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])')].filter(el => !el.closest('[hidden]'));
    const first = ctrls[0], last = ctrls[ctrls.length - 1];
    expect(first.textContent).toBe(T.DREW_ON_CLOSE);
    expect(last).not.toBe(first);
    first.focus();
    fireEvent.keyDown(dlg, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);
    fireEvent.keyDown(dlg, { key: 'Tab' });
    expect(document.activeElement).toBe(first);
  });
});

describe('the link at panel level (t/1210)', () => {
  it('a statement with no refs still gets a link, counted (0); an entry missing from the transcript gets none', () => {
    mount([]);
    expect(openLink().textContent).toBe('What this drew on (0)');
  });
  it('no link when the transcript is given but does not hold the statement', () => {
    const view = buildSynthesisView({ camps: BUILTIN_AI_CONTEXT,
      synthesis: {
        topic_resolution: { restated_question: 'Q?', where_it_landed: 'Landed.', what_would_resolve_it: 'Data.' },
        areas_of_agreement: [{ point: 'agree', povers: ['safetyist', 'skeptic'] }],
        areas_of_disagreement: [{ point: 'A dispute?', type: 'EMPIRICAL', positions: [{ pover: 'safetyist', stance: 'Pause now.', entry_id: 'e1' }] }],
        preferences: [], cruxes: [], unresolved_questions: [],
      },
      debaters: ['accelerationist', 'safetyist', 'skeptic'], transcriptIds: ['e1'],
    });
    render(<SynthesisPanelView debateId="d1" view={view} transcript={[]} />);
    expect(screen.queryByRole('button', { name: /drew on/ })).toBeNull();
  });
});

describe('t/1365: resize handle and the AI relevance clamp', () => {
  it('the drawer has the resize handle after Close, and its width comes from the hook', async () => {
    getNodeSources.mockResolvedValue(docs(1));
    mount(refsOf(1));
    fireEvent.click(openLink());
    const dlg = await screen.findByRole('dialog');
    const h = within(dlg).getByRole('separator', { name: 'Resize sources panel' });
    expect(dlg.style.getPropertyValue('--syn-drew-width')).toBe('420px');
    fireEvent.keyDown(h, { key: 'ArrowLeft' });
    expect(dlg.style.getPropertyValue('--syn-drew-width')).toBe('436px');
    // Esc inside the handle still closes the drawer (the dialog's own key handler).
    fireEvent.keyDown(h, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('a long relevance is clamped with More, which expands it and becomes Less', async () => {
    getNodeSources.mockResolvedValue(docs(0));
    const long = 'x'.repeat(300);
    mount([{ node_id: 'n1', label: 'Node 1', relevance: long, relevance_score: 1 }]);
    fireEvent.click(openLink());
    const text = await screen.findByText(long);
    expect(text.className).toContain('syn-drew-clamp');
    const more = screen.getByRole('button', { name: T.DREW_ON_MORE });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(more);
    expect(text.className).not.toContain('syn-drew-clamp');
    expect(screen.getByRole('button', { name: T.DREW_ON_LESS }).getAttribute('aria-expanded')).toBe('true');
  });

  it('a short relevance has no More', async () => {
    getNodeSources.mockResolvedValue(docs(0));
    mount(refsOf(1));
    fireEvent.click(openLink());
    await screen.findByText('why 1');
    expect(screen.queryByRole('button', { name: T.DREW_ON_MORE })).toBeNull();
  });

  it.each([[240, false], [241, true]])('a relevance of %i characters has More: %s (the threshold, Quality #6106 survivor)', async (n, more) => {
    getNodeSources.mockResolvedValue(docs(0));
    const text = 'y'.repeat(n);
    mount([{ node_id: 'n1', label: 'Node 1', relevance: text, relevance_score: 1 }]);
    fireEvent.click(openLink());
    await screen.findByText(text);
    expect(!!screen.queryByRole('button', { name: T.DREW_ON_MORE })).toBe(more);
  });

  it('the counts are spelled out in words, singular and plural', () => {
    expect(T.sourceCounts(1, 1)).toBe('1 document, 1 reference');
    expect(T.sourceCounts(2, 5)).toBe('2 documents, 5 references');
  });
});

describe('t/1365: the real drawer at min, default and max width (TL p/407#25, component evidence)', () => {
  it('opens at the default 420, Home gives 360, End gives the max for a 1280 window (800); aria-valuenow follows the width', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
    getNodeSources.mockResolvedValue(docs(1));
    mount(refsOf(1));
    fireEvent.click(openLink());
    const dlg = await screen.findByRole('dialog');
    const h = within(dlg).getByRole('separator', { name: 'Resize sources panel' });
    const now = () => [h.getAttribute('aria-valuenow'), dlg.style.getPropertyValue('--syn-drew-width')];
    expect(now()).toEqual(['420', '420px']);
    expect([h.getAttribute('aria-valuemin'), h.getAttribute('aria-valuemax')]).toEqual(['360', '800']);
    fireEvent.keyDown(h, { key: 'Home' });
    expect(now()).toEqual(['360', '360px']);
    fireEvent.keyDown(h, { key: 'End' });
    expect(now()).toEqual(['800', '800px']);
  });
});
