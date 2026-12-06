// t/1318 / t/1345: the How tabs' arrow keys wrap around (Quality survivor on #6057: ArrowRight wrap).

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { HowTabs } from './HowTabs';

describe('HowTabs keyboard wrap (t/1345)', () => {
  it('ArrowRight from the last tab wraps to the first, ArrowLeft from the first wraps to the last', () => {
    const onSelect = vi.fn();
    const { rerender } = render(<HowTabs entryId="e1" activeTier="claims" claimCount={2} onSelect={onSelect} />);
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Claims (2)' }), { key: 'ArrowRight' });
    expect(onSelect).toHaveBeenLastCalledWith('reasoning');
    expect(screen.getByRole('tab', { name: 'Plan' })).toHaveFocus();

    onSelect.mockClear();
    rerender(<HowTabs entryId="e1" activeTier="reasoning" claimCount={2} onSelect={onSelect} />);
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Plan' }), { key: 'ArrowLeft' });
    expect(onSelect).toHaveBeenLastCalledWith('claims');
    expect(screen.getByRole('tab', { name: 'Claims (2)' })).toHaveFocus();
  });

  it('an arrow onto the already-selected tab does not reselect it', () => {
    const onSelect = vi.fn();
    render(<HowTabs entryId="e1" activeTier="reasoning" claimCount={0} onSelect={onSelect} />);
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Plan' }), { key: 'Home' });
    expect(onSelect).not.toHaveBeenCalled();
  });
});
