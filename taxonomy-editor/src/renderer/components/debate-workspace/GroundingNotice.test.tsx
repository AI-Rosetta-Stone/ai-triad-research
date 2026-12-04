// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1175 (t/1170#2): which grounding values show what.

import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { GroundingNotice, groundingOf, NO_WEB_SOURCES_TEXT, FALLBACK_SOURCES_TEXT } from './GroundingNotice';

describe('GroundingNotice', () => {
  it("'none' shows one role=note line in either view", () => {
    for (const advanced of [false, true]) {
      const { unmount } = render(<GroundingNotice grounding="none" advanced={advanced} />);
      expect(screen.getAllByRole('note')).toHaveLength(1);
      expect(screen.getByRole('note').textContent).toContain(NO_WEB_SOURCES_TEXT);
      unmount();
    }
  });

  it("'tavily' shows nothing in the Simple view and the muted label in the Advanced view (not a note)", () => {
    const { container, rerender } = render(<GroundingNotice grounding="tavily" />);
    expect(container.textContent).toBe('');
    rerender(<GroundingNotice grounding="tavily" advanced />);
    expect(screen.getByText(FALLBACK_SOURCES_TEXT)).toBeTruthy();
    expect(screen.queryByRole('note')).toBeNull();
  });

  it("'google' and an absent value show nothing, in either view; absent is not read as 'none'", () => {
    for (const g of ['google', undefined] as const) {
      for (const advanced of [false, true]) {
        const { container, unmount } = render(<GroundingNotice grounding={g} advanced={advanced} />);
        expect(container.textContent).toBe('');
        unmount();
      }
    }
  });

  it('groundingOf narrows the server value and treats anything else as absent', () => {
    expect(groundingOf('none')).toBe('none');
    expect(groundingOf('tavily')).toBe('tavily');
    expect(groundingOf('google')).toBe('google');
    expect(groundingOf('bing')).toBeUndefined();
    expect(groundingOf(undefined)).toBeUndefined();
    expect(groundingOf(null)).toBeUndefined();
  });
});
