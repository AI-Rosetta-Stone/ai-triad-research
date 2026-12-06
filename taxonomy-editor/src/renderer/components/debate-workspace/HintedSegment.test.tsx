import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { HintedSegment } from './HintedSegment';

describe('HintedSegment (t/1430)', () => {
  it('carries the hint as aria-description and shows it as a card on hover, hiding it on leave (after the grace) and on Escape', async () => {
    render(<HintedSegment hint="Read each statement as it was written." role="radio" aria-checked>Statement</HintedSegment>);
    const b = screen.getByRole('radio', { name: 'Statement' });
    expect(b.getAttribute('aria-description')).toBe('Read each statement as it was written.');
    expect(document.querySelector('.toolbar-hint')).toBeNull();
    fireEvent.mouseEnter(b);
    expect(document.querySelector('.toolbar-hint')?.textContent).toBe('Read each statement as it was written.');
    fireEvent.mouseLeave(b);
    await waitFor(() => expect(document.querySelector('.toolbar-hint')).toBeNull()); // the hook's pointer grace (WCAG 1.4.13)
    fireEvent.mouseEnter(b);
    fireEvent.keyDown(b, { key: 'Escape' });
    expect(document.querySelector('.toolbar-hint')).toBeNull();
  });

  const focusVisible = (value: boolean) => {
    const real = Element.prototype.matches;
    vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, sel: string) {
      return sel === ':focus-visible' ? value : real.call(this, sel);
    });
  };
  afterEach(() => vi.restoreAllMocks());

  it('shows the card on KEYBOARD focus and hides it on blur (not on a mouse-click focus)', () => {
    focusVisible(true);
    render(<HintedSegment hint="Hint." role="radio" aria-checked>Why</HintedSegment>);
    const b = screen.getByRole('radio', { name: 'Why' });
    fireEvent.focus(b);
    expect(document.querySelector('.toolbar-hint')?.textContent).toBe('Hint.');
    fireEvent.blur(b);
    expect(document.querySelector('.toolbar-hint')).toBeNull();
    vi.restoreAllMocks();
    focusVisible(false);
    fireEvent.focus(b);
    expect(document.querySelector('.toolbar-hint')).toBeNull();
  });

  it('the card sits below the button (not to its right)', () => {
    render(<HintedSegment hint="Hint." role="radio" aria-checked>Why</HintedSegment>);
    fireEvent.mouseEnter(screen.getByRole('radio', { name: 'Why' }));
    expect(document.querySelector('.toolbar-hint')?.classList.contains('toolbar-hint-below')).toBe(true);
  });

  it("still calls the CALLER's onKeyDown (the radiogroup's arrow keys), and Escape dismisses the card without swallowing it", () => {
    focusVisible(true);
    const onKeyDown = vi.fn();
    render(<HintedSegment hint="Hint." role="radio" aria-checked onKeyDown={onKeyDown}>Why</HintedSegment>);
    const b = screen.getByRole('radio', { name: 'Why' });
    fireEvent.keyDown(b, { key: 'ArrowRight' });
    expect(onKeyDown).toHaveBeenCalledTimes(1);
    expect(onKeyDown.mock.calls[0][0].key).toBe('ArrowRight');
    fireEvent.focus(b);
    fireEvent.keyDown(b, { key: 'Escape' });
    expect(document.querySelector('.toolbar-hint')).toBeNull();
    expect(onKeyDown).toHaveBeenCalledTimes(2);
  });
});
