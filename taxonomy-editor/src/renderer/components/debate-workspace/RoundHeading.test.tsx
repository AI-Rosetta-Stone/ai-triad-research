// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, renderHook } from '@testing-library/react';

const restore = vi.fn();
const capture = vi.fn(() => restore);
vi.mock('./holdScrollAnchor', () => ({ captureScrollAnchor: () => capture() }));

import { RoundHeading, useRoundHeadings } from './RoundHeading';

const t = (id: string, speaker: string) => ({ id, type: 'statement', speaker });
const debate = { transcript: [t('d1', 'acc'), t('d2', 'saf'), t('d3', 'acc')] };
beforeEach(() => { restore.mockClear(); capture.mockClear(); });

describe('RoundHeading (t/2336)', () => {
  it('is a real heading element carrying the outline target attribute, plain text', () => {
    const { container } = render(<RoundHeading entryId="d3" text="Round 2: <b>x</b>" />);
    const h = container.querySelector('h3') as HTMLElement;
    expect(h.getAttribute('data-round-heading-for')).toBe('d3');
    expect(h.textContent).toBe('Round 2<b>x</b>');
    expect(h.querySelector('b')).toBeNull();
  });

  it('puts the number in a kicker and the round title after it; an untitled round is the kicker alone (t/2711)', () => {
    const { container, rerender } = render(<RoundHeading entryId="d3" text="Round 2: Who bears the cost" />);
    const h = container.querySelector('h3') as HTMLElement;
    expect(h.id).toBe('debate-round-d3');
    expect(h.getAttribute('tabindex')).toBe('-1');
    expect(h.querySelector('.debate-round-kicker')?.textContent).toBe('Round 2');
    expect(h.querySelector('.debate-round-title')?.textContent).toBe('Who bears the cost');
    rerender(<RoundHeading entryId="d3" text="Round 2" />);
    expect(container.querySelector('.debate-round-title')).toBeNull();
    expect(container.querySelector('.debate-round-kicker')?.textContent).toBe('Round 2');
  });

  it('renders nothing without text (a debate with no stored titles)', () => {
    expect(render(<RoundHeading entryId="d1" />).container.innerHTML).toBe('');
  });
});

describe('useRoundHeadings (t/2336)', () => {
  it('holds the reader\'s place once, when the first headings arrive in a debate already on screen', () => {
    const none = new Map<string, string>();
    const { rerender, result } = renderHook(({ titles }) => useRoundHeadings(debate, titles), { initialProps: { titles: none as ReadonlyMap<string, string> } });
    expect(result.current.size).toBe(0);
    expect(capture).not.toHaveBeenCalled();
    rerender({ titles: new Map([['d1', 'Who bears the cost']]) });
    expect(result.current.get('d1')).toBe('Round 1: Who bears the cost');
    expect(capture).toHaveBeenCalledTimes(1);
    expect(restore).toHaveBeenCalledTimes(1);
    rerender({ titles: new Map([['d1', 'Who bears the cost'], ['d3', 'More']]) });
    expect(capture).toHaveBeenCalledTimes(1);
  });

  it('a debate with no debate yet has no headings', () => {
    const { result } = renderHook(() => useRoundHeadings(null, new Map([['d1', 'x']])));
    expect(result.current.size).toBe(0);
  });
});
