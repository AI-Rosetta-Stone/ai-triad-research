// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node

/**
 * t/1128 (RefactorerComplex, Quality p/122#8): followDuplicateOf's exact return values (null, never undefined) and each WARN
 * (object and text), pinned directly with a stubbed metadata reader. The #5873 tests in duplicateOfReaders.test.ts stay unchanged.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';

const warn = vi.hoisted(() => vi.fn());
vi.mock('../logger.js', async (orig) => {
  const real = await orig<typeof import('../logger.js')>();
  return { ...real, log: { ...real.log, server: { ...real.log.server, warn } } };
});

import { followDuplicateOf, clearDuplicateOfMemoForTests } from '../storage/sourceDuplicateOf.js';

const store = (files: Record<string, string | null>) => async (id: string): Promise<string | null> => (id in files ? files[id] : null);
const mark = (target: unknown) => JSON.stringify({ duplicate_of: target });

beforeEach(() => { clearDuplicateOfMemoForTests(); warn.mockClear(); });

describe('followDuplicateOf return values and WARNs (t/1128)', () => {
  it('a valid mark returns the canonical id and warns nothing', async () => {
    expect(await followDuplicateOf('copy', store({ copy: mark('canon'), canon: '{}' }))).toBe('canon');
    expect(warn).not.toHaveBeenCalled();
  });

  it('no metadata, no mark, an empty mark and a non-string mark return null without a warning', async () => {
    for (const files of [{}, { c: '{}' }, { c: mark('') }, { c: mark(5) }, { c: mark(null) }]) {
      clearDuplicateOfMemoForTests();
      expect(await followDuplicateOf('c', store(files))).toBeNull();
    }
    expect(warn).not.toHaveBeenCalled();
  });

  it('unreadable metadata warns with the error text and returns null', async () => {
    expect(await followDuplicateOf('c', store({ c: '{not json' }))).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toMatchObject({ docId: 'c' });
    expect(String(warn.mock.calls[0][0].err)).toContain('SyntaxError');
    expect(warn.mock.calls[0][1]).toBe('Source metadata unreadable while resolving duplicate_of; treating as no mark (t/1118)');
  });

  it('a self mark and an unsafe id warn "Invalid duplicate_of mark" and return null', async () => {
    for (const target of ['c', '../etc', 'a/b', '.', '..']) {
      clearDuplicateOfMemoForTests();
      warn.mockClear();
      expect(await followDuplicateOf('c', store({ [target]: '{}', c: mark(target) }))).toBeNull();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]).toEqual([{ docId: 'c', canonical: target }, 'Invalid duplicate_of mark (self or unsafe id); ignored (t/1118)']);
    }
  });

  it('a missing target warns and returns null', async () => {
    expect(await followDuplicateOf('c', store({ c: mark('gone') }))).toBeNull();
    expect(warn.mock.calls).toEqual([[{ docId: 'c', canonical: 'gone' }, 'duplicate_of target does not exist; the copy serves its own content (t/1118)']]);
  });

  it('a chain (target is itself a copy) warns and returns null, including a two-cycle', async () => {
    expect(await followDuplicateOf('c', store({ c: mark('b'), b: mark('z'), z: '{}' }))).toBeNull();
    expect(warn.mock.calls).toEqual([[{ docId: 'c', canonical: 'b' }, 'duplicate_of target is itself a copy (chain); not followed (t/1118)']]);
    warn.mockClear();
    clearDuplicateOfMemoForTests();
    expect(await followDuplicateOf('a', store({ a: mark('b'), b: mark('a') }))).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('a target whose own mark is empty, null or not a string is a valid canonical', async () => {
    for (const m of ['', null, 7]) {
      clearDuplicateOfMemoForTests();
      expect(await followDuplicateOf('c', store({ c: mark('t'), t: mark(m) }))).toBe('t');
    }
    expect(warn).not.toHaveBeenCalled();
  });

  it('an unreadable target is treated as present with no mark, after a warning', async () => {
    expect(await followDuplicateOf('c', store({ c: mark('t'), t: 'garbage' }))).toBe('t');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toMatchObject({ docId: 't' });
  });
});
