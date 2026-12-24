// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node

/** t/3096: lineage info is never one copy for everyone. The read follows the caller's session branch, so each caller gets their own answer, and a promote shows on the next read. */

import { describe, it, expect, afterEach } from 'vitest';
import { getBackend, setBackend, readLineageEnrichments } from '../storage/fileIO.js';
import type { StorageBackend } from '../storage/storageBackend.js';

const original = getBackend();
const file = (category: string) => JSON.stringify({ topic: { category, description: `${category} text` } });
const frequency = (r: Record<string, unknown>) => (r.topic as { frequency: string }).frequency;

/** A backend whose answer depends on who is asking, as a session branch does. */
let caller: 'main' | 'branch' = 'main';
const texts = { main: file('merged'), branch: file('unmerged') };
const fake = () => ({ readFile: async () => texts[caller] }) as unknown as StorageBackend;

afterEach(() => { setBackend(original); caller = 'main'; texts.main = file('merged'); });

describe('readLineageEnrichments and session branches (t/3096)', () => {
  it.each([['main', 'branch'], ['branch', 'main']] as const)('%s first then %s: each gets its own answer', async (first, second) => {
    setBackend(fake());
    const seen: Record<string, string> = {};
    for (const who of [first, second, first]) { caller = who; seen[who] = frequency(await readLineageEnrichments()); }
    expect(seen).toEqual({ main: 'Category: merged', branch: 'Category: unmerged' });
  });

  it('a promote is visible on the next read', async () => {
    setBackend(fake());
    expect(frequency(await readLineageEnrichments())).toBe('Category: merged');
    texts.main = file('promoted');
    expect(frequency(await readLineageEnrichments())).toBe('Category: promoted');
  });

  it('the same text is parsed once', async () => {
    setBackend(fake());
    expect(await readLineageEnrichments()).toBe(await readLineageEnrichments());
  });
});
