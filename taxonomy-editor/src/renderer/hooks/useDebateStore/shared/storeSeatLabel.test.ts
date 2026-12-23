// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2880: under another topic a seat is labelled by its own camp, even when the camp's key matches a built-in camp.

import { describe, it, expect, vi } from 'vitest';

vi.mock('./storeTopic', () => ({
  storeTopic: () => ({ id: 'water-rights', campKeys: ['skeptic'], camps: [{ key: 'skeptic', label: 'Irrigator' }] }),
}));

import { storeSeatLabel } from './storeSeatLabel';

describe('storeSeatLabel', () => {
  it("uses the topic's camp label, and the id when the topic has no such seat", () => {
    expect(storeSeatLabel('skeptic')).toBe('Irrigator');
    expect(storeSeatLabel('safetyist')).toBe('safetyist');
  });
});
