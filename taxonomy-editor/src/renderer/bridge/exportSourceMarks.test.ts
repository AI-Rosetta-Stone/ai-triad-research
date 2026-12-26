// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, expect, it, vi } from 'vitest';
import { withSourceMarks } from './exportSourceMarks';

const options = { includeReasoning: false };

describe('withSourceMarks (t/3305)', () => {
  it('adds the marks to a readable format', async () => {
    const read = vi.fn(async () => ({ status: 'marks' as const, noSourceNodeIds: ['a'], citedDocumentCounts: { b: 1 } }));
    expect(await withSourceMarks('markdown', read, options)).toEqual({ ...options, sourceMarks: { noSourceNodeIds: ['a'], citedDocumentCounts: { b: 1 } } });
  });

  it('reads nothing for JSON', async () => {
    const read = vi.fn();
    expect(await withSourceMarks('json', read, options)).toBe(options);
    expect(read).not.toHaveBeenCalled();
  });

  it.each([
    ['marks are off', async () => ({ status: 'off' as const })],
    ['it cannot tell', async () => ({ status: 'cannot-tell' as const })],
    ['the read fails', async () => { throw new Error('no'); }],
  ])('exports without marks when %s', async (_name, read) => {
    expect(await withSourceMarks('pdf', read, options)).toBe(options);
  });
});
