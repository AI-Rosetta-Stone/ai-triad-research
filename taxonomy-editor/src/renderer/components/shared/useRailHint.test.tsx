// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1430: the shared hint hook: card on hover and on keyboard focus, gone on leave, blur and Escape; 'below' placement.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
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
  afterEach(() => vi.restoreAllMocks());

  it('shows on hover and hides on leave', () => {
    render(<Probe hint="Do the thing" />);
    const b = screen.getByRole('button');
    fireEvent.mouseEnter(b);
    expect(document.querySelector('.toolbar-hint')?.textContent).toBe('Do the thing');
    fireEvent.mouseLeave(b);
    expect(document.querySelector('.toolbar-hint')).toBeNull();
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
