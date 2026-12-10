// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1768 (docs/ux/debate-three-views.md §7): the outline position extends the breadcrumb: view, group, section. Silent, and never a history entry.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { navHistory } from '../../navigation';
import { subCrumbsFor, __resetSubCrumbsForTests } from '../../navigation/subCrumbs';
import { TranscriptOutline, crumbsFor, type OutlineTranscriptEntry } from './TranscriptOutline';
import type { ReportSection } from './reportSections';

vi.mock('../../utils/scrollWithin', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../utils/scrollWithin')>()), scrollWithin: vi.fn() }));

const entry = (id: string, type: string, speaker?: string): OutlineTranscriptEntry => ({ id, type, speaker });
const transcript = [entry('o1', 'opening', 'acc'), entry('d1', 'statement', 'acc'), entry('d2', 'statement', 'acc'), entry('f1', 'fact-check', 'system')];
const KEY = 'debate:d1';
const texts = () => subCrumbsFor(KEY).map(c => c.text);

beforeEach(() => {
  __resetSubCrumbsForTests();
  navHistory.push({ path: '/debate/d1?view=brief', placeKey: KEY, label: 'Debate: One' });
});
afterEach(cleanup);

describe('crumbsFor', () => {
  const items = [
    { key: 'a', label: 'Cross examination', kind: 'section' as const, targetEntryId: '' },
    { key: 'b', label: 'Round 2', kind: 'round' as const, targetEntryId: '' },
    { key: 'c', label: 'Terms (4)', crumb: 'Terms', kind: 'section' as const, targetEntryId: '' },
  ];
  it('a round is under its group: view, group, section; the view crumb is a button, the others are plain text', () => {
    const onTop = vi.fn();
    const crumbs = crumbsFor('brief', items, 1, onTop);
    expect(crumbs.map(c => c.text)).toEqual(['Brief', 'Cross examination', 'Round 2']);
    expect(crumbs.map(c => !!c.onSelect)).toEqual([true, false, false]);
    crumbs[0].onSelect?.();
    expect(onTop).toHaveBeenCalledOnce();
  });
  it('a section is just view and section, and a count is not part of the crumb', () => {
    expect(crumbsFor('transcript', items, 2, () => {}).map(c => c.text)).toEqual(['Transcript', 'Terms']);
    expect(crumbsFor('brief', items, 0, () => {}).map(c => c.text)).toEqual(['Brief', 'Cross examination']);
  });
  it('without items it is the view alone', () => {
    expect(crumbsFor('report', [], 0, () => {}).map(c => c.text)).toEqual(['Report']);
  });
});

describe('the outline sets the sub-crumbs', () => {
  it('at open: the view and the first section; a click on another item moves the crumbs without a history entry', () => {
    render(<TranscriptOutline transcript={transcript} view="brief" />);
    expect(texts()).toEqual(['Brief', 'Opening statement']);
    const entries = navHistory.entries().length;
    fireEvent.click(screen.getByRole('button', { name: 'Fact check 1' }));
    expect(texts()).toEqual(['Brief', 'Fact check', 'Fact check 1']);
    expect(navHistory.entries().length).toBe(entries);
  });
  it('the Report: the view and the section without its count', () => {
    const sections: ReportSection[] = [{ key: 'conclusions', label: 'Conclusions', count: null }, { key: 'disputes', label: 'Disputes', count: 3 }];
    render(<TranscriptOutline transcript={transcript} view="report" reportSections={sections} reportState={{ available: true }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Disputes (3)' }));
    expect(texts()).toEqual(['Report', 'Disputes']);
  });
  it('an unmounted outline clears them, and an empty debate sets none', () => {
    const { unmount } = render(<TranscriptOutline transcript={transcript} view="brief" />);
    expect(texts().length).toBeGreaterThan(0);
    unmount();
    expect(texts()).toEqual([]);
    render(<TranscriptOutline transcript={[entry('c1', 'clarification')]} view="brief" />);
    expect(texts()).toEqual([]);
  });
});
