// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3558 (t/3558#8): the desktop refuses a save until the page says it uses the copy it re-read. Every place that reads
// taxonomy files for editing must therefore confirm them; this fails when a new or changed reload path does not.

import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'fs';
import path from 'path';

const ROOT = path.resolve(__dirname, '../../..');
const READS = /\bapi\s*\.\s*loadTaxonomyFiles?ForEdit\s*\(/;

const sources = (readdirSync(ROOT, { recursive: true }) as string[])
  .filter(f => /\.tsx?$/.test(f) && !/\.test\.|__tests__/.test(f))
  .map(f => ({ file: f.replace(/\\/g, '/'), text: readFileSync(path.join(ROOT, f), 'utf8') }));

describe('every read for editing is confirmed (t/3558)', () => {
  const readers = sources.filter(s => READS.test(s.text));

  it('the two known reload paths are found', () => {
    expect(readers.map(r => r.file).sort()).toEqual([
      'hooks/useTaxonomyStore/slices/reloadKeepingEdits.ts',
      'hooks/useTaxonomyStore/slices/taxonomyDataSlice.ts',
    ]);
  });

  it('reloadKeepingEdits confirms what it applied', () => {
    expect(readers.find(r => r.file.endsWith('reloadKeepingEdits.ts'))?.text).toContain('await confirmFilesInUse(FILES)');
  });

  // Only the …ForEdit reads note what the page holds; filling the store from a plain read would let a save pass over a
  // change made on disk. A plain read elsewhere (a debate's How details) is fine: it does not reach the store.
  it('the store is never filled from a plain edges or conflicts read', () => {
    const plain = /\bapi\s*\.\s*(loadEdges|loadConflictFiles)\s*\(/;
    const writers = sources.filter(s => s.file.startsWith('hooks/useTaxonomyStore/') || s.text.includes('useTaxonomyStore.setState('));
    expect(writers.length).toBeGreaterThan(3);
    expect(writers.filter(s => plain.test(s.text)).map(s => s.file)).toEqual([]);
  });

  it('loadAll confirms the first camp and the rest with situations', () => {
    const text = readers.find(r => r.file.endsWith('taxonomyDataSlice.ts'))?.text ?? '';
    expect(text).toContain('confirmFilesInUse([first.key])');
    expect(text).toContain("confirmFilesInUse([...rest.map(c => c.key), 'situations'])");
  });
});
