// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Mutation pin (Quality, t/1936): WebHistory.canGoBack is `state.v === 1 && (state.idx ?? 0) > 0`. The first entry (idx 0) has nothing behind it.

// @vitest-environment jsdom

import { describe, it, expect, beforeEach } from 'vitest';
import { WebHistory } from '../navHistory';

describe('WebHistory.canGoBack', () => {
  let history: WebHistory;
  beforeEach(() => {
    sessionStorage.clear();
    window.history.replaceState(null, '', '/');
    history = new WebHistory();
  });

  it('is false on the first entry (idx 0)', () => {
    window.history.replaceState({ v: 1, idx: 0 }, '', '/a');
    expect(history.canGoBack()).toBe(false);
  });

  it('is false when the entry has no idx (treated as 0)', () => {
    window.history.replaceState({ v: 1 }, '', '/a');
    expect(history.canGoBack()).toBe(false);
  });

  it('is true from idx 1 on', () => {
    window.history.replaceState({ v: 1, idx: 1 }, '', '/a');
    expect(history.canGoBack()).toBe(true);
  });

  it('is false for an entry this class did not write (no v:1 state)', () => {
    window.history.replaceState({ idx: 3 }, '', '/a');
    expect(history.canGoBack()).toBe(false);
  });
});
