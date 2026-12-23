// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2906: the source routes limit each caller. A Sources row asks a few cards at a time, waits a 429's Retry-After and asks again, and never keeps a 429 as 'no card'.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useRef } from 'react';
import { render, screen, act } from '@testing-library/react';

const { getSourceCard } = vi.hoisted(() => ({ getSourceCard: vi.fn() }));
vi.mock('@bridge', () => ({ api: { getSourceCard } }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

import { useSourceCard, resetSourceCardCache, MAX_CONCURRENT_CARDS, SourceOneLiner, DETAILS_WAITING, useSeen } from './SourceCardDetails';

const CARD = (id: string) => ({ available: true, id, title: id, authors: [], date_published: '2025-01-01', url: null, source_type: 'paper', one_liner: `line ${id}` });
const limited = (retryAfterS?: number) => Object.assign(new Error('429'), { httpStatus: 429, ...(retryAfterS === undefined ? {} : { retryAfterS }) });

function Row({ id, when = true }: { id: string; when?: boolean }) {
  const { state, retry } = useSourceCard(id, when);
  return <><span data-testid={`row-${id}`}>{state.status === 'ready' ? (state.card ? state.card.one_liner : 'no card') : state.status}</span><SourceOneLiner state={state} retry={retry} /></>;
}

beforeEach(() => { resetSourceCardCache(); getSourceCard.mockReset(); vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('Sources cards under a per-caller limit (t/2906)', () => {
  it('a 429 waits its Retry-After and asks again; the card then shows', async () => {
    getSourceCard.mockRejectedValueOnce(limited(7)).mockResolvedValueOnce(CARD('a'));
    render(<Row id="a" />);
    await act(async () => { await vi.advanceTimersByTimeAsync(6_000); });
    expect(getSourceCard).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(1_500); });
    expect(getSourceCard).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('row-a').textContent).toBe('line a');
  });

  it('a limit that does not lift ends as a failure (Retry), never as "no card", and is not kept', async () => {
    getSourceCard.mockRejectedValue(limited(1));
    render(<Row id="b" />);
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(getSourceCard).toHaveBeenCalledTimes(3); // the first ask and two retries
    expect(screen.getByTestId('row-b').textContent).toBe('failed');
    getSourceCard.mockReset().mockResolvedValue(CARD('b'));
    render(<Row id="b" />); // a new row asks again: the failure was not cached
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(getSourceCard).toHaveBeenCalledTimes(1);
  });

  it('asks at most MAX_CONCURRENT_CARDS at once and still gets every card', async () => {
    let inFlight = 0, peak = 0;
    getSourceCard.mockImplementation(async (id: string) => {
      inFlight += 1; peak = Math.max(peak, inFlight);
      await new Promise(r => setTimeout(r, 100));
      inFlight -= 1;
      return CARD(id);
    });
    const ids = Array.from({ length: 8 }, (_, i) => `d${i}`);
    render(<>{ids.map(id => <Row key={id} id={id} />)}</>);
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(peak).toBe(MAX_CONCURRENT_CARDS);
    for (const id of ids) expect(screen.getByTestId(`row-${id}`).textContent).toBe(`line ${id}`);
  });

  // t/2909
  it('a row waiting out a rate limit says so, and the message goes when the card arrives', async () => {
    getSourceCard.mockRejectedValueOnce(limited(7)).mockResolvedValueOnce(CARD('w'));
    render(<Row id="w" />);
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(screen.getByText(DETAILS_WAITING)).toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(7_500); });
    expect(screen.queryByText(DETAILS_WAITING)).toBeNull();
    expect(screen.getByTestId('row-w').textContent).toBe('line w');
  });

  it('a row that has not been on screen asks nothing; it asks when it is', async () => {
    getSourceCard.mockResolvedValue(CARD('v'));
    const { rerender } = render(<Row id="v" when={false} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(getSourceCard).not.toHaveBeenCalled();
    rerender(<Row id="v" when />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(getSourceCard).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('row-v').textContent).toContain('line v');
  });

  it('useSeen is false until the element intersects, then stays true (a fake IntersectionObserver)', async () => {
    let fire: (entries: Array<{ isIntersecting: boolean }>) => void = () => {};
    class FakeIO { constructor(cb: (e: Array<{ isIntersecting: boolean }>) => void) { fire = cb; } observe() {} disconnect() {} }
    vi.stubGlobal('IntersectionObserver', FakeIO);
    function Probe() { const ref = useRef<HTMLDivElement>(null); const seen = useSeen(ref); return <div ref={ref} data-testid="probe">{String(seen)}</div>; }
    render(<Probe />);
    expect(screen.getByTestId('probe').textContent).toBe('false');
    await act(async () => { fire([{ isIntersecting: false }]); });
    expect(screen.getByTestId('probe').textContent).toBe('false');
    await act(async () => { fire([{ isIntersecting: true }]); });
    expect(screen.getByTestId('probe').textContent).toBe('true');
    vi.unstubAllGlobals();
  });
});
