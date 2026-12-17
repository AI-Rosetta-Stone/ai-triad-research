// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2333 (docs/ux/debate-evidence-line.md §2): the debate-level Sources panel and its aggregation.

import { describe, it, expect, vi } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { renderWithTopic } from '../../topic/testing';
import type { TranscriptEntry } from '@lib/debate/types';

vi.mock('@bridge', () => ({ api: { openExternal: vi.fn() } }));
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
