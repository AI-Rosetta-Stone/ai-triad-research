// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { citedItemsFor, readAboutRefs } from './claimItems.js';
import { classifyClaimsPrompt, extractClaimsPrompt } from './prompts.js';

const NODES = [
  { id: 'saf-beliefs-001', label: 'Opaque models', description: 'A Belief that models are opaque. It goes on.\nEncompasses: x', category: 'Beliefs' },
  { id: 'sit-001', label: 'A situation', description: 'Something happening.' },
];
const ITEMS = citedItemsFor(['saf-beliefs-001', 'sit-001', 'saf-beliefs-001', 'unknown'], NODES);

describe('claim items (t/3550)', () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { warn = vi.spyOn(console, 'warn').mockImplementation(() => {}); });
  afterEach(() => { warn.mockRestore(); });

  it('offers each cited item once, and no situation', () => {
    expect(ITEMS.map(i => i.id)).toEqual(['saf-beliefs-001']);
  });

  it.each([
    ['extract', (items?: typeof ITEMS) => extractClaimsPrompt('S', 'safetyist', [], undefined, 'T', false, undefined, items)],
    ['classify', (items?: typeof ITEMS) => classifyClaimsPrompt('S', 'safetyist', [{ claim: 'c', targets: [] }], [], undefined, false, undefined, items)],
  ])('%s prompt lists the items, and is unchanged without any', (_name, build) => {
    expect(build(ITEMS)).toContain('saf-beliefs-001: Opaque models — A Belief that models are opaque.\n');
    expect(build(ITEMS)).toContain('"about_items"');
    expect(build([])).toBe(build(undefined));
    expect(build(undefined)).not.toContain('about_items');
  });

  it('keeps only cited ids, and tells a missing answer from an empty one', () => {
    expect(readAboutRefs(['saf-beliefs-001', 'saf-beliefs-999'], ['saf-beliefs-001'], 'c')).toEqual(['saf-beliefs-001']);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(readAboutRefs([], ['saf-beliefs-001'], 'c')).toEqual([]);
    expect(readAboutRefs(undefined, ['saf-beliefs-001'], 'c')).toBeUndefined();
    expect(readAboutRefs(undefined, [], 'c')).toEqual([]);
    expect(readAboutRefs(['saf-beliefs-001'], undefined, 'c')).toBeUndefined();
  });
});
