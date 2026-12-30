// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3169: the Evidence page and a statement's evidence link, from one saved debate (Design t/3168#2/#3, TL t/3169#4).

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderWithTopic } from '../../topic/testing';

vi.mock('@bridge', () => ({ api: { openExternal: vi.fn(), getSourceCard: vi.fn(() => Promise.resolve({ available: false })) } }));
const reveal = vi.hoisted(() => vi.fn());
vi.mock('./revealInTranscript', () => ({ revealInTranscript: reveal }));

import { EvidenceContext } from './EvidenceContext';
import { evidenceOfDebate } from './evidenceOfDebate';
import { EvidencePage } from './EvidencePage';
import { EvidenceLink, StatementEvidenceList } from './StatementEvidence';

const stage = (facts: unknown[], keyPoints: unknown[]) => [{ stage: 'evidence', work_product: { facts, keyPoints } }];
const transcript = [{ id: 'o', speaker: 'prometheus' }, { id: 'a', speaker: 'sentinel' }, { id: 'b', speaker: 'cassandra' }];
const debate = {
  transcript,
  doc_meta: { d1: { title: 'Frontier AI Auditing' } },
  diagnostics: {
    entries: {
      a: { stage_diagnostics: stage(
        [{ claim: 'Grid load doubles', doc_id: 'd1', specificity: 'precise' }, { claim: 'Odd one', doc_id: 'd2', specificity: 'weird' }, { claim: 'Unrated', doc_id: 'd1' }],
        [{ point: 'Models improve', doc_id: 'd1', stance: 'strongly_opposed', pov: 'safetyist' }, { point: 'No stance', doc_id: 'd1', stance: 'not_applicable', pov: 'safetyist' }],
      ) },
      b: { stage_diagnostics: stage([{ claim: 'Third speaker fact', doc_id: 'd1', specificity: 'vague' }], []) },
    },
  },
};

// The page keeps its sort and filters per debate, so each test gets its own debate id.
let run = 0;
const mql = (matches: boolean) => vi.fn().mockImplementation(() => ({ matches, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
const page = (d: unknown = debate) => (
  <EvidenceContext.Provider value={{ evidence: evidenceOfDebate(d as never) } as never}>
    <EvidencePage debateId={`dbg${run}`} transcript={transcript} />
  </EvidenceContext.Provider>
);
const bodyTexts = (): string[] => screen.getAllByRole('row').slice(1).map(r => within(r).getAllByRole('cell')[3]!.textContent ?? '');

beforeEach(() => {
  cleanup();
  run += 1;
  vi.clearAllMocks();
  window.matchMedia = mql(true) as never;
});

describe('Evidence page', () => {
  it('lists every item, and the count equals the sum of the per-statement counts', () => {
    renderWithTopic(page());
    expect(bodyTexts()).toHaveLength(6);
    expect(screen.getByText(/^6 items collected from our sources/)).toBeInTheDocument();
    expect(screen.getByText('Showing 6 of 6')).toBeInTheDocument();
    const per = [...evidenceOfDebate(debate as never).byEntry.values()].reduce((n, l) => n + l.length, 0);
    expect(per).toBe(6);
  });

  it('words each quality, shows an unknown stored value as stored, and a missing one as not rated', () => {
    renderWithTopic(page());
    for (const w of ['Precise', 'weird', 'Not rated', 'Vague', 'Strongly opposed to Safetyist view', 'No stance recorded']) expect(screen.getAllByText(w).length).toBeGreaterThan(0);
  });

  it('a source with no URL still opens its card with Search for it', () => {
    renderWithTopic(page());
    fireEvent.click(screen.getAllByRole('button', { name: 'd2' })[0]!);
    const card = screen.getByRole('dialog', { name: 'd2' });
    expect(within(card).getByRole('button', { name: /Search for it/ })).toBeInTheDocument();
    expect(within(card).getByText(/No link is stored/)).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('sorts by quality strength, then descending, then back to debate order', () => {
    renderWithTopic(page());
    const head = screen.getByRole('button', { name: 'Quality' });
    fireEvent.click(head);
    expect(screen.getByRole('columnheader', { name: /Quality/ })).toHaveAttribute('aria-sort', 'ascending');
    expect(bodyTexts().slice(0, 3)).toEqual(['Grid load doubles', 'Third speaker fact', 'Odd one']);
    fireEvent.click(screen.getByRole('button', { name: /Quality/ }));
    expect(screen.getByRole('columnheader', { name: /Quality/ })).toHaveAttribute('aria-sort', 'descending');
    fireEvent.click(screen.getByRole('button', { name: /Quality/ }));
    expect(screen.getByRole('columnheader', { name: /Quality/ })).toHaveAttribute('aria-sort', 'none');
    expect(bodyTexts()[0]).toBe('Grid load doubles');
  });

  // The search applies after a timer, so a busy machine can pass waitFor's default 1 s (t/3485).
  it('two filters and a search together (search applies after a pause); no match offers Clear filters', async () => {
    renderWithTopic(page());
    fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'fact' } });
    fireEvent.change(screen.getByLabelText('Speaker'), { target: { value: 'sentinel' } });
    fireEvent.change(screen.getByLabelText('Search evidence'), { target: { value: 'GRID' } });
    await waitFor(() => expect(bodyTexts()).toEqual(['Grid load doubles']), { timeout: 10_000 });
    expect(screen.getByText('Showing 1 of 6')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Search evidence'), { target: { value: 'zzz' } });
    expect(await screen.findByText('No items match.', {}, { timeout: 10_000 })).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Clear filters' })[0]!);
    expect(bodyTexts()).toHaveLength(6);
    expect(screen.getByLabelText('Search evidence')).toHaveValue('');
  }, 25_000); // its waits are up to 10 s each; the default limit is 5 s

  it('Esc clears the search at once, and the search box comes first in the bar', () => {
    renderWithTopic(page());
    const bar = screen.getByRole('group', { name: 'Filter evidence' });
    expect(bar.firstElementChild).toContainElement(screen.getByLabelText('Search evidence'));
    fireEvent.change(screen.getByLabelText('Search evidence'), { target: { value: 'grid' } });
    fireEvent.keyDown(screen.getByLabelText('Search evidence'), { key: 'Escape' });
    expect(screen.getByLabelText('Search evidence')).toHaveValue('');
    expect(bodyTexts()).toHaveLength(6);
  });

  it('Quality filter has Source facts and Key points groups, and Source options carry counts, A to Z', () => {
    renderWithTopic(page());
    const quality = screen.getByLabelText('Quality');
    expect([...quality.querySelectorAll('optgroup')].map(g => g.label)).toEqual(['Source facts', 'Key points']);
    expect([...screen.getByLabelText('Source').querySelectorAll('option')].map(o => o.textContent)).toEqual(['All', 'd2 (1)', 'Frontier AI Auditing (5)']);
  });

  it('every heading has an arrow cue: unsorted, then ascending', () => {
    renderWithTopic(page());
    expect(screen.getByRole('button', { name: 'Quality' })).toHaveTextContent('\u2195');
    fireEvent.click(screen.getByRole('button', { name: 'Quality' }));
    expect(screen.getByRole('button', { name: 'Quality' })).toHaveTextContent('\u2191');
  });

  it('keeps the sort and filters after going to a statement and coming back', () => {
    const first = renderWithTopic(page());
    fireEvent.change(screen.getByLabelText('Speaker'), { target: { value: 'sentinel' } });
    fireEvent.click(screen.getByRole('button', { name: 'Evidence' }));
    fireEvent.click(screen.getAllByRole('button', { name: /^Go to statement/ })[0]!);
    expect(reveal).toHaveBeenCalledWith({ entryId: 'a', debateId: `dbg${run}` });
    first.unmount();
    renderWithTopic(page());
    expect(screen.getByLabelText('Speaker')).toHaveValue('sentinel');
    expect(bodyTexts()).toHaveLength(5);
    expect(screen.getByRole('columnheader', { name: /Evidence/ })).toHaveAttribute('aria-sort', 'ascending');
  });

  it('below 640 px shows a list, with Filters closed by default and a Sort by using the specified words', () => {
    window.matchMedia = mql(false) as never;
    renderWithTopic(page());
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getAllByRole('listitem')).toHaveLength(6);
    expect(screen.queryByLabelText('Type')).toBeNull();
    expect(screen.getByRole('button', { name: 'Filters' })).toHaveAttribute('aria-expanded', 'false');
    const sortBy = screen.getByLabelText('Sort by');
    expect([...sortBy.querySelectorAll('option')].map(o => o.textContent).slice(0, 6))
      .toEqual(['Debate order', 'Statement: latest first', 'Type: A to Z', 'Type: Z to A', 'Quality: strongest first', 'Quality: weakest first']);
    fireEvent.change(sortBy, { target: { value: 'quality:asc' } });
    expect(screen.getAllByRole('listitem')[0]).toHaveTextContent('Grid load doubles');
  });

  it('below 640 px Filters opens the selects, shows how many are set, and is kept after going away and back', () => {
    window.matchMedia = mql(false) as never;
    const first = renderWithTopic(page());
    fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    fireEvent.change(screen.getByLabelText('Speaker'), { target: { value: 'sentinel' } });
    expect(screen.getByRole('button', { name: 'Filters (1)' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: 'Clear filters' })).toBeInTheDocument();
    first.unmount();
    renderWithTopic(page());
    expect(screen.getByLabelText('Speaker')).toHaveValue('sentinel');
  });
});

describe('a statement evidence link', () => {
  const withEvidence = (ui: React.ReactElement) => renderWithTopic(<EvidenceContext.Provider value={{ evidence: evidenceOfDebate(debate as never) } as never}>{ui}</EvidenceContext.Provider>);

  it('shows the count of that statement, and the counts add up to the page total', () => {
    withEvidence(<><EvidenceLink entryId="a" open={false} onToggle={() => {}} /><EvidenceLink entryId="b" open={false} onToggle={() => {}} /></>);
    expect(screen.getByRole('button', { name: 'Evidence (5)' })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('button', { name: 'Evidence (1)' })).toBeInTheDocument();
  });

  it('shows no link for an opening or in a debate with no evidence stage', () => {
    withEvidence(<EvidenceLink entryId="o" open={false} onToggle={() => {}} />);
    expect(screen.queryByRole('button')).toBeNull();
    cleanup();
    renderWithTopic(<EvidenceLink entryId="a" open={false} onToggle={() => {}} />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('the list opens under the link, Esc closes it', () => {
    const onClose = vi.fn();
    withEvidence(<StatementEvidenceList entryId="b" onClose={onClose} />);
    expect(screen.getByRole('region', { name: 'Collected for this statement' })).toHaveTextContent('Third speaker fact');
    fireEvent.keyDown(screen.getByRole('region'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });

  it('below 640 px, Escape closes an open source card and leaves the list open', () => {
    window.matchMedia = mql(false) as never;
    const onClose = vi.fn();
    withEvidence(<StatementEvidenceList entryId="b" onClose={onClose} />);
    const btn = screen.getByRole('button', { name: 'Frontier AI Auditing' });
    fireEvent.click(btn);
    expect(btn).toHaveAttribute('aria-expanded', 'true');
    fireEvent.keyDown(btn, { key: 'Escape' });
    expect(btn).toHaveAttribute('aria-expanded', 'false');
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole('region'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });
});
