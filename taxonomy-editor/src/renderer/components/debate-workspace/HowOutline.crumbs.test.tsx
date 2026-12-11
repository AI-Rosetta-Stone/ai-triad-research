// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1853: every How (details) crumb acts: the view, the item and the open entry each scroll back to the top, in-page.
import { describe, it, expect, vi } from 'vitest';
import { howCrumbs, type HowOutlineModel } from './HowOutline';

const model: HowOutlineModel = {
  current: 'transcript', onOpen: vi.fn(), entryLabel: 'S7 · Safetyist',
  entries: [{ kind: 'item', key: 'transcript', id: 'transcript', label: 'Transcript (3 stmts)', crumb: 'Transcript', group: 'debate' }],
};

describe('howCrumbs: every crumb acts (t/1853)', () => {
  it('the view, the item and the open entry crumb all scroll back to the top', () => {
    const top = vi.fn();
    const c = howCrumbs(model, 'How (details)', top);
    expect(c.map(x => x.text)).toEqual(['How (details)', 'Transcript', 'S7 · Safetyist']);
    expect(c.map(x => typeof x.onSelect)).toEqual(['function', 'function', 'function']);
    c.forEach(x => x.onSelect!());
    expect(top).toHaveBeenCalledTimes(3);
  });
});
