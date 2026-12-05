import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { PovShortLabel } from './PovShortLabel';

describe('PovShortLabel (t/1189 follow-up)', () => {
  it('shows the short form, with the full name as a hover title and as text a screen reader reads', () => {
    const { container } = render(<PovShortLabel short="Acc" full="Accelerationist" />);
    expect(container.querySelector('.pov-short-label')).toHaveAttribute('title', 'Accelerationist');
    expect(screen.getByText('Accelerationist')).toBeInTheDocument();
    expect(container.querySelector('[aria-hidden="true"]')).toHaveTextContent('Acc');
  });
});
