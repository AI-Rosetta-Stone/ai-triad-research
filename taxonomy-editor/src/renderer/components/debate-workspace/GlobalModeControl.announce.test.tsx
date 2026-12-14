// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2157 (Design t/2157#4): one polite live-region message per user switch of the toolbar's View.
import { describe, it, expect, vi } from 'vitest';
import { useState } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { GlobalModeControl } from './GlobalModeControl';

/** The store's role: the control is controlled, so the tier it is given follows what it sets. */
function Harness({ onSet }: { onSet: (t: string) => void }) {
  const [tier, setTier] = useState<'brief' | 'why' | 'reasoning'>('brief');
  return <GlobalModeControl defaultTier={tier} setDefaultTier={(t) => { onSet(t); setTier(t as 'brief' | 'why' | 'reasoning'); }} />;
}
const live = () => document.querySelector('[aria-live="polite"]')?.textContent;

describe('GlobalModeControl: announcing a View switch (t/2157)', () => {
  it('says nothing until the reader switches, then "Showing <mode> on all statements"', () => {
    const setDefaultTier = vi.fn();
    render(<Harness onSet={setDefaultTier} />);
    expect(live()).toBe('');
    fireEvent.click(screen.getByRole('radio', { name: 'Why' }));
    expect(setDefaultTier).toHaveBeenCalledWith('why');
    expect(live()).toBe('Showing Why on all statements');
    fireEvent.click(screen.getByRole('radio', { name: 'How' }));
    expect(live()).toBe('Showing How on all statements');
    fireEvent.click(screen.getByRole('radio', { name: 'Statement' }));
    expect(live()).toBe('Showing Statement on all statements');
  });
  it('choosing the segment that is already active announces nothing', () => {
    render(<GlobalModeControl defaultTier="why" setDefaultTier={vi.fn()} />);
    fireEvent.click(screen.getByRole('radio', { name: 'Why' }));
    expect(live()).toBe('');
  });
});
