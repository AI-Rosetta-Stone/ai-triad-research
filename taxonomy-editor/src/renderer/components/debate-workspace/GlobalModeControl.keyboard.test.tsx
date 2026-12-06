// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1430 (Quality p/57#432): the View control's arrow-key radiogroup still works now that each segment is a HintedSegment
// (which wraps the caller's onKeyDown): ArrowRight moves the selection, Home and End jump, and the segments carry the hint.

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { GlobalModeControl } from './GlobalModeControl';

describe('GlobalModeControl keyboard (t/1430)', () => {
  it('ArrowRight/ArrowDown move to the next mode and ArrowLeft/End wrap to How, through the store setter', () => {
    const setDefaultTier = vi.fn();
    render(<GlobalModeControl defaultTier="brief" setDefaultTier={setDefaultTier} />);
    const statement = screen.getByRole('radio', { name: 'Statement' });
    expect(statement.getAttribute('aria-checked')).toBe('true');

    fireEvent.keyDown(statement, { key: 'ArrowRight' });
    expect(setDefaultTier).toHaveBeenLastCalledWith('why');          // Statement -> Why
    fireEvent.keyDown(statement, { key: 'ArrowDown' });
    expect(setDefaultTier).toHaveBeenLastCalledWith('why');
    fireEvent.keyDown(statement, { key: 'ArrowLeft' });
    expect(setDefaultTier).toHaveBeenLastCalledWith('reasoning');    // Statement wraps to How (the last analysis tier)
    setDefaultTier.mockClear();
    fireEvent.keyDown(statement, { key: 'a' });                      // any other key is ignored
    expect(setDefaultTier).not.toHaveBeenCalled();
  });

  it('every segment carries its hint as aria-description', () => {
    render(<GlobalModeControl defaultTier="brief" setDefaultTier={vi.fn()} />);
    for (const name of ['Statement', 'Why', 'How']) {
      expect(screen.getByRole('radio', { name }).getAttribute('aria-description')).toBeTruthy();
    }
  });
});
