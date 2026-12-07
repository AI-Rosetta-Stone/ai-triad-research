import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { PovShortLabel } from './PovShortLabel';

describe('PovShortLabel (t/1189 follow-up)', () => {
  it('shows the short form, with the full name as a hover title and as text a screen reader reads', () => {
    const { container } = render(<PovShortLabel short="Acc" full="Accelerationist" />);
    expect(container.querySelector('.pov-short-label')).toHaveAttribute('title', 'Accelerationist');
    expect(screen.getByText('Accelerationist')).toBeInTheDocument();
    expect(container.querySelector('.pov-short-label > span')).toHaveTextContent('Acc');
  });

  // t/1451 (Design, WCAG 2.5.3): the visible short code is part of the accessible name, so 'click Skp' works.
  it('keeps the visible short code in the accessible name, not hidden from assistive tech', () => {
    const { container } = render(<PovShortLabel short="Skp" full="Skeptic" />);
    expect(container.querySelector('[aria-hidden]')).toBeNull();
    expect(container.querySelector('.pov-short-label')?.textContent).toBe('Skp Skeptic');
  });
});
