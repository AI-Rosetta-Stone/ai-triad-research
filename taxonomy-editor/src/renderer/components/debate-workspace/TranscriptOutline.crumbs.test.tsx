// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1768 (docs/ux/debate-three-views.md §7): the outline position extends the breadcrumb: view, group, section. Silent, and never a history entry.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { navHistory } from '../../navigation';
import { subCrumbsFor, titleSelectFor, __resetSubCrumbsForTests } from '../../navigation/subCrumbs';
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

describe('every crumb acts (t/1853)', () => {
  const items = [
    { key: 'a', label: 'Cross examination', kind: 'section' as const, targetEntryId: 'o1' },
    { key: 'b', label: 'Round 1', kind: 'round' as const, targetEntryId: 'd1' },
    { key: 'c', label: 'Round 2', kind: 'round' as const, targetEntryId: 'd2' },
  ];
  it('the group crumb goes to its first item (the group), the deepest crumb back to its own start; the view crumb to the top', () => {
    const goTo = vi.fn(); const top = vi.fn();
    const crumbs = crumbsFor('brief', items, 2, top, goTo);
    expect(crumbs.map(c => c.text)).toEqual(['Brief', 'Cross examination', 'Round 2']);
    expect(crumbs.every(c => typeof c.onSelect === 'function')).toBe(true);
    crumbs[1].onSelect!(); expect(goTo).toHaveBeenLastCalledWith(0);
    crumbs[2].onSelect!(); expect(goTo).toHaveBeenLastCalledWith(2);
    crumbs[0].onSelect!(); expect(top).toHaveBeenCalledTimes(1);
    expect(goTo).toHaveBeenCalledTimes(2);
  });
  it('a section with no group: its crumb scrolls to its start', () => {
    const goTo = vi.fn();
    const crumbs = crumbsFor('brief', items, 0, () => {}, goTo);
    expect(crumbs.map(c => c.text)).toEqual(['Brief', 'Cross examination']);
    crumbs[1].onSelect!();
    expect(goTo).toHaveBeenCalledWith(0);
  });
  it('in the outline, a group crumb scrolls its item into view and adds no history entry; the deepest crumb scrolls again to its own start', async () => {
    const { scrollWithin } = await import('../../utils/scrollWithin');
    document.body.insertAdjacentHTML('beforeend', '<div id="debate-entry-o1"></div><div id="debate-entry-d1"></div><div id="debate-entry-f1"></div>');
    render(<TranscriptOutline transcript={transcript} view="brief" />);
    fireEvent.click(screen.getByRole('button', { name: 'Fact check 1' }));
    expect(texts()).toEqual(['Brief', 'Fact check', 'Fact check 1']);
    vi.mocked(scrollWithin).mockClear();
    const n = navHistory.entries().length;
    const crumbs = subCrumbsFor(KEY);
    crumbs[1].onSelect!();
    expect(scrollWithin).toHaveBeenCalledTimes(1);
    expect(vi.mocked(scrollWithin).mock.calls[0][0]).toBe(document.getElementById('debate-entry-f1'));
    crumbs[2].onSelect!();
    expect(scrollWithin).toHaveBeenCalledTimes(2);
    expect(navHistory.entries().length).toBe(n);
    document.querySelectorAll('[id^="debate-entry-"]').forEach(e => e.remove());
  });
});

describe('the debate title crumb acts (t/1853)', () => {
  const sections: ReportSection[] = [{ key: 'conclusions', label: 'Conclusions', count: null }];
  it('from the Transcript it goes to the Report when one is written (a view switch), else to the Brief', () => {
    const onSelectView = vi.fn();
    const first = render(<TranscriptOutline transcript={transcript} view="transcript" onSelectView={onSelectView} reportSections={sections} reportState={{ available: true }} />);
    titleSelectFor(KEY)!();
    expect(onSelectView).toHaveBeenCalledWith('report');
    first.unmount();
    onSelectView.mockClear();
    render(<TranscriptOutline transcript={transcript} view="transcript" onSelectView={onSelectView} reportState={{ available: false }} />);
    titleSelectFor(KEY)!();
    expect(onSelectView).toHaveBeenCalledWith('brief');
  });
  it('already in the default view it only scrolls to the top: no view switch and no history entry', () => {
    const onSelectView = vi.fn();
    const scroller = document.createElement('div'); scroller.className = 'debate-scroll-content'; scroller.scrollTo = vi.fn() as never; document.body.appendChild(scroller);
    render(<TranscriptOutline transcript={transcript} view="brief" onSelectView={onSelectView} reportState={{ available: false }} />);
    const n = navHistory.entries().length;
    titleSelectFor(KEY)!();
    expect(onSelectView).not.toHaveBeenCalled();
    expect(scroller.scrollTo).toHaveBeenCalledWith({ top: 0 });
    expect(navHistory.entries().length).toBe(n);
    scroller.remove();
  });
  it('is cleared when the outline unmounts', () => {
    const { unmount } = render(<TranscriptOutline transcript={transcript} view="brief" reportState={{ available: false }} />);
    expect(titleSelectFor(KEY)).toBeTypeOf('function');
    unmount();
    expect(titleSelectFor(KEY)).toBeUndefined();
  });
});
