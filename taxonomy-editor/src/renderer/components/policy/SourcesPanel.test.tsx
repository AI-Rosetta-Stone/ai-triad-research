// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4336: per-node fetch (getNodeSources), one row per real document, per-node stale-while-revalidate cache.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor, act } from '@testing-library/react';
import { renderWithTopic as render } from '../../topic/testing';
import type { SourceReference, SourceCardMeta } from '../../../../../lib/sourceIndex/types';

const getNodeSources = vi.hoisted(() => vi.fn());
const openExternal = vi.hoisted(() => vi.fn());
vi.mock('@bridge', () => ({ api: { getNodeSources, openExternal } }));

const mockRecord = vi.hoisted(() => vi.fn());
vi.mock('@lib/flight-recorder/index', () => ({
  getGlobalRecorder: () => ({ record: mockRecord }),
}));

const { SourcesPanel, __resetSourcesCacheForTests } = await import('./SourcesPanel');
const { __resetGroupingWarnForTests } = await import('./sourceGrouping');

const ref = (over: Partial<SourceReference>): SourceReference => ({
  docId: 'doc-1', canonicalDocId: 'doc-1', title: 'AI Governance Report', pov: 'accelerationist', stance: 'aligned',
  point: 'Supports open development', verbatim: 'AI development should be open', excerptContext: 'Section 3.1',
  url: null, sourceType: 'paper', datePublished: '2025-06-01', ...over,
});
const CARD: SourceCardMeta = {
  title: 'AI Governance Report', url: 'https://example.org/report', authors: ['A. Author'],
  datePublished: '2025-06-01', topicTags: ['governance'], oneLiner: 'Argues for open development.',
};
const payload = (sources: SourceReference[], indexVersion = 1, cards: Record<string, SourceCardMeta> = {}) =>
  ({ sources, cards, indexVersion });

const TWO_REFS = payload([
  ref({}),
  ref({ stance: 'strongly_aligned', point: 'Promotes innovation', verbatim: '', excerptContext: '' }),
]);

const records = () => mockRecord.mock.calls.map(c => c[0]);
const firstRenders = () => records().filter(e => e.message === 'sources-panel.first-render');
const errors = () => records().filter(e => e.type === 'system.error');
const warns = () => records().filter(e => e.level === 'warn');

beforeEach(() => {
  getNodeSources.mockReset();
  openExternal.mockReset();
  mockRecord.mockClear();
  __resetSourcesCacheForTests();
  __resetGroupingWarnForTests();
});

describe('SourcesPanel fetch', () => {
  it('fetches only the open node, through getNodeSources', async () => {
    getNodeSources.mockResolvedValue(TWO_REFS);
    render(<SourcesPanel nodeId="acc-B-001" />);
    await screen.findByText(/2 references across 1 document/);
    expect(getNodeSources).toHaveBeenCalledWith('acc-B-001');
  });

  it('shows the empty state when the node has no sources', async () => {
    getNodeSources.mockResolvedValue(payload([]));
    render(<SourcesPanel nodeId="acc-B-999" />);
    await screen.findByText('No sources reference this node.');
  });
});

describe('SourcesPanel grouping (one row per real document)', () => {
  it('collapses split parts into one row and counts repeated references once', async () => {
    getNodeSources.mockResolvedValue(payload([
      ref({ docId: 'doc-1-1', canonicalDocId: 'doc-1', point: 'p1', verbatim: 'v1' }),
      ref({ docId: 'doc-1-2', canonicalDocId: 'doc-1', point: 'p1', verbatim: 'v1' }), // same reference, other part
      ref({ docId: 'doc-1-2', canonicalDocId: 'doc-1', point: 'p2', verbatim: 'v2' }),
      ref({ docId: 'doc-2', canonicalDocId: 'doc-2', title: 'Other Paper', point: 'p3' }),
    ]));
    render(<SourcesPanel nodeId="acc-B-001" />);
    await screen.findByText(/3 references across 2 documents/);
    expect(screen.getAllByText('AI Governance Report')).toHaveLength(1);
  });

  it('expands a row to show the source card and the distinct references, and collapses it again', async () => {
    getNodeSources.mockResolvedValue({ ...TWO_REFS, cards: { 'doc-1': CARD } });
    render(<SourcesPanel nodeId="acc-B-001" />);
    // t/4919: the row defaults open — wait for the default-expand effect, not just the title text.
    await waitFor(() => expect(screen.getByRole('link', { name: /example\.org\/report/ })).toBeInTheDocument());
    expect(screen.getByText('governance')).toBeInTheDocument();
    expect(screen.getByText('Argues for open development.')).toBeInTheDocument();
    expect(screen.getByText('Supports open development')).toBeInTheDocument();
    expect(screen.getByText('Strongly supports this position (Accelerationist view)')).toBeInTheDocument();
    expect(screen.getByText('Supports this position (Accelerationist view), Section 3.1')).toBeInTheDocument();
    fireEvent.click(screen.getAllByText('AI Governance Report')[0]);
    expect(screen.queryByText('Supports open development')).toBeNull();
  });

  it('shows a string verbatim as one quoted span (t/1226)', async () => {
    getNodeSources.mockResolvedValue(payload([ref({})]));
    render(<SourcesPanel nodeId="acc-B-001" />);
    expect(await screen.findByText('“AI development should be open”')).toBeInTheDocument();
  });

  it('shows an array verbatim as separate quoted spans joined by " ... ", never run on or comma-joined (t/1226)', async () => {
    getNodeSources.mockResolvedValue(payload([ref({ verbatim: ['open weights help audit', 'closed weights limit misuse'] })]));
    render(<SourcesPanel nodeId="acc-B-001" />);
    const quote = await screen.findByText('“open weights help audit” ... “closed weights limit misuse”');
    expect(quote.tagName).toBe('BLOCKQUOTE');
    expect(quote.textContent).not.toContain(',');
  });

  it('shows no quote for an empty array or blank spans (t/1226)', async () => {
    getNodeSources.mockResolvedValue(payload([ref({ verbatim: [] }), ref({ point: 'second', verbatim: ['  '] })]));
    const { container } = render(<SourcesPanel nodeId="acc-B-001" />);
    await screen.findByText(/2 references across 1 document/);
    expect(container.querySelector('.sources-panel-ref-verbatim')).toBeNull();
  });

  it('counts two references with the same array spans once, and tells different spans apart (t/1226 key)', async () => {
    getNodeSources.mockResolvedValue(payload([
      ref({ docId: 'doc-1-1', point: 'p1', verbatim: ['a', 'b'] }),
      ref({ docId: 'doc-1-2', point: 'p1', verbatim: ['a', 'b'] }), // same reference, other part
      ref({ docId: 'doc-1-2', point: 'p1', verbatim: ['a b'] }),    // one span 'a b' is the same text when joined: still the same reference
      ref({ docId: 'doc-1-2', point: 'p1', verbatim: ['a', 'c'] }),
    ]));
    render(<SourcesPanel nodeId="acc-B-001" />);
    await screen.findByText(/2 references across 1 document/);
  });

  it('without a card, a javascript: reference URL is not rendered as a link', async () => {
    getNodeSources.mockResolvedValue(payload([ref({ url: 'javascript:alert(1)' })]));
    render(<SourcesPanel nodeId="acc-B-001" />);
    await waitFor(() => expect(screen.getByText('AI Governance Report').closest('button')).toHaveAttribute('aria-expanded', 'true'));
    expect(screen.queryByRole('link')).toBeNull();
  });
});

describe('SourcesPanel default-expand (t/4919)', () => {
  it('expands the first document group by default once data loads, with aria-expanded set', async () => {
    getNodeSources.mockResolvedValue(payload([
      ref({ docId: 'doc-1', canonicalDocId: 'doc-1', title: 'AI Governance Report', point: 'p1' }),
      ref({ docId: 'doc-2', canonicalDocId: 'doc-2', title: 'Other Paper', point: 'p2' }),
    ]));
    render(<SourcesPanel nodeId="acc-B-001" />);
    await screen.findByText('AI Governance Report');
    await waitFor(() => expect(screen.getByText('AI Governance Report').closest('button')).toHaveAttribute('aria-expanded', 'true'));
    expect(screen.getByText('p1')).toBeInTheDocument();
    expect(screen.queryByText('p2')).toBeNull();
    expect(screen.getByText('Other Paper').closest('button')).toHaveAttribute('aria-expanded', 'false');
  });

  it('an empty node renders the empty state without throwing (nothing to default-expand)', async () => {
    getNodeSources.mockResolvedValue(payload([]));
    render(<SourcesPanel nodeId="acc-B-999" />);
    await screen.findByText('No sources reference this node.');
  });

  it('collapsing the default-expanded group holds across a background revalidation for the same node (Quality condition)', async () => {
    // Warm the per-node cache first (mirrors the "per-node cache" describe block above).
    getNodeSources.mockResolvedValue(TWO_REFS);
    const { unmount } = render(<SourcesPanel nodeId="acc-B-001" />);
    await waitFor(() => expect(screen.getByText('AI Governance Report').closest('button')).toHaveAttribute('aria-expanded', 'true'));
    unmount();

    // Remount: cache hit renders synchronously (default already applied); collapse it.
    let resolveRevalidate!: (v: unknown) => void;
    getNodeSources.mockReturnValue(new Promise(r => { resolveRevalidate = r; }));
    render(<SourcesPanel nodeId="acc-B-001" />);
    await waitFor(() => expect(screen.getByText('AI Governance Report').closest('button')).toHaveAttribute('aria-expanded', 'true'));
    const header = screen.getByText('AI Governance Report');
    fireEvent.click(header); // user collapses the default-opened group
    expect(header.closest('button')).toHaveAttribute('aria-expanded', 'false');

    // The in-flight background revalidation (same node, new `groups` array identity) resolves.
    await act(async () => { resolveRevalidate({ ...TWO_REFS, indexVersion: 2 }); });
    expect(screen.getByText('AI Governance Report').closest('button')).toHaveAttribute('aria-expanded', 'false');
  });

  // Regression (TL review on #4648, p/356#162): on a node switch, the render right after the
  // nodeId prop changes still has the PREVIOUS node's `data`/`groups` in scope (this component's
  // own effects run before useNodeSources' fetch effect resolves). The once-per-node ref guard
  // was getting marked "applied" for the NEW nodeId using the OLD node's first group — which then
  // permanently blocked the new node's real first group from ever opening.
  it('switching nodes expands the NEW node\'s first group, not a stale default carried over from the previous node', async () => {
    getNodeSources.mockResolvedValueOnce(payload([
      ref({ docId: 'doc-x', canonicalDocId: 'doc-x', title: 'Node A Source X', point: 'px' }),
    ]));
    const { rerender } = render(<SourcesPanel nodeId="acc-B-001" />);
    await waitFor(() => expect(screen.getByText('Node A Source X').closest('button')).toHaveAttribute('aria-expanded', 'true'));

    getNodeSources.mockResolvedValueOnce(payload([
      ref({ docId: 'doc-y', canonicalDocId: 'doc-y', title: 'Node B Source Y', point: 'py' }),
    ]));
    rerender(<SourcesPanel nodeId="acc-B-002" />);
    await waitFor(() => expect(screen.getByText('Node B Source Y').closest('button')).toHaveAttribute('aria-expanded', 'true'));
    expect(screen.queryByText('Node A Source X')).toBeNull();
  });
});

describe('SourcesPanel per-node cache', () => {
  it('a reopened node renders from cache at once (hit) and revalidates in the background', async () => {
    getNodeSources.mockResolvedValue(TWO_REFS);
    const { unmount } = render(<SourcesPanel nodeId="acc-B-001" />);
    await waitFor(() => expect(firstRenders()).toHaveLength(1));
    expect(firstRenders()[0]).toMatchObject({ level: 'info', data: { nodeId: 'acc-B-001', cache: 'miss', refs: 2, rows: 1 } });
    unmount();

    let resolve!: (v: unknown) => void;
    getNodeSources.mockReturnValue(new Promise(r => { resolve = r; }));
    render(<SourcesPanel nodeId="acc-B-001" />);
    // Shown before the revalidation answers.
    expect(screen.getByText(/2 references across 1 document/)).toBeInTheDocument();
    expect(firstRenders()[1].data.cache).toBe('hit');
    expect(getNodeSources).toHaveBeenCalledTimes(2);
    await act(async () => { resolve(TWO_REFS); });
    expect(firstRenders()).toHaveLength(2); // revalidation with the same version doesn't record again
  });

  it('a newer indexVersion replaces the cached view', async () => {
    getNodeSources.mockResolvedValue(TWO_REFS);
    const { unmount } = render(<SourcesPanel nodeId="acc-B-001" />);
    await screen.findByText(/2 references across 1 document/);
    unmount();

    getNodeSources.mockResolvedValue(payload([ref({ point: 'only one now' })], 2));
    render(<SourcesPanel nodeId="acc-B-001" />);
    await screen.findByText(/1 reference across 1 document/);
  });

  it('a response for a node the user has left is dropped', async () => {
    let resolveFirst!: (v: unknown) => void;
    getNodeSources.mockReturnValueOnce(new Promise(r => { resolveFirst = r; }));
    getNodeSources.mockResolvedValueOnce(payload([]));
    const { rerender } = render(<SourcesPanel nodeId="node-a" />);
    rerender(<SourcesPanel nodeId="node-b" />);
    await screen.findByText('No sources reference this node.');
    await act(async () => { resolveFirst(TWO_REFS); });
    expect(screen.getByText('No sources reference this node.')).toBeInTheDocument();
  });
});

describe('SourcesPanel fault arms', () => {
  it('a failed fetch with nothing cached records system.error and shows an inline error', async () => {
    getNodeSources.mockRejectedValue(new Error('503 Service Unavailable'));
    render(<SourcesPanel nodeId="acc-B-001" />);
    expect((await screen.findByRole('alert')).textContent).toMatch(/Could not load the sources/);
    expect(errors()).toHaveLength(1);
    expect(errors()[0]).toMatchObject({ component: 'sources-panel', level: 'error' });
    expect(errors()[0].error.message).toContain('503');
    expect(screen.queryByText('No sources reference this node.')).toBeNull(); // a failure is not "no sources"
  });

  it("a failed first load offers 'Try again', which refetches and shows the data (t/1202)", async () => {
    getNodeSources.mockRejectedValueOnce(new Error('503 Service Unavailable'));
    getNodeSources.mockResolvedValueOnce(TWO_REFS);
    render(<SourcesPanel nodeId="acc-B-001-retry" />);
    const retry = await screen.findByRole('button', { name: 'Try again' });
    expect(getNodeSources).toHaveBeenCalledTimes(1);
    fireEvent.click(retry);
    await screen.findByText(/2 references across 1 document/);
    expect(getNodeSources).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a failed revalidation keeps the cached view, with system.error and a WARN', async () => {
    getNodeSources.mockResolvedValue(TWO_REFS);
    const { unmount } = render(<SourcesPanel nodeId="acc-B-001" />);
    await screen.findByText(/2 references across 1 document/);
    unmount();

    getNodeSources.mockRejectedValue(new Error('network down'));
    render(<SourcesPanel nodeId="acc-B-001" />);
    await waitFor(() => expect(errors()).toHaveLength(1));
    expect(warns().map(w => w.message)).toContain('sources fetch failed; showing the cached sources for this node (may be stale)');
    expect(screen.getByText(/2 references across 1 document/)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('the desktop build without the IPC handler (t/4342) shows the error, not an empty panel', async () => {
    getNodeSources.mockRejectedValue(Object.assign(new Error('The desktop IPC handler for getNodeSources is not installed in this build (t/4342).'), { name: 'ActionableError' }));
    render(<SourcesPanel nodeId="acc-B-001" />);
    await screen.findByRole('alert');
    expect(errors()[0].error.name).toBe('ActionableError');
  });
});

// ── t/1377 (Design t/1365#1 item 2): the document-row restructure ──────────────────────────────────────────────
describe('SourcesPanel document rows (t/1377)', () => {
  it('spells the reference count out and shows author and date in one byline, not a bare badge', async () => {
    getNodeSources.mockResolvedValue({ ...TWO_REFS, cards: { 'doc-1': CARD } });
    render(<SourcesPanel nodeId="acc-B-001" />);
    expect(await screen.findByText('2 references')).toBeInTheDocument();
    expect(screen.getByText('A. Author, 2025-06-01')).toBeInTheDocument();
  });

  it('says "1 reference" in the singular', async () => {
    getNodeSources.mockResolvedValue(payload([ref({})]));
    render(<SourcesPanel nodeId="acc-B-001" />);
    expect(await screen.findByText('1 reference')).toBeInTheDocument();
  });

  it('labels the AI parts and not the quote; the quote is its own labelled blockquote', async () => {
    getNodeSources.mockResolvedValue(payload([ref({})]));
    render(<SourcesPanel nodeId="acc-B-001" />);
    await screen.findByText('What the document says (AI summary)');
    expect(screen.getByText('Quoted from the document')).toBeInTheDocument();
    const quote = document.querySelector('blockquote.sources-panel-ref-verbatim');
    expect(quote?.textContent).toContain('AI development should be open');
  });

  it('reads each stance in words: opposes, qualifies, mentions, supports', async () => {
    getNodeSources.mockResolvedValue(payload([
      ref({ stance: 'disputes', pov: 'safetyist', excerptContext: 'Introduction', point: 'p1', verbatim: '' }),
      ref({ stance: 'qualifies', pov: 'skeptic', excerptContext: '', point: 'p2', verbatim: '' }),
      ref({ stance: 'neutral', pov: 'situations', excerptContext: '', point: 'p3', verbatim: '' }),
    ]));
    render(<SourcesPanel nodeId="acc-B-001" />);
    expect(await screen.findByText('Opposes this position (Safetyist view), Introduction')).toBeInTheDocument();
    expect(screen.getByText('Qualifies this position (Skeptic view)')).toBeInTheDocument();
    expect(screen.getByText('Mentions this position (Situations)')).toBeInTheDocument();
  });

  it('shows the sort control only with more than 3 documents', async () => {
    const docs = (n: number) => payload(Array.from({ length: n }, (_, i) => ref({ docId: `d${i}`, canonicalDocId: `d${i}`, title: `Doc ${i}`, point: `p${i}` })));
    getNodeSources.mockResolvedValue(docs(3));
    const { unmount } = render(<SourcesPanel nodeId="n-three" />);
    await screen.findByText('Doc 0');
    expect(screen.queryByRole('button', { name: 'Title (A–Z)' })).toBeNull();
    unmount();
    getNodeSources.mockResolvedValue(docs(4));
    render(<SourcesPanel nodeId="n-four" />);
    await screen.findByText('Doc 0');
    expect(screen.getByRole('button', { name: 'Title (A–Z)' })).toBeInTheDocument();
  });

  it('hideSummary drops the "N references across N documents" line', async () => {
    getNodeSources.mockResolvedValue(TWO_REFS);
    render(<SourcesPanel nodeId="acc-B-001" hideSummary />);
    await screen.findByText('2 references');
    expect(screen.queryByText(/references across/)).toBeNull();
  });

  it('preloaded sources are shown and the panel makes no fetch of its own', async () => {
    render(<SourcesPanel nodeId="acc-B-009" sources={TWO_REFS} />);
    expect(await screen.findByText('2 references')).toBeInTheDocument();
    expect(getNodeSources).not.toHaveBeenCalledWith('acc-B-009');
  });
});

describe('SourcesPanel details (t/1377, Quality survivors)', () => {
  const longUrl = `https://example.org/${'a'.repeat(70)}`;

  it('shortUrl drops the scheme and adds an ellipsis only when it cut the text at 60 characters', async () => {
    const { shortUrl } = await import('./SourcesPanel');
    expect(shortUrl('https://example.org/x')).toBe('example.org/x');
    expect(shortUrl(`http://${'b'.repeat(60)}`)).toBe('b'.repeat(60));            // exactly 60: not cut
    expect(shortUrl(`http://${'b'.repeat(61)}`)).toBe(`${'b'.repeat(60)}...`);   // 61: cut
    expect(shortUrl(longUrl)).toBe(`${longUrl.replace('https://', '').slice(0, 60)}...`);
  });

  it('without a card, the reference URL is the link; with a card, the card URL wins', async () => {
    getNodeSources.mockResolvedValue(payload([ref({ url: 'https://ref.example/page' })]));
    const { unmount } = render(<SourcesPanel nodeId="acc-B-001" />);
    expect(await screen.findByRole('link', { name: 'ref.example/page' })).toHaveAttribute('href', 'https://ref.example/page');
    unmount();
    getNodeSources.mockResolvedValue({ ...payload([ref({ url: 'https://ref.example/page' })]), cards: { 'doc-1': CARD } });
    render(<SourcesPanel nodeId="acc-B-002" />);
    expect(await screen.findByRole('link', { name: 'example.org/report' })).toHaveAttribute('href', 'https://example.org/report');
    expect(screen.queryByRole('link', { name: 'ref.example/page' })).toBeNull();
  });

  it('the header names its body (aria-controls) and shows the open caret when expanded, the closed caret when not', async () => {
    getNodeSources.mockResolvedValue(payload([ref({})]));
    render(<SourcesPanel nodeId="acc-B-001" />);
    const header = await screen.findByRole('button', { name: /AI Governance Report/ });
    // The first row opens by default in an effect after the data lands: wait for it (a loaded run raced it).
    await waitFor(() => expect(header).toHaveAttribute('aria-expanded', 'true'));
    expect(document.getElementById(header.getAttribute('aria-controls')!)).not.toBeNull();
    await waitFor(() => expect(header.querySelector('.sources-panel-doc-caret')?.textContent).toBe('▾'));
    fireEvent.click(header);
    await waitFor(() => expect(header).toHaveAttribute('aria-expanded', 'false'));
    expect(header.querySelector('.sources-panel-doc-caret')?.textContent).toBe('▸');
    expect(document.getElementById(header.getAttribute('aria-controls')!)).toBeNull();
  });

  it('blank authors and blank tags are left out of the byline and the tag list', async () => {
    getNodeSources.mockResolvedValue({
      ...payload([ref({ datePublished: '' })]),
      cards: { 'doc-1': { ...CARD, authors: ['  ', 'A. Author'], datePublished: '', topicTags: ['', ' ', 'governance'] } },
    });
    render(<SourcesPanel nodeId="acc-B-001" />);
    expect(await screen.findByText('A. Author')).toBeInTheDocument();       // no leading comma, no empty author
    await waitFor(() => expect(document.querySelectorAll('.sources-panel-doc-tag')).toHaveLength(1)); // the body opens in the default-expand effect
  });
});
