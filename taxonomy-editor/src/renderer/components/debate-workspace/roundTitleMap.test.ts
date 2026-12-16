// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import { roundTitleMap } from './roundTitleMap';

describe('roundTitleMap (t/2253)', () => {
  it('maps each cycle-start entry id to its trimmed title', () => {
    const m = roundTitleMap({ items: [{ entry_id: 'e1', title: ' Ledger of delays ' }, { entry_id: 'e4', title: 'An outside\n body' }] });
    expect([...m]).toEqual([['e1', 'Ledger of delays'], ['e4', 'An outside body']]);
  });
  it('ignores absent, malformed and blank items and cuts a long title at 80 characters', () => {
    expect(roundTitleMap(undefined).size).toBe(0);
    expect(roundTitleMap({ items: null }).size).toBe(0);
    expect(roundTitleMap({ items: 'x' as never }).size).toBe(0);
    const m = roundTitleMap({ items: [{ entry_id: 1, title: 'a' }, { entry_id: 'e', title: 5 }, { entry_id: 'b', title: '   ' }, { entry_id: 'c', title: 'x'.repeat(200) }, null as never] });
    expect([...m.keys()]).toEqual(['c']);
    expect(m.get('c')).toHaveLength(80);
  });
});
