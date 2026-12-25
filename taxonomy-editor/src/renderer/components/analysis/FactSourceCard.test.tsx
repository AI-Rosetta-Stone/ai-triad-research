// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('@bridge', () => ({ api: { getNodeSources: vi.fn(), openExternal: vi.fn() } }));
const { record } = vi.hoisted(() => ({ record: vi.fn() }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));

import { api } from '@bridge';
import { FactSourceCard, __resetFactSourceCacheForTests } from './FactSourceCard';
import { buildFactSourceView, searchUrlFor, authorsLabel } from './factSourceCardModel';

const data = (url: string | null) => ({
  sources: [{ docId: 'doc-a', canonicalDocId: 'doc-a', title: 'T', sourceType: 'article', datePublished: '2026-09-21', url }],
  cards: { 'doc-a': { title: 'AI Safety\'s False Choice', url, authors: ['Rob Enderle'], datePublished: '2026-09-21', topicTags: [], oneLiner: 'A one liner.' } },
}) as never;

beforeEach(() => {
  __resetFactSourceCacheForTests();
  vi.clearAllMocks();
  vi.mocked(api.openExternal).mockResolvedValue(undefined);
});

describe('FactSourceCard (t/1746)', () => {
  it('with a URL: shows details and Open document, never Search', async () => {
    vi.mocked(api.getNodeSources).mockResolvedValue(data('https://example.com/x'));
    render(<FactSourceCard nodeId="n1" docId="doc-a" period="2026-09" />);
    fireEvent.click(screen.getByRole('button', { name: /Source: doc-a/ }));
    expect(await screen.findByText('A one liner.')).toBeTruthy();
    expect(screen.queryByText(/Search for it/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Open document/ }));
    expect(api.openExternal).toHaveBeenCalledWith('https://example.com/x');
  });

  it('without a URL: Search for it opens the quoted-title search, with the note', async () => {
    vi.mocked(api.getNodeSources).mockResolvedValue(data(null));
    render(<FactSourceCard nodeId="n1" docId="doc-a" period={null} />);
    fireEvent.click(screen.getByRole('button', { name: /Source:/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Search for it/ }));
    expect(api.openExternal).toHaveBeenCalledWith(
      'https://www.google.com/search?q=' + encodeURIComponent('"AI Safety\'s False Choice" Rob Enderle'));
    expect(screen.getByText(/No link is stored/)).toBeTruthy();
    expect(screen.queryByText(/Open document/)).toBeNull();
  });

  it('a javascript: URL falls to the search state', async () => {
    vi.mocked(api.getNodeSources).mockResolvedValue(data('javascript:alert(1)'));
    render(<FactSourceCard nodeId="n1" docId="doc-a" period={null} />);
    fireEvent.click(screen.getByRole('button', { name: /Source:/ }));
    expect(await screen.findByRole('button', { name: /Search for it/ })).toBeTruthy();
  });

  it('fetch error: slug title, error line, Search for it', async () => {
    vi.mocked(api.getNodeSources).mockRejectedValue(new Error('boom'));
    render(<FactSourceCard nodeId="n1" docId="some-slug-here" period={null} />);
    fireEvent.click(screen.getByRole('button', { name: /Source:/ }));
    expect(await screen.findByText('Details could not be loaded.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Search for it/ }));
    expect(api.openExternal).toHaveBeenCalledWith('https://www.google.com/search?q=some%20slug%20here');
  });

  it('a stored non-http(s) URL (ftp:, http//x) falls to Search and logs one WARN with the reason, never the URL', async () => {
    for (const bad of ['ftp://example.com/x', 'http//x']) {
      __resetFactSourceCacheForTests();
      record.mockClear();
      vi.mocked(api.getNodeSources).mockResolvedValue(data(bad));
      const { unmount } = render(<FactSourceCard nodeId="n1" docId="doc-a" period={null} />);
      fireEvent.click(screen.getByRole('button', { name: /Source:/ }));
      expect(await screen.findByRole('button', { name: /Search for it/ })).toBeTruthy();
      expect(screen.queryByText(/Open document/)).toBeNull();
      // The WARN is recorded by useFallbackWarnings' useEffect; its flush can land after
      // findByRole resolves under CPU load (t/3280), so wait for it instead of assuming order.
      await waitFor(() => {
        const warns = record.mock.calls.map(c => c[0]).filter(e => e.level === 'warn');
        expect(warns).toHaveLength(1);
      });
      const warns = record.mock.calls.map(c => c[0]).filter(e => e.level === 'warn');
      expect(warns[0].data).toEqual({ docId: 'doc-a', reason: 'url-rejected' });
      expect(JSON.stringify(warns)).not.toContain(bad);
      unmount();
    }
  });

  it('a doc the index lacks logs a slug-title WARN', async () => {
    vi.mocked(api.getNodeSources).mockResolvedValue({ sources: [], cards: {} } as never);
    render(<FactSourceCard nodeId="n1" docId="no-such-doc" period={null} />);
    fireEvent.click(screen.getByRole('button', { name: /Source:/ }));
    await screen.findByRole('button', { name: /Search for it/ });
    // Same effect-flush race as above (t/3280): wait for the WARN instead of assuming order.
    await waitFor(() => {
      expect(record.mock.calls.map(c => c[0]).some(e => e.level === 'warn' && e.data?.reason === 'slug-title')).toBe(true);
    });
  });

  it('a second card for the same node (cached, already-settled fetch) shows its details, not a stuck skeleton', async () => {
    vi.mocked(api.getNodeSources).mockResolvedValue(data(null));
    render(<><FactSourceCard nodeId="n1" docId="doc-a" period={null} /><FactSourceCard nodeId="n1" docId="doc-a" period={null} /></>);
    const [first, second] = screen.getAllByRole('button', { name: /Source:/ });
    fireEvent.click(first);
    await screen.findByText('A one liner.');
    fireEvent.click(first);
    await Promise.resolve();
    fireEvent.click(second);
    await waitFor(() => expect(screen.getAllByText('A one liner.')).toHaveLength(1));
    expect(screen.queryByTestId('fsc-skeleton')).toBeNull();
    expect(api.getNodeSources).toHaveBeenCalledTimes(1);
  });

  it('Esc closes the card and returns focus to the source line', async () => {
    vi.mocked(api.getNodeSources).mockResolvedValue(data(null));
    render(<FactSourceCard nodeId="n1" docId="doc-a" period={null} />);
    const toggle = screen.getByRole('button', { name: /Source:/ });
    fireEvent.click(toggle);
    const group = await screen.findByRole('group');
    fireEvent.keyDown(group, { key: 'Escape' });
    expect(screen.queryByRole('group')).toBeNull();
    expect(document.activeElement).toBe(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
  });
});

describe('factSourceCardModel', () => {
  it('falls back to the reference URL when the card URL is bad, and drops blank authors', () => {
    const d = {
      sources: [{ docId: 'd', canonicalDocId: 'd', title: 'T', sourceType: '', datePublished: '', url: 'https://ok.example/p' }],
      cards: { d: { title: 'T', url: 'ftp://x', authors: ['  ', 'A', ''], datePublished: '', topicTags: [], oneLiner: null } },
    } as never;
    const v = buildFactSourceView('d', d);
    expect(v.url).toBe('https://ok.example/p');
    expect(v.urlRejected).toBe(false);
    expect(v.authors).toEqual(['A']);
  });
  it('authorsLabel caps at 3 with +N more', () => {
    expect(authorsLabel(['a', 'b', 'c', 'd', 'e'])).toBe('a, b, c +2 more');
  });
  it('slug fallback when the doc is not in the index', () => {
    const v = buildFactSourceView('x-y', { sources: [], cards: {} });
    expect(v.titleIsSlug).toBe(true);
    expect(searchUrlFor(v)).toContain('x%20y');
  });
});
