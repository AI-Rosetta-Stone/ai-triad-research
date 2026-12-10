// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1768 (docs/ux/debate-three-views.md §1-§3, §5): the outline lists Report / Brief / Transcript; the active view is expanded to its sections.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';
import { TranscriptOutline, type OutlineTranscriptEntry } from './TranscriptOutline';
import type { ReportSection } from './reportSections';

vi.mock('../../utils/scrollWithin', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../utils/scrollWithin')>()), scrollWithin: vi.fn() }));
const notice = vi.hoisted(() => vi.fn());
vi.mock('../../navigation/navNotice', () => ({ postNavNotice: notice }));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); notice.mockClear(); });

const entry = (id: string, type: string, speaker?: string): OutlineTranscriptEntry => ({ id, type, speaker });
const transcript = [entry('o1', 'opening', 'acc'), entry('d1', 'statement', 'acc'), entry('d2', 'statement', 'saf')];
const sections: ReportSection[] = [
  { key: 'conclusions', label: 'Conclusions', count: null }, { key: 'disputes', label: 'Disputes', count: 3 }, { key: 'why', label: 'Why', count: 53 },
];
const rows = () => [...document.querySelectorAll('.transcript-outline-view')].map(b => b.textContent);
const items = () => [...document.querySelectorAll('.transcript-outline-list button')].map(b => b.textContent);

describe('the three view rows', () => {
  it('lists Report, Brief and Transcript in a nav named Debate outline; the active row is aria-current=page and expanded', () => {
    render(<TranscriptOutline transcript={transcript} view="brief" reportState={{ available: true }} reportSections={sections} />);
    expect(screen.getByRole('navigation', { name: 'Debate outline' })).toBeTruthy();
    expect(rows()).toEqual(['▸Report', '▾Brief', '▸Transcript', '▸How (details)']); // How (details) is always the last row (t/1812)
    const active = [...document.querySelectorAll('.transcript-outline-view')].filter(b => b.getAttribute('aria-current') === 'page');
    expect(active.map(b => b.textContent)).toEqual(['▾Brief']);
    expect(items()).toEqual(['Opening statement', 'Cross examination', 'Round 1']); // only the active view's sections
  });

  it('shows the Report sections, with counts, under the Report row', () => {
    render(<TranscriptOutline transcript={transcript} view="report" reportState={{ available: true }} reportSections={sections} />);
    expect(items()).toEqual(['Conclusions', 'Disputes (3)', 'Why (53)']);
    const first = document.querySelector('[data-outline-index="0"]') as HTMLElement;
    expect(first.closest('li.transcript-outline-viewrow')?.getAttribute('data-view')).toBe('report');
  });

  it('Brief and Transcript list the same sections', () => {
    const { unmount } = render(<TranscriptOutline transcript={transcript} view="brief" />);
    const brief = items();
    unmount();
    render(<TranscriptOutline transcript={transcript} view="transcript" />);
    expect(items()).toEqual(brief);
  });

  it('pressing an inactive view asks for it; pressing the active one only scrolls to the top (no switch)', () => {
    const onSelectView = vi.fn();
    render(<TranscriptOutline transcript={transcript} view="brief" onSelectView={onSelectView} reportState={{ available: true }} />);
    fireEvent.click(screen.getByRole('button', { name: /Transcript/ }));
    expect(onSelectView).toHaveBeenCalledWith('transcript');
    onSelectView.mockClear();
    fireEvent.click(document.querySelector('.transcript-outline-view--active') as HTMLElement);
    expect(onSelectView).not.toHaveBeenCalled();
  });

  it('the view buttons are plain buttons in the tab order, not an ARIA tree', () => {
    render(<TranscriptOutline transcript={transcript} view="brief" />);
    expect(document.querySelector('[role="tree"], [role="treeitem"]')).toBeNull();
    for (const b of document.querySelectorAll('.transcript-outline-view')) expect(b.getAttribute('tabindex')).toBeNull();
  });
});

describe('a Report that is not available (spec §5)', () => {
  it('is shown but aria-disabled, with a hint, focusable; activating it does nothing but say why', () => {
    const onSelectView = vi.fn();
    render(<TranscriptOutline transcript={transcript} view="brief" onSelectView={onSelectView} reportState={{ available: false, hint: 'Not ready yet' }} />);
    const report = document.querySelector('[data-view="report"] .transcript-outline-view') as HTMLElement;
    expect(report.getAttribute('aria-disabled')).toBe('true');
    expect(report.hasAttribute('disabled')).toBe(false); // focusable
    expect(within(report).getByText('Not ready yet')).toBeTruthy();
    fireEvent.click(report);
    expect(onSelectView).not.toHaveBeenCalled();
    expect(notice).toHaveBeenCalledWith('The report is written when the debate finishes.');
  });
  it('says the report could not be written when the debate closed without one', () => {
    render(<TranscriptOutline transcript={transcript} view="brief" reportState={{ available: false, hint: 'The report could not be written. Open More to retry.' }} />);
    expect(screen.getByText('The report could not be written. Open More to retry.')).toBeTruthy();
  });
});

describe('announcement', () => {
  it('has a polite live region carrying the message of a user-initiated switch', () => {
    render(<TranscriptOutline transcript={transcript} view="brief" announcement="Brief view, 3 statements" />);
    const live = screen.getByRole('status');
    expect(live.getAttribute('aria-live')).toBe('polite');
    expect(live.textContent).toBe('Brief view, 3 statements');
  });
});

describe('at 390: the button, the segmented control and the sections', () => {
  const narrow = () => vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true, media: '(max-width: 767px)', addEventListener() {}, removeEventListener() {} })));
  it('the button names the view and the current section (aria-label Outline: Brief, ...); opening shows the segments and the sections', () => {
    narrow();
    render(<TranscriptOutline transcript={transcript} view="brief" reportState={{ available: true }} />);
    const button = screen.getByRole('button', { name: /^Outline: Brief/ });
    expect(button.textContent).toBe('Brief · Opening statement');
    fireEvent.click(button);
    const seg = [...document.querySelectorAll('.transcript-outline-segment')];
    expect(seg.map(b => [b.textContent, b.getAttribute('aria-pressed')])).toEqual([['Report', 'false'], ['Brief', 'true'], ['Transcript', 'false'], ['How (details)', 'false']]);
    expect(items()).toEqual(['Opening statement', 'Cross examination', 'Round 1']);
  });
  it('switching a view in the sheet keeps the sheet open (and asks for the view)', () => {
    narrow();
    const onSelectView = vi.fn();
    render(<TranscriptOutline transcript={transcript} view="brief" onSelectView={onSelectView} reportState={{ available: true }} />);
    fireEvent.click(screen.getByRole('button', { name: /^Outline: Brief/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Transcript' }));
    expect(onSelectView).toHaveBeenCalledWith('transcript');
    expect(screen.getByRole('button', { name: /^Outline: Brief/ }).getAttribute('aria-expanded')).toBe('true');
  });
});

describe('an empty debate', () => {
  it('has no outline while there is nothing to point at in Brief or Transcript', () => {
    const { container } = render(<TranscriptOutline transcript={[entry('c1', 'clarification')]} view="brief" />);
    expect(container.firstChild).toBeNull();
  });
});
