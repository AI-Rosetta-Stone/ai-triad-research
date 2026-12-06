// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1430: the shared hint hook: card on hover and on keyboard focus, gone on leave, blur and Escape; 'below' placement.

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { useRailHint, type RailHintPlacement } from './useRailHint';

function Probe({ hint, placement }: { hint?: string; placement?: RailHintPlacement }) {
  const h = useRailHint(hint, placement);
  return <button {...h.handlers}>Go{h.card}</button>;
}

const focusVisible = (value: boolean) => {
  const real = Element.prototype.matches;
  vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, sel: string) {
    return sel === ':focus-visible' ? value : real.call(this, sel);
  });
};

describe('useRailHint', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it('shows on hover and hides on leave', () => {
    render(<Probe hint="Do the thing" />);
    const b = screen.getByRole('button');
    fireEvent.mouseEnter(b);
    expect(document.querySelector('.toolbar-hint')?.textContent).toBe('Do the thing');
    fireEvent.mouseLeave(b);
    act(() => { vi.advanceTimersByTime(200); });
    expect(document.querySelector('.toolbar-hint')).toBeNull();
  });

  it('keeps the card while the pointer moves onto it, hides when it leaves the card (WCAG 1.4.13 hoverable)', () => {
    render(<Probe hint="Do the thing" />);
    const b = screen.getByRole('button');
    fireEvent.mouseEnter(b);
    fireEvent.mouseLeave(b);
    act(() => { vi.advanceTimersByTime(100); });                       // still inside the 150 ms grace: a 0 ms grace would already have hidden it
    expect(document.querySelector('.toolbar-hint')).not.toBeNull();
    fireEvent.mouseEnter(document.querySelector('.toolbar-hint')!);
    act(() => { vi.advanceTimersByTime(500); });
    expect(document.querySelector('.toolbar-hint')).not.toBeNull();
    fireEvent.mouseLeave(document.querySelector('.toolbar-hint')!);
    act(() => { vi.advanceTimersByTime(200); });
    expect(document.querySelector('.toolbar-hint')).toBeNull();
  });

  it('clears its grace timer on unmount', () => {
    const clear = vi.spyOn(globalThis, 'clearTimeout');
    const { unmount } = render(<Probe hint="Do the thing" />);
    const b = screen.getByRole('button');
    fireEvent.mouseEnter(b);
    fireEvent.mouseLeave(b);   // timer pending
    clear.mockClear();
    unmount();
    expect(clear).toHaveBeenCalled();
  });

  it('Escape anywhere dismisses a card shown by hover alone (WCAG 1.4.13 dismissible)', () => {
    render(<Probe hint="Do the thing" />);
    fireEvent.mouseEnter(screen.getByRole('button'));
    expect(document.querySelector('.toolbar-hint')).not.toBeNull();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(document.querySelector('.toolbar-hint')).toBeNull();
  });

  it('keeps the card at least 8px inside the viewport edge', () => {
    render(<Probe hint="Under it" placement="below" />);
    const b = screen.getByRole('button');
    b.getBoundingClientRect = () => ({ left: 0, right: 40, top: 10, bottom: 30, width: 40, height: 20, x: 0, y: 10, toJSON: () => ({}) });
    fireEvent.mouseEnter(b);
    const card = document.querySelector('.toolbar-hint') as HTMLElement;
    expect(card.style.left).toBe('8px');
    expect(card.style.maxWidth).toBe(`${window.innerWidth - 16}px`); // the width is capped so the right edge keeps its 8px too
  });

  it('a mouse-click focus (not focus-visible) shows no card', () => {
    focusVisible(false);
    render(<Probe hint="Do the thing" />);
    fireEvent.focus(screen.getByRole('button'));
    expect(document.querySelector('.toolbar-hint')).toBeNull();
  });

  it('shows on keyboard focus, hides on Escape and blur', () => {
    focusVisible(true);
    render(<Probe hint="Do the thing" />);
    const b = screen.getByRole('button');
    fireEvent.focus(b);
    expect(document.querySelector('.toolbar-hint')).not.toBeNull();
    fireEvent.keyDown(b, { key: 'Escape' });
    expect(document.querySelector('.toolbar-hint')).toBeNull();
    fireEvent.focus(b);
    fireEvent.blur(b);
    expect(document.querySelector('.toolbar-hint')).toBeNull();
  });

  it('no hint, no card; the card is aria-hidden and "below" adds its class', () => {
    const { rerender } = render(<Probe />);
    fireEvent.mouseEnter(screen.getByRole('button'));
    expect(document.querySelector('.toolbar-hint')).toBeNull();
    rerender(<Probe hint="Under it" placement="below" />);
    fireEvent.mouseEnter(screen.getByRole('button'));
    const card = document.querySelector('.toolbar-hint');
    expect(card?.getAttribute('aria-hidden')).toBe('true');
    expect(card?.classList.contains('toolbar-hint-below')).toBe(true);
  });
});
