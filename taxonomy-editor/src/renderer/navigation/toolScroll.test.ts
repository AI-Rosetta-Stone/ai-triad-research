// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { capturePaneScroll, clampScroll, restorePaneScroll } from './toolScroll';

function pane(scrollHeight: number, clientHeight: number, scrollTop = 0): HTMLElement {
  const el = document.createElement('div');
  el.className = 'tab-content';
  Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => scrollHeight });
  Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => clientHeight });
  el.scrollTop = scrollTop;
  el.scrollTo = vi.fn((arg?: ScrollToOptions | number) => { if (typeof arg === 'object' && arg?.top !== undefined) el.scrollTop = arg.top; }) as never;
  document.body.appendChild(el);
  return el;
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); document.body.innerHTML = ''; });

describe('clampScroll', () => {
  it('limits the target to what the content can scroll to, and never below 0', () => {
    expect(clampScroll(500, 1000, 400)).toBe(500);
    expect(clampScroll(900, 1000, 400)).toBe(600);
    expect(clampScroll(-10, 1000, 400)).toBe(0);
    expect(clampScroll(50, 300, 400)).toBe(0); // content shorter than the pane
  });
});

describe('capturePaneScroll', () => {
  it('reads the main pane scroll, 0 when there is no pane', () => {
    expect(capturePaneScroll()).toBe(0);
    pane(2000, 500, 740);
    expect(capturePaneScroll()).toBe(740);
  });
});

describe('restorePaneScroll', () => {
  it('scrolls once the content is tall enough to reach the target', () => {
    const el = pane(300, 500); // still loading: not tall enough
    restorePaneScroll(800);
    vi.advanceTimersByTime(300);
    expect(el.scrollTo).not.toHaveBeenCalled();
    Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => 2000 }); // the content arrived
    vi.advanceTimersByTime(200);
    expect(el.scrollTo).toHaveBeenCalledWith({ top: 800, behavior: 'auto' });
  });

  it('gives up waiting after a few seconds and scrolls to the end of what loaded (clamped)', () => {
    const el = pane(900, 500);
    restorePaneScroll(2000);
    vi.advanceTimersByTime(5000);
    expect(el.scrollTo).toHaveBeenCalledWith({ top: 400, behavior: 'auto' });
  });

  it('does nothing for a zero target', () => {
    const el = pane(2000, 500);
    restorePaneScroll(0);
    vi.advanceTimersByTime(5000);
    expect(el.scrollTo).not.toHaveBeenCalled();
  });

  it('the user scrolling meanwhile cancels the restore', () => {
    const el = pane(300, 500);
    restorePaneScroll(800);
    vi.advanceTimersByTime(150); // armed
    window.dispatchEvent(new Event('wheel'));
    Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => 2000 });
    vi.advanceTimersByTime(1000);
    expect(el.scrollTo).not.toHaveBeenCalled();
  });

  it('the returned function cancels it too', () => {
    const el = pane(2000, 500);
    const cancel = restorePaneScroll(800);
    cancel();
    vi.advanceTimersByTime(1000);
    expect(el.scrollTo).not.toHaveBeenCalled();
  });
});
