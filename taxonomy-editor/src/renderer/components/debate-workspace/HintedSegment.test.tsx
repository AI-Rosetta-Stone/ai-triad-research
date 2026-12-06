import { describe, it, expect } from 'vitest';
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
});
