// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2333 (docs/ux/debate-evidence-line.md §2): the debate-level Sources panel and its aggregation.

import { describe, it, expect, vi } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { renderWithTopic } from '../../topic/testing';
import type { TranscriptEntry } from '@lib/debate/types';

vi.mock('@bridge', () => ({ api: { openExternal: vi.fn(), getSourceCard: vi.fn(() => Promise.resolve({ available: false })) } }));
const wide = vi.hoisted(() => ({ value: true }));
vi.mock('./useMinWidth', () => ({ useMinWidth: () => wide.value }));

import { sourcesOfDebate } from './debateSources';
import { DebateSourcesPanel, SourcesButton, NO_SOURCES_REASON } from './DebateSourcesPanel';

const BLOCK = ['=== E ===', '  [1] "c"', '      — "Frontier AI Auditing" (2025)', '  [2] "d"', '      — "Another Real Paper Title" (2025)'].join('\n');
const ev = { stage: 'evidence', raw_response: BLOCK, work_product: { facts: [{ doc_id: 'a' }, { doc_id: 'b' }], keyPoints: [] } };
const e = (id: string, speaker: string, content: string) => ({ id, speaker, content, type: 'statement', timestamp: 't' }) as TranscriptEntry;
const debate = {
  transcript: [e('e1', 'accelerationist', "The paper 'Frontier AI Auditing' warns"), e('e2', 'safetyist', 'As Frontier AI Auditing shows'), e('e3', 'skeptic', 'nothing named')],
  diagnostics: { entries: { e1: { stage_diagnostics: [ev] }, e2: { stage_diagnostics: [ev] }, e3: { stage_diagnostics: [ev] } } },
};

describe('sourcesOfDebate', () => {
  it('lists each cited document once with its camps and statement count; counts offered documents', () => {
    const s = sourcesOfDebate(debate);
    expect(s.offeredTotal).toBe(2);
    expect(s.cited).toHaveLength(1);
    expect(s.cited[0]).toMatchObject({ statements: 2, camps: ['accelerationist', 'safetyist'] });
    expect(s.cited[0].doc.title).toBe('Frontier AI Auditing');
  });
  it('no evidence anywhere: nothing offered, nothing cited', () => {
    expect(sourcesOfDebate({ transcript: debate.transcript })).toEqual({ cited: [], offeredTotal: 0 });
  });
});

describe('DebateSourcesPanel', () => {
  it('from 768 px it is a non-modal labelled region with the count line and camp names; Esc closes', () => {
    wide.value = true;
    const onClose = vi.fn();
    renderWithTopic(<DebateSourcesPanel sources={sourcesOfDebate(debate)} showCamps onClose={onClose} />);
    expect(screen.getByRole('region', { name: 'Sources cited in this debate' })).toBeTruthy();
    expect(screen.getByText('1 cited of 2 offered')).toBeTruthy();
    expect(screen.getByText('Accelerationist')).toBeTruthy();
    fireEvent.keyDown(screen.getByRole('button', { name: 'Close' }), { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });
  it('under 768 px it is a modal dialog', () => {
    wide.value = false;
    renderWithTopic(<DebateSourcesPanel sources={sourcesOfDebate(debate)} showCamps onClose={vi.fn()} />);
    expect(screen.getByRole('dialog', { name: 'Sources cited in this debate' })).toHaveAttribute('aria-modal', 'true');
  });
  it('general_public: camps are not shown', () => {
    wide.value = true;
    renderWithTopic(<DebateSourcesPanel sources={sourcesOfDebate(debate)} showCamps={false} onClose={vi.fn()} />);
    expect(screen.queryByText('Accelerationist')).toBeNull();
  });
});

describe('SourcesButton', () => {
  it('with none cited it is aria-disabled, stays focusable, does nothing, and shows its reason', () => {
    const onOpen = vi.fn();
    renderWithTopic(<SourcesButton count={0} expanded={false} onOpen={onOpen} />);
    const btn = screen.getByRole('button', { name: 'Sources (0)' });
    expect(btn).toHaveAttribute('aria-disabled', 'true');
    expect(btn).not.toBeDisabled();
    expect(btn).toHaveAccessibleDescription(NO_SOURCES_REASON);
    fireEvent.click(btn);
    expect(onOpen).not.toHaveBeenCalled();
  });
  it('with sources it opens', () => {
    const onOpen = vi.fn();
    renderWithTopic(<SourcesButton count={3} expanded={false} onOpen={onOpen} />);
    fireEvent.click(screen.getByRole('button', { name: 'Sources (3)' }));
    expect(onOpen).toHaveBeenCalled();
  });
});

describe('Sources item in More at zero (Design p/14#634)', () => {
  it('shows its reason as visible text and is described by it; selecting does nothing', async () => {
    const { DebateMoreMenu } = await import('./DebateMoreMenu');
    const onSelect = vi.fn();
    renderWithTopic(<DebateMoreMenu items={[{ key: 'sources', label: 'Sources (0)', ariaDisabled: true, reason: NO_SOURCES_REASON, onSelect }]} />);
    fireEvent.click(screen.getByRole('button', { name: /More/ }));
    const item = screen.getByRole('menuitem', { name: 'Sources (0)' });
    expect(screen.getByText(NO_SOURCES_REASON)).toBeTruthy();
    expect(item).toHaveAccessibleDescription(NO_SOURCES_REASON);
    expect(item).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(item);
    expect(onSelect).not.toHaveBeenCalled();
  });
});

describe('t/2384: sources recovered from markdown links, and the verdict per row', () => {
  const linked = {
    transcript: [
      { id: 'e1', speaker: 'accelerationist', type: 'statement', timestamp: 't', content: 'As [Frontier AI Auditing](https://example.org/a) says, and [Other Paper](https://example.org/b).' },
      { id: 'e2', speaker: 'safetyist', type: 'statement', timestamp: 't', content: 'Again [Frontier AI Auditing](https://example.org/a).' },
    ] as TranscriptEntry[],
  };
  it('a debate with no evidence stage lists the sources its statements link, one per URL, with camps and counts', () => {
    const s = sourcesOfDebate(linked);
    expect(s.offeredTotal).toBe(0);
    expect(s.cited.map(c => [c.doc.title, c.doc.url, c.statements, c.camps])).toEqual([
      ['Frontier AI Auditing', 'https://example.org/a', 2, ['accelerationist', 'safetyist']],
      ['Other Paper', 'https://example.org/b', 1, ['accelerationist']],
    ]);
  });
  it('the panel then says sources named without a link are not listed, and has no "of m offered"', () => {
    wide.value = true;
    renderWithTopic(<DebateSourcesPanel sources={sourcesOfDebate(linked)} showCamps onClose={vi.fn()} />);
    expect(screen.getByText('2 cited')).toBeTruthy();
    expect(screen.getByText('Sources named without a link are not listed here.')).toBeTruthy();
  });
  const fc = (id: string, target: string, verdict?: string) => ({ id, speaker: 'safetyist', type: 'fact-check', timestamp: 't', content: '', metadata: { fact_check: { verdict, target_an_id: target, web_search_citations: [{ uri: 'https://example.org/s', title: 's' }] } } }) as unknown as TranscriptEntry;
  const withCards = (cards: TranscriptEntry[]) => ({
    ...linked,
    transcript: [...linked.transcript, ...cards],
    argument_network: { nodes: [{ id: 'AN-1', source_entry_id: 'e1' }, { id: 'AN-2', source_entry_id: 'e2' }, { id: 'AN-9', source_entry_id: 'e-none' }] },
  });
  it('the row carries the WORST verdict of the cards on the statements citing it; a pending card never hides a finished one', () => {
    const s = sourcesOfDebate(withCards([fc('f1', 'AN-1', 'supported'), fc('f2', 'AN-2', 'disputed'), fc('f3', 'AN-1', undefined)]));
    const a = s.cited.find(c => c.doc.title === 'Frontier AI Auditing')!;
    expect([a.verdict, a.verdictCards]).toEqual(['disputed', 3]);
    const b = s.cited.find(c => c.doc.title === 'Other Paper')!; // only e1 cites it: cards on e1 are supported + pending
    expect([b.verdict, b.verdictCards]).toEqual(['supported', 2]);
  });
  const flat = (id: string, metadata: Record<string, unknown>) => ({ id, speaker: 'system', type: 'fact-check', timestamp: 't', content: '', metadata }) as unknown as TranscriptEntry;
  const auto = (id: string, verdict: string, searched: boolean) => flat(id, { source: 'auto', claim_id: 'AN-1', claim_text: 'c', verdict, evidence: 'x', web_search_used: searched });
  const otherRow = (cards: TranscriptEntry[]) => sourcesOfDebate(withCards(cards)).cited.find(c => c.doc.title === 'Other Paper')!;
  it('t/3421: automatic and project-document checks count, saved with flat fields', () => {
    expect(otherRow([auto('f1', 'disputed', true)])).toMatchObject({ verdict: 'disputed', verdictCards: 1, verdictTag: undefined });
    expect(otherRow([flat('f1', { source: 'evidence_qbaf', claim_id: 'AN-1', computed_strength: 0.7 })])).toMatchObject({ verdict: 'supported', verdictTag: undefined });
    expect(otherRow([auto('f1', 'pending', false)])).toMatchObject({ verdict: 'pending', verdictTag: undefined });
  });
  it('t/3421: the verdict is marked only when no card behind it searched or recorded a source', () => {
    expect(otherRow([auto('f1', 'disputed', false)]).verdictTag).toBe('no web search');
    expect(otherRow([flat('f1', { fact_check: { verdict: 'disputed', target_an_id: 'AN-1' } })]).verdictTag).toBe('no web sources');
    const unsourced = flat('f3', { fact_check: { verdict: 'disputed', target_an_id: 'AN-1' } });
    expect(otherRow([auto('f1', 'disputed', false), unsourced]).verdictTag).toBe('no web sources');
    expect(otherRow([auto('f1', 'disputed', false), auto('f2', 'disputed', false)]).verdictTag).toBe('no web search');
    expect(otherRow([auto('f1', 'disputed', false), fc('f2', 'AN-1', 'disputed')]).verdictTag).toBeUndefined();
    expect(otherRow([auto('f1', 'disputed', false), fc('f2', 'AN-1', 'supported')]).verdictTag).toBe('no web search');
  });
  it('t/3421: the row shows the mark after the verdict', () => {
    wide.value = true;
    renderWithTopic(<DebateSourcesPanel sources={sourcesOfDebate(withCards([auto('f1', 'disputed', false)]))} showCamps onClose={vi.fn()} />);
    expect(screen.getAllByText('DISPUTED')[0].parentElement!.textContent).toBe('Fact-check on the statement citing it: DISPUTED · no web search');
  });
  it('a card with no verdict reads as none, not as a failed check', () => {
    expect(otherRow([fc('f1', 'AN-1', undefined)]).verdict).toBe('none');
    expect(otherRow([fc('f1', 'AN-1', undefined), fc('f2', 'AN-1', 'pending')]).verdict).toBe('pending');
  });
  it('only a pending card: pending; a card on an unrelated claim, or none: no verdict', () => {
    expect(sourcesOfDebate(withCards([fc('f1', 'AN-2', 'pending')])).cited.find(c => c.doc.title === 'Other Paper')!.verdict).toBeNull();
    expect(sourcesOfDebate(withCards([fc('f1', 'AN-1', 'pending')])).cited.find(c => c.doc.title === 'Other Paper')!.verdict).toBe('pending');
    expect(sourcesOfDebate(withCards([fc('f1', 'AN-9', 'false')])).cited[0].verdict).toBeNull();
    expect(sourcesOfDebate(linked).cited[0].verdict).toBeNull();
  });
  it("renders the card's own words, only for the research audience, with a title that says what it covers", () => {
    wide.value = true;
    const src = sourcesOfDebate(withCards([fc('f1', 'AN-1', 'partially_accurate'), fc('f2', 'AN-2', 'supported')]));
    const { unmount } = renderWithTopic(<DebateSourcesPanel sources={src} showCamps onClose={vi.fn()} />);
    const pills = screen.getAllByText('PARTLY ACCURATE');
    expect(pills.length).toBeGreaterThan(0);
    // The disclaimer is VISIBLE text in the row (keyboard and touch cannot read a title): what the pill covers, and how many cards it summarises.
    expect(pills[0].parentElement!.textContent).toBe('Fact-checks on statements citing it: PARTLY ACCURATE (worst of 2)');
    unmount();
    renderWithTopic(<DebateSourcesPanel sources={src} showCamps={false} onClose={vi.fn()} />);
    expect(screen.queryByText('PARTLY ACCURATE')).toBeNull();
  });
});

describe('VerdictNote wording (Design p/14#640)', () => {
  it('one card is singular with no count; several say worst of N; pending reads NOT COMPLETED', async () => {
    const { VerdictNote } = await import('./DebateSourcesPanel');
    const one = renderWithTopic(<VerdictNote verdict="disputed" cards={1} />);
    expect(one.container.textContent).toBe('Fact-check on the statement citing it: DISPUTED');
    one.unmount();
    const three = renderWithTopic(<VerdictNote verdict="disputed" cards={3} />);
    expect(three.container.textContent).toBe('Fact-checks on statements citing it: DISPUTED (worst of 3)');
    three.unmount();
    const pending = renderWithTopic(<VerdictNote verdict="pending" cards={2} />);
    expect(pending.container.textContent).toContain('NOT COMPLETED');
    pending.unmount();
    const none = renderWithTopic(<VerdictNote verdict="none" cards={1} />);
    expect(none.container.textContent).toContain('NO VERDICT');
  });
});
