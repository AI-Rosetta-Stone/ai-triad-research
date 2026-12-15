// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/1224 (t/1222): the desktop node-source index carries a key point's `verbatim` unchanged: a string
 * stays a string, an array stays an array (never joined, never sliced). Also across a duplicate_of
 * evidence union, where the quote is compared through lib's helpers. Temp-data-root pattern as in
 * fileIO.duplicateOf.test.ts.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';

const hoisted = vi.hoisted(() => {
  const base = process.env.TEMP || process.env.TMPDIR || '/tmp';
  const root = `${base}/t1224-verbatim-${process.pid}-${Date.now()}`;
  process.env.AI_TRIAD_DATA_ROOT = root;
  return { root };
});
const tfs = guardedFs(hoisted.root); // t/2240: every fixture write and delete is refused outside this test's temp root

vi.mock('electron', () => ({ app: { getAppPath: () => process.cwd(), isPackaged: false } }));

import { getNodeSources } from '../fileIO.js';
import { guardedFs } from '../../../../lib/electron-shared/__tests__/tempRootGuard.js';

let summariesDir: string;
let sourcesDir: string;

function writeDoc(docId: string, meta: Record<string, unknown>, verbatim: unknown, point = 'a point'): void {
  tfs.mkdirSync(path.join(sourcesDir, docId), { recursive: true });
  tfs.writeFileSync(path.join(sourcesDir, docId, 'metadata.json'), JSON.stringify(meta));
  const kp = { taxonomy_node_id: 'n1', stance: 'supports', point, verbatim, excerpt_context: 'c' };
  tfs.writeFileSync(path.join(summariesDir, `${docId}.json`), JSON.stringify({ pov_summaries: { accelerationist: { key_points: [kp] } } }));
}

beforeEach(() => {
  summariesDir = path.join(hoisted.root, 'summaries');
  sourcesDir = path.join(hoisted.root, 'sources');
  tfs.mkdirSync(summariesDir, { recursive: true });
  tfs.mkdirSync(sourcesDir, { recursive: true });
});

afterEach(() => {
  tfs.rmSync(hoisted.root, { recursive: true, force: true });
});

describe('desktop index builder carries verbatim unchanged (t/1224)', () => {
  it('an array verbatim stays the same array', () => {
    writeDoc('doc-a', { title: 'A' }, ['first span', 'second span']);
    const { sources } = getNodeSources('n1');
    expect(sources).toHaveLength(1);
    expect(sources[0].verbatim).toEqual(['first span', 'second span']);
  });

  it('a string verbatim stays a string', () => {
    writeDoc('doc-b', { title: 'B' }, 'one quote');
    expect(getNodeSources('n1').sources[0].verbatim).toBe('one quote');
  });

  it('an array verbatim survives the duplicate_of evidence union unjoined', () => {
    writeDoc('canon', { title: 'Canon' }, 'canonical quote');
    writeDoc('copy', { title: 'Copy', duplicate_of: 'canon' }, ['distinct one', 'distinct two']);
    const { sources } = getNodeSources('n1');
    const arrays = sources.filter(s => Array.isArray(s.verbatim));
    expect(arrays.map(s => s.verbatim)).toEqual([['distinct one', 'distinct two']]);
  });

  it('an empty array is not a quote: the copy still merges into its canonical on the point', () => {
    writeDoc('canon', { title: 'Canon' }, 'canonical quote', 'same point');
    writeDoc('copy', { title: 'Copy', duplicate_of: 'canon' }, [], 'same point');
    const { sources } = getNodeSources('n1');
    expect(sources.every(s => s.docId === 'canon')).toBe(true);
  });
});
