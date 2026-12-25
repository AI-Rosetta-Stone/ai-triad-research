// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3411: an automatic check saves flat fields (`source: 'auto'`), and most record no web search. The card shows its result and says so.

import { describe, it, expect, vi } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import type { TranscriptEntry } from '@lib/debate/types';
import { renderWithTopic } from '../../topic/testing';
import { storedCheckOf, isUnsearchedAutoCheck, ownDocumentsText, NOT_COMPLETED_TEXT, NO_VERDICT_TEXT } from './factCheckView';
import { UNSEARCHED_AUTO_TEXT, NO_RECORDED_SOURCES_TEXT } from './GroundingNotice';

vi.mock('@bridge', () => ({ api: {} }));
const { FactCheckCard } = await import('./StatementCard');

const auto = (extra: Record<string, unknown> = {}): TranscriptEntry => ({
  id: 'fc1', timestamp: 't', type: 'fact-check', speaker: 'system', content: 'Claim AN-1 — supported: Tolls rose in 2025.', taxonomy_refs: [],
  metadata: { source: 'auto', claim_id: 'AN-1', claim_text: 'The toll is $9.', verdict: 'supported', evidence: 'Tolls rose in 2025.', web_search_used: false, ...extra },
}) as unknown as TranscriptEntry;

describe('an automatic fact check (t/3411)', () => {
  it('shows the saved verdict and answer, says no web search was recorded, and does not wear the verdict colour', () => {
    const entry = auto();
    const before = JSON.stringify(entry);
    const { container } = renderWithTopic(<FactCheckCard entry={entry} />);
    expect(screen.getByText('SUPPORTED')).toBeTruthy();
    expect(screen.getByText(UNSEARCHED_AUTO_TEXT)).toBeTruthy();
    expect(container.textContent).toContain('Tolls rose in 2025.');
    expect(container.textContent).not.toMatch(/evidence/i);
    expect(container.querySelector('.debate-fact-check-supported')).toBeNull();
    expect(JSON.stringify(entry)).toBe(before);
  });

  const details = () => fireEvent.click(screen.getByRole('button', { name: 'Show details' }));

  it('a searched check shows its search and has no such line', () => {
    const { container } = renderWithTopic(<FactCheckCard entry={auto({ web_search_used: true, web_search_queries: ['toll'] })} />);
    details();
    expect(screen.queryByText(UNSEARCHED_AUTO_TEXT)).toBeNull();
    expect(container.textContent).toContain('Searched: “toll”');
    expect(container.querySelector('.debate-fact-check-supported')).not.toBeNull();
  });

  it('a check scored from our own documents shows the result and the counts, and says nothing about the web', () => {
    const entry = { ...auto(), content: 'Claim AN-1 — evidence QBAF: strength=0.61', metadata: { source: 'evidence_qbaf', claim_id: 'AN-1', claim_text: 'The toll is $9.', computed_strength: 0.605, support_count: 3, contradict_count: 0 } } as unknown as TranscriptEntry;
    const { container } = renderWithTopic(<FactCheckCard entry={entry} />);
    expect(screen.getByText('SUPPORTED')).toBeTruthy();
    expect(screen.getByText(ownDocumentsText(3, 0))).toBeTruthy();
    details();
    expect(container.textContent).not.toMatch(/web|CHECKING/i);
  });

  it("the engine's cut-offs", () => {
    const at = (computed_strength: number) => storedCheckOf({ source: 'evidence_qbaf', computed_strength })?.verdict;
    expect([at(0.6), at(0.59), at(0.41), at(0.4)]).toEqual(['supported', 'unverifiable', 'unverifiable', 'disputed']);
  });

  it("a saved pending check says it couldn't be completed, not that it is checking", () => {
    const entry = { ...auto(), content: 'Claim AN-1 — verification pending (adapter error)', metadata: { source: 'auto', claim_id: 'AN-1', claim_text: 'The toll is $9.', verdict: 'pending' } } as unknown as TranscriptEntry;
    const { container } = renderWithTopic(<FactCheckCard entry={entry} />);
    expect(screen.getByText('NOT COMPLETED')).toBeTruthy();
    expect(screen.getByText(NOT_COMPLETED_TEXT)).toBeTruthy();
    details();
    expect(container.textContent).not.toMatch(/web|CHECKING/i);
  });

  it('a check with no verdict and no text says none was recorded, in a neutral pill', () => {
    const entry = { ...auto(), content: 'x', metadata: {} } as unknown as TranscriptEntry;
    const { container } = renderWithTopic(<FactCheckCard entry={entry} />);
    expect(screen.getByText('NO VERDICT')).toBeTruthy();
    expect(screen.getByText(NO_VERDICT_TEXT)).toBeTruthy();
    expect(container.querySelector('[class*="debate-fact-check-supported"], [class*="debate-fact-check-disputed"]')).toBeNull();
    expect(ownDocumentsText(1, 1)).toBe("Scored from the project's documents: 1 passage supports this claim and 1 contradicts it.");
  });

  const asked = (factCheck: Record<string, unknown>) => ({ ...auto(), content: 'x', metadata: { fact_check: { verdict: 'supported', explanation: 'It did.', web_search_used: true, ...factCheck } } }) as unknown as TranscriptEntry;

  it('a check a person asked for with no saved sources says so and has no Web search heading, whatever web_search_used says', () => {
    const { container } = renderWithTopic(<FactCheckCard entry={asked({ web_search_evidence: 'The toll rose.', web_search_queries: ['toll'] })} />);
    expect(screen.getByText(NO_RECORDED_SOURCES_TEXT)).toBeTruthy();
    expect(container.querySelector('.debate-fact-check-supported')).toBeNull(); // Design: no verdict colour
    details();
    expect(screen.queryByRole('heading', { name: 'Web search' })).toBeNull();
    expect(container.textContent).toContain('The toll rose.');
    expect(container.textContent).not.toContain('Web search was not used');
  });

  it('one with saved sources keeps the heading and has no such line', () => {
    renderWithTopic(<FactCheckCard entry={asked({ web_search_used: false, web_search_citations: [{ uri: 'https://example.org/a', title: 'A', segments: [] }] })} />);
    details();
    expect(screen.queryByText(NO_RECORDED_SOURCES_TEXT)).toBeNull();
    expect(screen.getByRole('heading', { name: 'Web search' })).toBeTruthy();
  });

  it('an entry with nothing recorded counts; pending, person-asked and our-documents checks do not', () => {
    expect(isUnsearchedAutoCheck({ source: 'auto', verdict: 'disputed' })).toBe(true);
    expect(isUnsearchedAutoCheck({ source: 'auto', verdict: 'pending' })).toBe(false);
    expect(isUnsearchedAutoCheck({ fact_check: { web_search_used: false } })).toBe(false);
    expect(isUnsearchedAutoCheck({ source: 'evidence_qbaf' })).toBe(false);
    expect(storedCheckOf({ source: 'auto', verdict: 'verified' })?.verdict).toBe('supported');
  });
});
