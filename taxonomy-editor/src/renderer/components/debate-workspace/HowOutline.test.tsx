// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1850 (Quality on #6622): the How (details) crumbs: view, item, and the open entry's label as the last crumb.
import { describe, it, expect, vi } from 'vitest';
import { howCrumbs, type HowOutlineModel } from './HowOutline';

const model = (over: Partial<HowOutlineModel> = {}): HowOutlineModel => ({
  current: 'transcript', onOpen: vi.fn(),
  entries: [
    { kind: 'item', key: 'theory', id: 'theory', label: 'Theory and Mechanisms', crumb: 'Theory and Mechanisms', group: null },
    { kind: 'item', key: 'transcript', id: 'transcript', label: 'Transcript (3 stmts)', crumb: 'Transcript', group: 'debate' },
  ],
  ...over,
});

describe('howCrumbs', () => {
  it('is the view, then the item without its count', () => {
    expect(howCrumbs(model(), 'How (details)', vi.fn()).map(c => c.text)).toEqual(['How (details)', 'Transcript']);
  });
  it('an open entry adds its label as the last crumb', () => {
    const c = howCrumbs(model({ entryLabel: 'S7 · Safetyist' }), 'How (details)', vi.fn());
    expect(c.map(x => x.text)).toEqual(['How (details)', 'Transcript', 'S7 · Safetyist']);
    expect(c[2].key).toBe('how-entry');
  });
  it('no entry label (null or absent) adds no crumb', () => {
    expect(howCrumbs(model({ entryLabel: null }), 'How (details)', vi.fn())).toHaveLength(2);
    expect(howCrumbs(model(), 'How (details)', vi.fn())).toHaveLength(2);
  });
  it('the view crumb is the one that acts (back to the top of the view)', () => {
    const top = vi.fn();
    howCrumbs(model(), 'How (details)', top)[0].onSelect?.();
    expect(top).toHaveBeenCalledTimes(1);
  });
});
