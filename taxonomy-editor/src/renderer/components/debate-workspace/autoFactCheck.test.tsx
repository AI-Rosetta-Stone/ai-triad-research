// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3411: an automatic check saves flat fields (`source: 'auto'`), and most record no web search. The card shows its result and says so.

import { describe, it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
import type { TranscriptEntry } from '@lib/debate/types';
import { renderWithTopic } from '../../topic/testing';
import { storedCheckOf, isUnsearchedAutoCheck } from './factCheckView';
import { UNSEARCHED_AUTO_TEXT } from './GroundingNotice';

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

  it('a searched check has no such line', () => {
    renderWithTopic(<FactCheckCard entry={auto({ web_search_used: true, web_search_queries: ['toll'] })} />);
    expect(screen.queryByText(UNSEARCHED_AUTO_TEXT)).toBeNull();
  });

  it('an entry with nothing recorded counts; pending, person-asked and our-documents checks do not', () => {
    expect(isUnsearchedAutoCheck({ source: 'auto', verdict: 'disputed' })).toBe(true);
    expect(isUnsearchedAutoCheck({ source: 'auto', verdict: 'pending' })).toBe(false);
    expect(isUnsearchedAutoCheck({ fact_check: { web_search_used: false } })).toBe(false);
    expect(isUnsearchedAutoCheck({ source: 'evidence_qbaf' })).toBe(false);
    expect(storedCheckOf({ source: 'evidence_qbaf' })).toBeUndefined();
    expect(storedCheckOf({ source: 'auto', verdict: 'verified' })?.verdict).toBe('supported');
  });
});
