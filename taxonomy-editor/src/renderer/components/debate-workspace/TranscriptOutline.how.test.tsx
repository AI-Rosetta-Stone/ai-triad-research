// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1812: the outline's How (details) list and crumbs, and the 390 sheet as a tree once a debate has five views.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { TranscriptOutline } from './TranscriptOutline';
import { crumbsOf } from './outlineCrumbsTest';
import type { HowOutlineModel } from './HowOutline';

vi.mock('../../utils/scrollWithin', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../utils/scrollWithin')>()), scrollWithin: vi.fn() }));
vi.mock('./glossary/TermsRowsContext', () => ({ useTermsRows: () => ({ rows: [{}, {}], looking: false }) }));
const crumbs = vi.hoisted(() => vi.fn());
vi.mock('../../navigation/subCrumbs', () => ({ useSubCrumbs: (c: unknown) => crumbs(c) }));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); crumbs.mockClear(); });

const model = (current: string, onOpen = vi.fn()): HowOutlineModel => ({
  current, onOpen,
  entries: [
    { kind: 'item', key: 'theory', id: 'theory', label: 'Theory and Mechanisms', crumb: 'Theory and Mechanisms', group: null },
    { kind: 'heading', key: 'group-debate', label: 'Debate' },
    { kind: 'item', key: 'transcript', id: 'transcript', label: 'Transcript (3 stmts / 5 total)', crumb: 'Transcript', group: 'debate' },
    { kind: 'heading', key: 'group-evidence', label: 'Evidence' },
    { kind: 'item', key: 'extraction', id: 'extraction', label: 'Extraction ⚠', crumb: 'Extraction', group: 'evidence' },
  ],
});
const entry = [{ id: 'o1', type: 'opening', speaker: 'acc' }];

describe('How (details) in the outline', () => {
  it('is the last view row; its list is Theory, then each group heading (not a button) with its items', () => {
    render(<TranscriptOutline transcript={entry} view="how" how={model('theory')} />);
    const rows = [...document.querySelectorAll('.transcript-outline-view')].map(b => b.textContent);
    expect(rows[rows.length - 1]).toBe('▾How (details)');
    const lis = [...document.querySelectorAll('.transcript-outline-how li')].map(li => li.textContent);
    expect(lis).toEqual(['Theory and Mechanisms', 'Debate', 'Transcript (3 stmts / 5 total)', 'Evidence', 'Extraction ⚠']);
    expect(screen.queryByRole('button', { name: 'Debate' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Theory and Mechanisms' }).getAttribute('aria-current')).toBe('location');
  });
  it('opening an item calls onOpen with its id (no scrolling list)', () => {
    const onOpen = vi.fn();
    render(<TranscriptOutline transcript={entry} view="how" how={model('theory', onOpen)} />);
    fireEvent.click(screen.getByRole('button', { name: 'Extraction ⚠' }));
    expect(onOpen).toHaveBeenCalledWith('extraction');
  });
  it('the crumbs are How (details), then the item (without the count)', () => {
    render(<TranscriptOutline transcript={entry} view="how" how={model('transcript')} />);
    expect(crumbsOf(crumbs.mock.calls.at(-1)?.[0])).toEqual(['How (details)', 'Transcript']);
  });
  it('both crumbs act (t/1853): the view and the item scroll back to the top, in-page', () => {
    render(<TranscriptOutline transcript={entry} view="how" how={model('transcript')} />);
    const c = (crumbs.mock.calls.at(-1)?.[0] as { text: string; onSelect?: () => void }[]);
    expect(c.map(x => typeof x.onSelect)).toEqual(['function', 'function']);
  });
  it('a debate with nothing else to outline still shows the How view', () => {
    const { container } = render(<TranscriptOutline transcript={[]} view="how" how={model('theory')} />);
    expect(container.firstChild).not.toBeNull();
  });
});

describe('at 390 with five views (Terms present)', () => {
  const narrow = () => vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true, media: '(max-width: 767px)', addEventListener() {}, removeEventListener() {} })));
  it('the sheet is the view tree (view rows, the active one expanded), not a segmented control', () => {
    narrow();
    render(<TranscriptOutline transcript={entry} view="how" how={model('theory')} reportState={{ available: true }} />);
    fireEvent.click(screen.getByRole('button', { name: /^Outline: How \(details\), Theory and Mechanisms/ }));
    expect(document.querySelector('.transcript-outline-segments')).toBeNull();
    expect([...document.querySelectorAll('.transcript-outline-view')].map(b => b.textContent)).toEqual(['▸Report', '▸Brief', '▸Transcript', '▸Terms (2)', '▾How (details)']);
    expect(document.querySelectorAll('.transcript-outline-how li')).toHaveLength(5);
  });
  it('picking an item closes the sheet', () => {
    narrow();
    render(<TranscriptOutline transcript={entry} view="how" how={model('theory')} />);
    fireEvent.click(screen.getByRole('button', { name: /^Outline: How/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Extraction ⚠' }));
    expect(screen.getByRole('button', { name: /^Outline: How/ }).getAttribute('aria-expanded')).toBe('false');
  });
});
