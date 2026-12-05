// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1212: Diagnostics mode is turned off when the view leaves Advanced, and only then.

import { describe, it, expect, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useDiagnosticsAdvancedOnly } from './useDiagnosticsAdvancedOnly';

describe('useDiagnosticsAdvancedOnly', () => {
  it('turns Diagnostics off when the view goes from Advanced to Simple while it is on', () => {
    const toggle = vi.fn();
    const { rerender } = renderHook(({ adv }) => useDiagnosticsAdvancedOnly(adv, true, toggle), { initialProps: { adv: true } });
    expect(toggle).not.toHaveBeenCalled();
    rerender({ adv: false });
    expect(toggle).toHaveBeenCalledTimes(1);
  });
  it('does nothing in Advanced, whether Diagnostics is on or off', () => {
    const toggle = vi.fn();
    renderHook(() => useDiagnosticsAdvancedOnly(true, true, toggle));
    renderHook(() => useDiagnosticsAdvancedOnly(true, false, toggle));
    expect(toggle).not.toHaveBeenCalled();
  });
  it('does nothing in Simple when Diagnostics is already off (no toggle that would turn it on)', () => {
    const toggle = vi.fn();
    renderHook(() => useDiagnosticsAdvancedOnly(false, false, toggle));
    expect(toggle).not.toHaveBeenCalled();
  });
  it('opens in Simple with Diagnostics on (a saved state): turns it off at once', () => {
    const toggle = vi.fn();
    renderHook(() => useDiagnosticsAdvancedOnly(false, true, toggle));
    expect(toggle).toHaveBeenCalledTimes(1);
  });
});
