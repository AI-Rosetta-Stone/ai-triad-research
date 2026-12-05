import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { PovShortLegend } from './PovShortLegend';

describe('PovShortLegend (t/1189 follow-up)', () => {
  it('spells out the three short forms in one visible line', () => {
    render(<PovShortLegend />);
    expect(screen.getByText('Acc Accelerationist, Saf Safetyist, Skp Skeptic')).toBeInTheDocument();
  });
});
