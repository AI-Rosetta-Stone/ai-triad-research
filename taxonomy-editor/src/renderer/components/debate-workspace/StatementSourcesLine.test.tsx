// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2333 (docs/ux/debate-evidence-line.md §1): the statement's offered/cited line and its list.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { TranscriptEntry } from '@lib/debate/types';

const state = vi.hoisted(() => ({ debate: null as unknown }));
vi.mock('../../hooks/useDebateStore', () => ({
  useDebateStore: (selector: (s: Record<string, unknown>) => unknown) => selector({ activeDebate: state.debate }),
}));
const openExternal = vi.hoisted(() => vi.fn());
vi.mock('@bridge', () => ({ api: { openExternal, getSourceCard: vi.fn(() => Promise.resolve({ available: false })) } }));

import { StatementSourcesLine } from './StatementSourcesLine';

const BLOCK = [
  '=== AVAILABLE SOURCE EVIDENCE ===',
  '  [1] "A claim."',
  '      — "Frontier AI Auditing" (2025)',
  '  [2] "Another."',
  '      — "ssrn 5288815" (2025)',
].join('\n');

const entry = (content: string): TranscriptEntry => ({ id: 'e1', timestamp: 't', type: 'statement', speaker: 'a', content } as TranscriptEntry);

function debateWith(over: { doc_meta?: unknown; utilization?: unknown; stages?: unknown } = {}) {
  const evidence = {
    stage: 'evidence', raw_response: BLOCK,
    work_product: { facts: [{ doc_id: 'frontier-ai-auditing-2025' }, { doc_id: 'ssrn-5288815-2025' }], keyPoints: [], ...(over.utilization ? { evidence_utilization: over.utilization } : {}) },
  };
  return { id: 'd', transcript: [], audience: over.audience, doc_meta: over.doc_meta, diagnostics: { entries: { e1: { stage_diagnostics: over.stages ?? [evidence] } } } };
}

beforeEach(() => { vi.clearAllMocks(); state.debate = debateWith(); });

describe('StatementSourcesLine', () => {
  it('reads offered and cited, the button name without a state word, collapsed by default', () => {
    render(<StatementSourcesLine entry={entry("The paper 'Frontier AI Auditing' warns")} />);
    const btn = screen.getByRole('button', { name: 'Sources: 2 offered, 1 cited' });
    expect(btn).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('list')).toBeNull();
  });

  it('opens the list: cited rows first with the Cited word, an id-like title noted', () => {
    render(<StatementSourcesLine entry={entry("The paper 'Frontier AI Auditing' warns")} />);
    fireEvent.click(screen.getByRole('button', { name: /^Sources:/ }));
    const rows = screen.getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('Frontier AI Auditing');
    expect(rows[0]).toHaveTextContent('Cited');
    expect(rows[1]).toHaveTextContent('ssrn 5288815');
    expect(rows[1]).toHaveTextContent('title not recorded');
  });

  it('the engine record decides cited when the entry has one', () => {
    state.debate = debateWith({ utilization: { cited_docs: [{ doc_id: 'ssrn-5288815-2025' }] } });
    render(<StatementSourcesLine entry={entry('no title named here')} />);
    expect(screen.getByRole('button', { name: 'Sources: 2 offered, 1 cited' })).toBeTruthy();
  });

  it('none cited reads "none cited"', () => {
    render(<StatementSourcesLine entry={entry('a paraphrase only')} />);
    expect(screen.getByRole('button', { name: 'Sources: 2 offered, none cited' })).toBeTruthy();
  });

  it('a title row opens its card: Open document with a stored URL, else Search for it with the note', () => {
    state.debate = debateWith({ doc_meta: { 'frontier-ai-auditing-2025': { title: 'Frontier AI Auditing', resolved_url: 'https://example.org/p' } } });
    render(<StatementSourcesLine entry={entry('x')} />);
    fireEvent.click(screen.getByRole('button', { name: /^Sources:/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Frontier AI Auditing' }));
    fireEvent.click(screen.getByRole('button', { name: /Open document/ }));
    expect(openExternal).toHaveBeenCalledWith('https://example.org/p');
    fireEvent.click(screen.getByRole('button', { name: 'ssrn 5288815' }));
    expect(screen.getByText(/No link is stored/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Search for it/ }));
    expect(String(openExternal.mock.calls[1][0])).toContain('ssrn');
  });

  it('Esc inside the line closes the list', () => {
    render(<StatementSourcesLine entry={entry('x')} />);
    const btn = screen.getByRole('button', { name: /^Sources:/ });
    fireEvent.click(btn);
    fireEvent.keyDown(screen.getAllByRole('listitem')[0], { key: 'Escape' });
    expect(screen.queryByRole('list')).toBeNull();
  });

  it('no evidence stage: no line at all', () => {
    state.debate = debateWith({ stages: [{ stage: 'draft' }] });
    const { container } = render(<StatementSourcesLine entry={entry('x')} />);
    expect(container.textContent).toBe('');
  });
});

describe('general_public (doc §3)', () => {
  it("one 'Source: title (year)' button per cited document, no offered count, the card on demand", () => {
    state.debate = debateWith({ audience: 'general_public' });
    render(<StatementSourcesLine entry={entry("The paper 'Frontier AI Auditing' warns")} />);
    expect(screen.queryByText(/offered/)).toBeNull();
    const btn = screen.getByRole('button', { name: 'Source: Frontier AI Auditing (2025)' });
    expect(btn).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(btn);
    expect(screen.getByRole('button', { name: /Search for it/ })).toBeTruthy();
  });
  it('an id-like cited title is left out; with nothing left there is no line', () => {
    state.debate = debateWith({ audience: 'general_public', utilization: { cited_docs: [{ doc_id: 'ssrn-5288815-2025' }] } });
    const { container } = render(<StatementSourcesLine entry={entry('x')} />);
    expect(container.textContent).toBe('');
  });
  it('more than two cited: the first two, then +N more', () => {
    const wp = { facts: ['a', 'b', 'c'].map(doc_id => ({ doc_id })), keyPoints: [] };
    const raw = ['  [1] "x"', '      — "First Paper Title" (2021)', '  [2] "y"', '      — "Second Paper Title" (2022)', '  [3] "z"', '      — "Third Paper Title" (2023)'].join('\n');
    state.debate = debateWith({ audience: 'general_public', stages: [{ stage: 'evidence', raw_response: raw, work_product: wp }] });
    render(<StatementSourcesLine entry={entry('First Paper Title, Second Paper Title and Third Paper Title all agree')} />);
    expect(screen.getByRole('button', { name: 'Source: First Paper Title (2021)' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Source: Second Paper Title (2022)' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Third Paper/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '+1 more' }));
    expect(screen.getByRole('button', { name: 'Third Paper Title' })).toBeTruthy();
  });
});
