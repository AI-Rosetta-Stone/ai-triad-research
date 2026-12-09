// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import { TranscriptOutline, type OutlineTranscriptEntry } from './TranscriptOutline';
import { scrollWithin } from '../../utils/scrollWithin';

// t/1662: the outline scrolls its own scroller through scrollWithin (never element.scrollIntoView); the real helper is tested in scrollWithin.test.ts and the real layout in TranscriptOutline.scroll.test.tsx.
vi.mock('../../utils/scrollWithin', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../utils/scrollWithin')>()), scrollWithin: vi.fn() }));

afterEach(() => { cleanup(); vi.mocked(scrollWithin).mockClear(); });

const entry = (id: string, type: string, speaker?: string): OutlineTranscriptEntry => ({ id, type, speaker });

describe('TranscriptOutline', () => {
  it('renders nothing when the transcript has no outline anchors', () => {
    const { container } = render(<TranscriptOutline transcript={[entry('c1', 'clarification'), entry('s1', 'system')]} />);
    expect(container.firstChild).toBeNull();
  });

  it('derives phase sections and rounds (speaker-cycle heuristic) in transcript order', () => {
    const transcript: OutlineTranscriptEntry[] = [
      entry('o1', 'opening', 'acc'),
      entry('o2', 'opening', 'saf'),
      // Round 1: acc, saf, skp
      entry('d1', 'statement', 'acc'),
      entry('d2', 'statement', 'saf'),
      entry('d3', 'statement', 'skp'),
      // acc repeats -> Round 2
      entry('d4', 'statement', 'acc'),
      entry('d5', 'cross_respond', 'saf'),
      entry('y1', 'synthesis', 'acc'),
    ];
    render(<TranscriptOutline transcript={transcript} />);
    const labels = screen.getAllByRole('button').map(b => b.textContent);
    expect(labels).toEqual([
      'Synthesis',
      'Opening Statements',
      'Cross-Examination',
      'Round 1',
      'Round 2',
    ]);
  });

  it('scrolls to the first entry of a section/round when clicked', () => {
    const getById = vi.spyOn(document, 'getElementById').mockReturnValue({ id: 'x' } as unknown as HTMLElement);
    const transcript: OutlineTranscriptEntry[] = [
      entry('d1', 'statement', 'acc'),
      entry('d2', 'statement', 'saf'),
      entry('d3', 'statement', 'acc'), // acc repeats -> Round 2 anchored at d3
    ];
    render(<TranscriptOutline transcript={transcript} />);
    fireEvent.click(screen.getByText('Round 2'));
    expect(getById).toHaveBeenCalledWith('debate-entry-d3');
    expect(scrollWithin).toHaveBeenCalledWith(expect.objectContaining({ id: 'x' }), { block: 'start' });
    getById.mockRestore();
  });

  it('starts a fresh round numbering for a new debate section', () => {
    const transcript: OutlineTranscriptEntry[] = [
      entry('d1', 'statement', 'acc'),
      entry('o1', 'opening', 'acc'), // section change interrupts debate
      entry('d2', 'statement', 'acc'), // new debate section -> Round 1 again
    ];
    render(<TranscriptOutline transcript={transcript} />);
    const rounds = screen.getAllByRole('button').map(b => b.textContent).filter(t => t?.startsWith('Round'));
    expect(rounds).toEqual(['Round 1', 'Round 1']);
  });

  it('adds a grouped "Fact Check" section with numbered sub-items when fact-checks exist (t/2275)', () => {
    const transcript: OutlineTranscriptEntry[] = [
      entry('o1', 'opening', 'acc'),
      entry('y1', 'synthesis', 'acc'),
      entry('f1', 'fact-check', 'system'),
      entry('f2', 'fact-check', 'system'),
    ];
    render(<TranscriptOutline transcript={transcript} />);
    const labels = screen.getAllByRole('button').map(b => b.textContent);
    expect(labels).toEqual(['Synthesis', 'Opening Statements', 'Fact Check', 'Fact Check 1', 'Fact Check 2']);
  });

  it('renders no "Fact Check" section when the debate has zero fact-checks (t/2275)', () => {
    const transcript: OutlineTranscriptEntry[] = [
      entry('o1', 'opening', 'acc'),
      entry('y1', 'synthesis', 'acc'),
    ];
    render(<TranscriptOutline transcript={transcript} />);
    const labels = screen.getAllByRole('button').map(b => b.textContent);
    expect(labels.some(l => l?.startsWith('Fact Check'))).toBe(false);
  });

  it('groups fact-checks after Synthesis even when interleaved among debate turns (t/2275)', () => {
    const transcript: OutlineTranscriptEntry[] = [
      entry('d1', 'statement', 'acc'),
      entry('f1', 'fact-check', 'system'), // interleaved mid-debate
      entry('d2', 'statement', 'saf'),
      entry('y1', 'synthesis', 'acc'),
      entry('f2', 'fact-check', 'system'),
    ];
    render(<TranscriptOutline transcript={transcript} />);
    const labels = screen.getAllByRole('button').map(b => b.textContent);
    // Synthesis leads (t/826); the Fact Check section is appended last despite f1 being interleaved.
    expect(labels).toEqual(['Synthesis', 'Cross-Examination', 'Round 1', 'Fact Check', 'Fact Check 1', 'Fact Check 2']);
  });

  it('anchors a fact-check sub-item to its transcript entry id (t/2275)', () => {
    const getById = vi.spyOn(document, 'getElementById').mockReturnValue({ id: 'x' } as unknown as HTMLElement);
    const transcript: OutlineTranscriptEntry[] = [
      entry('y1', 'synthesis', 'acc'),
      entry('f1', 'fact-check', 'system'),
      entry('f2', 'fact-check', 'system'),
    ];
    render(<TranscriptOutline transcript={transcript} />);
    fireEvent.click(screen.getByText('Fact Check 2'));
    expect(getById).toHaveBeenCalledWith('debate-entry-f2');
    expect(scrollWithin).toHaveBeenCalledWith(expect.objectContaining({ id: 'x' }), { block: 'start' });
    getById.mockRestore();
  });
});

// t/938: the Synthesis item leads only when the v2 panel leads the page. A debate with no structured synthesis
// (e.g. a community debate whose projection dropped it) keeps its synthesis at the bottom, so the item follows suit.
describe('TranscriptOutline Synthesis placement (t/938)', () => {
  const transcript: OutlineTranscriptEntry[] = [
    entry('o1', 'opening', 'acc'), entry('d1', 'statement', 'acc'), entry('d2', 'statement', 'saf'),
    entry('c1', 'concluding', 'system'), entry('f1', 'fact-check', 'system'),
  ];
  const labels = (synthesisFirst?: boolean) => {
    const { container, unmount } = render(<TranscriptOutline transcript={transcript} {...(synthesisFirst === undefined ? {} : { synthesisFirst })} />);
    const out = [...container.querySelectorAll('.transcript-outline-link')].map(b => b.textContent);
    unmount();
    return out;
  };

  it('leads with Synthesis by default and when the panel is on top', () => {
    expect(labels()).toEqual(['Synthesis', 'Opening Statements', 'Cross-Examination', 'Round 1', 'Fact Check', 'Fact Check 1']);
    expect(labels(true)[0]).toBe('Synthesis');
  });

  it('puts Synthesis after the rounds and before Fact Check when there is no panel', () => {
    expect(labels(false)).toEqual(['Opening Statements', 'Cross-Examination', 'Round 1', 'Synthesis', 'Fact Check', 'Fact Check 1']);
  });

  // Quality (p/13#124): the memo key must include synthesisFirst. When the panel appears while the transcript
  // object is unchanged (a community debate once t/940 projects its synthesis), the outline has to reorder.
  it('reorders when synthesisFirst flips and the transcript object is the same', () => {
    const { container, rerender } = render(<TranscriptOutline transcript={transcript} synthesisFirst={false} />);
    const read = () => [...container.querySelectorAll('.transcript-outline-link')].map(b => b.textContent);
    expect(read()[0]).toBe('Opening Statements');
    rerender(<TranscriptOutline transcript={transcript} synthesisFirst />);
    expect(read()[0]).toBe('Synthesis');
    rerender(<TranscriptOutline transcript={transcript} synthesisFirst={false} />);
    expect(read()).toEqual(['Opening Statements', 'Cross-Examination', 'Round 1', 'Synthesis', 'Fact Check', 'Fact Check 1']);
  });

  it('still points the item at the concluding entry either way', () => {
    const getById = vi.spyOn(document, 'getElementById').mockReturnValue({ id: 'x', querySelector: () => null } as unknown as HTMLElement);
    render(<TranscriptOutline transcript={transcript} synthesisFirst={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Synthesis' }));
    expect(getById).toHaveBeenCalledWith('debate-entry-c1');
    getById.mockRestore();
  });
});

// t/895 (t/844#2): at 767px and below the outline is a disclosure above the transcript, closed by default.
describe('TranscriptOutline on a narrow screen', () => {
  const setNarrow = (matches: boolean) => {
    const listeners = new Set<(e: MediaQueryListEvent) => void>();
    const mq = {
      matches, media: '(max-width: 767px)',
      addEventListener: (_: string, l: (e: MediaQueryListEvent) => void) => listeners.add(l),
      removeEventListener: (_: string, l: (e: MediaQueryListEvent) => void) => listeners.delete(l),
    };
    vi.stubGlobal('matchMedia', vi.fn(() => mq));
    return (next: boolean) => { mq.matches = next; listeners.forEach(l => l({ matches: next } as MediaQueryListEvent)); };
  };
  const transcript: OutlineTranscriptEntry[] = [entry('o1', 'opening', 'acc'), entry('d1', 'statement', 'acc'), entry('d2', 'statement', 'saf')];
  afterEach(() => vi.unstubAllGlobals());

  it('starts closed: one Outline button, no list', () => {
    setNarrow(true);
    const { container } = render(<TranscriptOutline transcript={transcript} />);
    const toggle = screen.getByRole('button', { name: /^Outline/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('.transcript-outline-list')).toBeNull();
    expect(container.querySelector('nav')!.className).toContain('transcript-outline-narrow');
  });

  it('opens in place, and choosing an item scrolls to it and closes the outline', () => {
    setNarrow(true);
    const getById = vi.spyOn(document, 'getElementById').mockReturnValue({ id: 'x', querySelector: () => null } as unknown as HTMLElement);
    render(<TranscriptOutline transcript={transcript} />);
    const toggle = screen.getByRole('button', { name: /^Outline/ });
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const list = document.getElementById(toggle.getAttribute('aria-controls')!);
    getById.mockRestore();
    expect(list).not.toBeNull();
    const again = vi.spyOn(document, 'getElementById').mockReturnValue({ id: 'x', querySelector: () => null } as unknown as HTMLElement);
    fireEvent.click(screen.getByRole('button', { name: 'Opening Statements' }));
    expect(scrollWithin).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /^Outline/ }).getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('button', { name: 'Opening Statements' })).toBeNull();
    again.mockRestore();
  });

  it('shows the full list beside the transcript again when the screen widens', () => {
    const widen = setNarrow(true);
    render(<TranscriptOutline transcript={transcript} />);
    expect(screen.queryByRole('button', { name: 'Opening Statements' })).toBeNull();
    act(() => widen(false));
    expect(screen.queryByRole('button', { name: /^Outline/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Opening Statements' })).toBeTruthy();
  });
});

describe('Fact Check tooltips', () => {
  const fc = (id: string, fact_check: unknown): OutlineTranscriptEntry => ({ id, type: 'fact-check', speaker: 'system', metadata: { fact_check } });
  it("each 'Fact Check N' item's tooltip is that check's one-sentence finding; the explanation's first sentence is the fallback; the label when there is neither", () => {
    render(<TranscriptOutline transcript={[
      fc('f1', { finding: 'Accurate. A 2017 study agrees.' }),
      fc('f2', { explanation: 'The cited figure is off by a factor of ten. More detail follows here.' }),
      fc('f3', undefined),
    ]} />);
    expect(screen.getByRole('button', { name: 'Fact Check 1' }).getAttribute('title')).toBe('Accurate. A 2017 study agrees.');
    expect(screen.getByRole('button', { name: 'Fact Check 2' }).getAttribute('title')).toBe('The cited figure is off by a factor of ten.');
    expect(screen.getByRole('button', { name: 'Fact Check 3' }).getAttribute('title')).toBe('Fact Check 3');
    // the section heading keeps its label
    expect(screen.getByRole('button', { name: 'Fact Check' }).getAttribute('title')).toBe('Fact Check');
  });
});
