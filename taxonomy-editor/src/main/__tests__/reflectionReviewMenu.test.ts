// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi } from 'vitest';
import { pastEditMenuItems } from '../reflectionReviewMenu.js';

describe('pastEditMenuItems (t/3581)', () => {
  it.each([[[]], [['run.decisions.json', 'notes.txt']]])('offers nothing without a run: %j', (files) => {
    expect(pastEditMenuItems(files, vi.fn())).toEqual([]);
  });

  it('offers the screen when there is a run, and sends the page the event', () => {
    const send = vi.fn();
    const [item] = pastEditMenuItems(['r1.json', 'r1.decisions.json'], send);
    expect(item!.label).toBe('Past reflection edits');
    (item!.click as () => void)();
    expect(send).toHaveBeenCalledWith('open-past-edit-review');
  });
});
