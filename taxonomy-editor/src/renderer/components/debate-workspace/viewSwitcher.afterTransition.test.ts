// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2609: a link that switched the view lands on its item after the flip has finished, not while it plays.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { after } = vi.hoisted(() => ({ after: vi.fn() }));
vi.mock('./viewTransition', () => ({ afterViewTransition: after }));

import { whenEntryMounted, goToReport } from './viewSwitcher';

beforeEach(() => { vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] }); after.mockReset(); });
afterEach(() => { document.body.innerHTML = ''; vi.useRealTimers(); });

describe('the landing waits for the view transition', () => {
  it('whenEntryMounted runs `then` only when the transition hook releases it', () => {
    const el = document.createElement('div'); el.id = 'debate-entry-e1'; document.body.appendChild(el);
    const then = vi.fn();
    whenEntryMounted('e1', then);
    vi.advanceTimersByTime(40);
    expect(after).toHaveBeenCalledTimes(1);
    expect(then).not.toHaveBeenCalled();
    after.mock.calls[0][0]();
    expect(then).toHaveBeenCalledWith(el);
  });
  it('goToReport scrolls only when the transition hook releases it', () => {
    const el = document.createElement('div'); el.id = 'synthesis-v2-top'; document.body.appendChild(el);
    const scroll = vi.fn();
    goToReport(scroll);
    vi.advanceTimersByTime(40);
    expect(scroll).not.toHaveBeenCalled();
    after.mock.calls[0][0]();
    expect(scroll).toHaveBeenCalledWith(el);
  });
});
