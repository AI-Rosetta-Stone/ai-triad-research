// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/1119 (t/1059 reader fix 1b, PI c-minus): the desktop readers `loadSummary`, `loadSnapshot` and
 * `resolveSourceDocument` follow a `duplicate_of` mark ONE hop, so a copy id returns the canonical
 * document's content. One test per reader, plus the invalid-mark and "cited as X, now Y" cases.
 * Same temp-data-root pattern as fileIO.duplicateOf.test.ts.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';

const hoisted = vi.hoisted(() => {
  const base = process.env.TEMP || process.env.TMPDIR || '/tmp';
  const root = `${base}/t1119-dup-readers-${process.pid}-${Date.now()}`;
  process.env.AI_TRIAD_DATA_ROOT = root;
  return { root };
});
const tfs = guardedFs(hoisted.root); // t/2240: every fixture write and delete is refused outside this test's temp root

vi.mock('electron', () => ({ app: { getAppPath: () => process.cwd(), isPackaged: false } }));

import { loadSummary, loadSnapshot, resolveSourceDocument, resolveDuplicateOfHop } from '../fileIO.js';
import { guardedFs } from '../../../../lib/electron-shared/__tests__/tempRootGuard.js';

let summariesDir: string;
let sourcesDir: string;

function writeDoc(id: string, opts: { meta?: Record<string, unknown>; snapshot?: string; summary?: unknown }): void {
  const dir = path.join(sourcesDir, id);
  tfs.mkdirSync(dir, { recursive: true });
  tfs.writeFileSync(path.join(dir, 'metadata.json'), JSON.stringify(opts.meta ?? { title: id }));
  if (opts.snapshot !== undefined) tfs.writeFileSync(path.join(dir, 'snapshot.md'), opts.snapshot);
  if (opts.summary !== undefined) tfs.writeFileSync(path.join(summariesDir, `${id}.json`), JSON.stringify(opts.summary));
}

beforeEach(() => {
  summariesDir = path.join(hoisted.root, 'summaries');
  sourcesDir = path.join(hoisted.root, 'sources');
  tfs.mkdirSync(summariesDir, { recursive: true });
  tfs.mkdirSync(sourcesDir, { recursive: true });
  writeDoc('canon-2026', { snapshot: 'CANONICAL TEXT', summary: { who: 'canonical' } });
  writeDoc('copy-2026', { meta: { title: 'copy', duplicate_of: 'canon-2026' }, snapshot: 'STALE COPY TEXT', summary: { who: 'stale copy' } });
});

afterEach(() => {
  tfs.rmSync(hoisted.root, { recursive: true, force: true });
});

describe('desktop readers follow duplicate_of one hop (t/1119)', () => {
  it('loadSummary: a copy id returns the canonical summary', () => {
    expect(loadSummary('copy-2026')).toEqual({ who: 'canonical' });
    expect(loadSummary('canon-2026')).toEqual({ who: 'canonical' });
  });

  it('loadSnapshot: a copy id returns the canonical text', () => {
    expect(loadSnapshot('copy-2026')).toBe('CANONICAL TEXT');
  });

  it('resolveSourceDocument: a copy id returns the canonical text and says "cited as X, now Y"', () => {
    expect(resolveSourceDocument('copy-2026')).toEqual({
      available: true, type: 'markdown', content: 'CANONICAL TEXT', citedAs: 'copy-2026', resolvedId: 'canon-2026',
    });
    expect(resolveSourceDocument('canon-2026')).toEqual({ available: true, type: 'markdown', content: 'CANONICAL TEXT' });
  });

  it('resolveDuplicateOfHop reports the move only when there was one', () => {
    expect(resolveDuplicateOfHop('copy-2026')).toEqual({ id: 'canon-2026', citedAs: 'copy-2026' });
    expect(resolveDuplicateOfHop('canon-2026')).toEqual({ id: 'canon-2026' });
  });

  it('an invalid mark (self, missing target, chain) is left as-is: the doc reads its own content', () => {
    writeDoc('self-2026', { meta: { duplicate_of: 'self-2026' }, snapshot: 'SELF' });
    writeDoc('orphan-2026', { meta: { duplicate_of: 'gone-2026' }, snapshot: 'ORPHAN' });
    writeDoc('chain-2026', { meta: { duplicate_of: 'copy-2026' }, snapshot: 'CHAIN' }); // copy-2026 is itself a copy
    expect(loadSnapshot('self-2026')).toBe('SELF');
    expect(loadSnapshot('orphan-2026')).toBe('ORPHAN');
    expect(loadSnapshot('chain-2026')).toBe('CHAIN');
  });

  it('a mark that points outside the sources dir is not followed', () => {
    writeDoc('evil-2026', { meta: { duplicate_of: '../summaries' }, snapshot: 'EVIL OWN' });
    expect(loadSnapshot('evil-2026')).toBe('EVIL OWN');
  });
});
