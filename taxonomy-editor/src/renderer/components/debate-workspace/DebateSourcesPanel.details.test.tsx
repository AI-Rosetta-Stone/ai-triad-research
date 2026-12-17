// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2384 item 3: year, one-liner (rows) and authors, date (card) from the public source card; skeleton; per-row failure with Retry.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import { renderWithTopic } from '../../topic/testing';
import type { TranscriptEntry } from '@lib/debate/types';

const { getSourceCard, record } = vi.hoisted(() => ({ getSourceCard: vi.fn(), record: vi.fn() }));
vi.mock('@bridge', () => ({ api: { openExternal: vi.fn(), getSourceCard } }));
vi.mock('./useMinWidth', () => ({ useMinWidth: () => true }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));

import { sourcesOfDebate } from './debateSources';
import { DebateSourcesPanel } from './DebateSourcesPanel';
import { resetSourceCardCache, yearOf, DETAILS_FAILED } from './SourceCardDetails';

const BLOCK = ['=== E ===', '  [1] "c"', '      — "Frontier AI Auditing" (2025)', '  [2] "d"', '      — "Another Real Paper Title" (2024)'].join('\n');
const ev = { stage: 'evidence', raw_response: BLOCK, work_product: { facts: [{ doc_id: 'a' }, { doc_id: 'b' }], keyPoints: [] } };
const e = (id: string, speaker: string, content: string) => ({ id, speaker, content, type: 'statement', timestamp: 't' }) as TranscriptEntry;
const debate = {
  transcript: [e('e1', 'accelerationist', "The paper 'Frontier AI Auditing' warns"), e('e2', 'safetyist', "As 'Another Real Paper Title' shows")],
  diagnostics: { entries: { e1: { stage_diagnostics: [ev] }, e2: { stage_diagnostics: [ev] } } },
};
const card = (id: string, over: Record<string, unknown> = {}) => ({
  available: true, id, title: id, authors: ['A. Author', 'B. Writer'], date_published: '2025-03-04', url: null, source_type: 'paper', one_liner: `One line about ${id}.`, ...over,
});
const docIds = () => sourcesOfDebate(debate).cited.map(s => s.doc.docId);
const mount = (showCamps = true) => renderWithTopic(<DebateSourcesPanel sources={sourcesOfDebate(debate)} showCamps={showCamps} onClose={vi.fn()} />);

beforeEach(() => { resetSourceCardCache(); getSourceCard.mockReset(); record.mockClear(); });

describe('Sources rows: year and one-liner from the source card (t/2384)', () => {
  it('shows a skeleton while the card loads, then the year and the one-liner', async () => {
    let resolve!: (v: unknown) => void;
    getSourceCard.mockImplementation((id: string) => (id === docIds()[0] ? new Promise(r => { resolve = r; }) : Promise.resolve({ available: false })));
    const { container } = mount();
    expect(container.querySelectorAll('[data-testid="scd-skeleton"]')).toHaveLength(2); // both rows are loading
    await act(async () => { resolve(card(docIds()[0])); });
    expect(await screen.findByText(`One line about ${docIds()[0]}.`)).toBeTruthy();
    expect(container.querySelector('[data-testid="scd-skeleton"]')).toBeNull();
    expect(container.querySelector('.dsp-year')?.textContent).toBe('2025');
  });

  it('a document the server has no card for shows no one-liner and no failure line', async () => {
    getSourceCard.mockResolvedValue({ available: false });
    const { container } = mount();
    await waitFor(() => expect(getSourceCard).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(container.querySelector('[data-testid="scd-skeleton"]')).toBeNull());
    expect(container.querySelector('.scd-one-liner')).toBeNull();
    expect(screen.queryByText(DETAILS_FAILED)).toBeNull();
  });

  it('a failed row says so and offers Retry on that row only; Retry asks again for that document and then shows the one-liner', async () => {
    const [first, second] = docIds();
    let firstTries = 0;
    getSourceCard.mockImplementation((id: string) => {
      if (id === first && firstTries++ === 0) return Promise.reject(new Error('network'));
      return Promise.resolve(card(id));
    });
    mount();
    expect(await screen.findByText(DETAILS_FAILED, { exact: false })).toBeTruthy();
    expect(screen.getAllByText(DETAILS_FAILED, { exact: false })).toHaveLength(1);
    expect(await screen.findByText(`One line about ${second}.`)).toBeTruthy();
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn', component: 'source-card-details' }));
    getSourceCard.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Try loading the details again' }));
    expect(await screen.findByText(`One line about ${first}.`)).toBeTruthy();
    expect(getSourceCard).toHaveBeenCalledTimes(1);
    expect(getSourceCard).toHaveBeenCalledWith(first);
    expect(screen.queryByText(DETAILS_FAILED, { exact: false })).toBeNull();
  });

  it('opening a row shows the authors and date in the card, without repeating the one-liner the row already shows', async () => {
    getSourceCard.mockImplementation((id: string) => Promise.resolve(card(id)));
    mount();
    const first = docIds()[0];
    await screen.findByText(`One line about ${first}.`);
    const title = sourcesOfDebate(debate).cited[0].doc.title;
    fireEvent.click(screen.getByRole('button', { name: title }));
    expect(await screen.findByText('A. Author, B. Writer · 2025-03-04')).toBeTruthy();
    expect(screen.getAllByText(`One line about ${first}.`)).toHaveLength(1);
  });

  it('a row and its card ask the server once per document (the answer is kept for the session)', async () => {
    getSourceCard.mockImplementation((id: string) => Promise.resolve(card(id)));
    const { unmount } = mount();
    await screen.findByText(`One line about ${docIds()[0]}.`);
    fireEvent.click(screen.getByRole('button', { name: sourcesOfDebate(debate).cited[0].doc.title }));
    await screen.findByText('A. Author, B. Writer · 2025-03-04');
    expect(getSourceCard).toHaveBeenCalledTimes(2);
    unmount();
    mount();
    await screen.findAllByText(/One line about/);
    expect(getSourceCard).toHaveBeenCalledTimes(2);
  });

  it('general_public: the row still shows the year and the one-liner (camps stay hidden)', async () => {
    getSourceCard.mockImplementation((id: string) => Promise.resolve(card(id)));
    const { container } = mount(false);
    await screen.findByText(`One line about ${docIds()[0]}.`);
    expect(container.querySelector('.dsp-year')).toBeTruthy();
    expect(screen.queryByText('Accelerationist')).toBeNull();
  });

  it('with no date on the card the year falls back to the year the evidence block gave, and is omitted when neither exists', async () => {
    getSourceCard.mockImplementation((id: string) => Promise.resolve(card(id, { date_published: null })));
    const { container } = mount();
    await screen.findByText(`One line about ${docIds()[0]}.`);
    const years = [...container.querySelectorAll('.dsp-year')].map(y => y.textContent);
    expect(years).toEqual(['2024', '2025']); // rows are sorted by statements, then title
    const row = container.querySelector('.dsp-row') as HTMLElement;
    expect(within(row).queryByText('2025-03-04')).toBeNull();
  });
});

describe('yearOf', () => {
  it('reads the year of an ISO date, a bare year, and nothing else', () => {
    expect(yearOf('2025-12-01')).toBe('2025');
    expect(yearOf('2025')).toBe('2025');
    expect(yearOf('')).toBeNull();
    expect(yearOf(null)).toBeNull();
    expect(yearOf('Dec 2025')).toBeNull();
    expect(yearOf('20251')).toBeNull();
  });
});
