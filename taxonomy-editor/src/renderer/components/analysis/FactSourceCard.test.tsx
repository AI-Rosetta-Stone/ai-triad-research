// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('@bridge', () => ({ api: { getNodeSources: vi.fn(), openExternal: vi.fn() } }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));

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

  it('an open failure shows the copy-the-link line', async () => {
    vi.mocked(api.getNodeSources).mockResolvedValue(data('https://example.com/x'));
    vi.mocked(api.openExternal).mockRejectedValue(new Error('blocked'));
    render(<FactSourceCard nodeId="n1" docId="doc-a" period={null} />);
    fireEvent.click(screen.getByRole('button', { name: /Source:/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Open document/ }));
    expect(await screen.findByText('Could not open the link. Copy it: https://example.com/x')).toBeTruthy();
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
  it('authorsLabel caps at 3 with +N more', () => {
    expect(authorsLabel(['a', 'b', 'c', 'd', 'e'])).toBe('a, b, c +2 more');
  });
  it('slug fallback when the doc is not in the index', () => {
    const v = buildFactSourceView('x-y', { sources: [], cards: {} });
    expect(v.titleIsSlug).toBe(true);
    expect(searchUrlFor(v)).toContain('x%20y');
  });
});
