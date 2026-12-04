// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node

/**
 * t/1118 (t/1059, PI choice c-minus): the server readers follow a source folder's
 * `duplicate_of` mark ONE hop, so an old copy id returns the canonical document's text.
 * One test per reader, plus the cases where the mark must NOT be followed.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { loadSummary, loadSnapshot, resolveSourceDocument, readSourceDocumentPdf, resolveDuplicateOf } from '../storage/fileIO.js';
import { resolveDataPath } from '../config.js';
import { followDuplicateOf, clearDuplicateOfMemoForTests } from '../storage/sourceDuplicateOf.js';

let sourcesRoot: string;
let dataRoot: string;
const PDF_BYTES = Buffer.from('%PDF-1.4\n%canonical pdf\n%%EOF');

function makeSource(id: string, opts: { snapshot?: string; pdf?: Buffer; metadata?: Record<string, unknown> | string }) {
  const dir = path.join(sourcesRoot, id);
  fs.mkdirSync(dir, { recursive: true });
  if (opts.metadata !== undefined) {
    fs.writeFileSync(path.join(dir, 'metadata.json'), typeof opts.metadata === 'string' ? opts.metadata : JSON.stringify(opts.metadata));
  }
  if (opts.snapshot !== undefined) fs.writeFileSync(path.join(dir, 'snapshot.md'), opts.snapshot);
  if (opts.pdf) {
    fs.mkdirSync(path.join(dir, 'raw'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'raw', `${id}.pdf`), opts.pdf);
  }
}

function makeSummary(id: string, body: Record<string, unknown>) {
  const dir = resolveDataPath('summaries');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify(body));
}

describe('readers follow duplicate_of one hop (t/1118)', () => {
  beforeAll(() => {
    sourcesRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dup-src-'));
    dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dup-data-'));
    process.env.AI_TRIAD_SOURCES_ROOT = sourcesRoot;
    process.env.AI_TRIAD_DATA_ROOT = dataRoot;
  });
  afterAll(() => {
    delete process.env.AI_TRIAD_SOURCES_ROOT;
    delete process.env.AI_TRIAD_DATA_ROOT;
    fs.rmSync(sourcesRoot, { recursive: true, force: true });
    fs.rmSync(dataRoot, { recursive: true, force: true });
  });
  beforeEach(() => {
    clearDuplicateOfMemoForTests();
    for (const e of fs.readdirSync(sourcesRoot)) fs.rmSync(path.join(sourcesRoot, e), { recursive: true, force: true });
    fs.rmSync(resolveDataPath('summaries'), { recursive: true, force: true });
  });

  it('loadSnapshot: a copy id returns the canonical snapshot text, not the copy\'s stale one', async () => {
    makeSource('canon', { snapshot: 'CANONICAL TEXT', metadata: { title: 'c' } });
    makeSource('copy', { snapshot: 'stale copy text', metadata: { title: 'c', duplicate_of: 'canon' } });
    expect(await loadSnapshot('copy')).toBe('CANONICAL TEXT');
    expect(await loadSnapshot('canon')).toBe('CANONICAL TEXT');
  });

  it('loadSnapshot: a copy whose own snapshot is already deleted still returns the canonical text', async () => {
    makeSource('canon', { snapshot: 'CANONICAL TEXT', metadata: {} });
    makeSource('copy', { metadata: { duplicate_of: 'canon' } });
    expect(await loadSnapshot('copy')).toBe('CANONICAL TEXT');
  });

  it('loadSummary: a copy id returns the canonical summary', async () => {
    makeSource('canon', { metadata: {} });
    makeSource('copy', { metadata: { duplicate_of: 'canon' } });
    makeSummary('canon', { doc_id: 'canon', summary: 'CANONICAL SUMMARY' });
    makeSummary('copy', { doc_id: 'copy', summary: 'stale copy summary' });
    expect(await loadSummary('copy')).toEqual({ doc_id: 'canon', summary: 'CANONICAL SUMMARY' });
  });

  it('resolveSourceDocument: a copy id returns the canonical markdown and says it was redirected', async () => {
    makeSource('canon', { snapshot: 'CANONICAL TEXT', metadata: { source_type: 'html' } });
    makeSource('copy', { snapshot: 'stale', metadata: { duplicate_of: 'canon' } });
    const res = await resolveSourceDocument('copy');
    expect(res).toEqual({
      available: true, type: 'markdown', content: 'CANONICAL TEXT',
      duplicateOf: { requestedId: 'copy', canonicalId: 'canon' },
    });
    // a non-copy carries no redirect field
    expect(await resolveSourceDocument('canon')).toEqual({ available: true, type: 'markdown', content: 'CANONICAL TEXT' });
  });

  it('resolveSourceDocument: a copy id with a canonical PDF points the file URL at the copy id (served via the canonical)', async () => {
    makeSource('canon', { pdf: PDF_BYTES, metadata: { source_type: 'pdf' } });
    makeSource('copy', { metadata: { duplicate_of: 'canon' } });
    const res = await resolveSourceDocument('copy');
    expect(res.available).toBe(true);
    expect(res.type).toBe('pdf');
    expect(res.duplicateOf).toEqual({ requestedId: 'copy', canonicalId: 'canon' });
  });

  it('readSourceDocumentPdf (the /file reader): a copy id returns the canonical PDF bytes', async () => {
    makeSource('canon', { pdf: PDF_BYTES, metadata: {} });
    makeSource('copy', { metadata: { duplicate_of: 'canon' } });
    const bytes = await readSourceDocumentPdf('copy');
    expect(bytes?.equals(PDF_BYTES)).toBe(true);
  });

  describe('the mark is NOT followed when invalid; the copy keeps serving its own content', () => {
    it('a self-reference', async () => {
      makeSource('loop', { snapshot: 'own text', metadata: { duplicate_of: 'loop' } });
      expect(await resolveDuplicateOf('loop')).toBeNull();
      expect(await loadSnapshot('loop')).toBe('own text');
    });
    it('a target that does not exist', async () => {
      makeSource('copy', { snapshot: 'own text', metadata: { duplicate_of: 'gone' } });
      expect(await loadSnapshot('copy')).toBe('own text');
    });
    it('a target that is itself a copy (chain): one hop only, not followed', async () => {
      makeSource('a', { snapshot: 'A', metadata: { duplicate_of: 'b' } });
      makeSource('b', { snapshot: 'B', metadata: { duplicate_of: 'c' } });
      makeSource('c', { snapshot: 'C', metadata: {} });
      expect(await loadSnapshot('a')).toBe('A');
    });
    it('an unsafe id, a non-string mark and unreadable metadata', async () => {
      makeSource('x1', { snapshot: 'x1 text', metadata: { duplicate_of: '../etc' } });
      makeSource('x2', { snapshot: 'x2 text', metadata: { duplicate_of: 7 } });
      makeSource('x3', { snapshot: 'x3 text', metadata: '{not json' });
      expect(await loadSnapshot('x1')).toBe('x1 text');
      expect(await loadSnapshot('x2')).toBe('x2 text');
      expect(await loadSnapshot('x3')).toBe('x3 text');
    });
    it('a document with no metadata at all', async () => {
      makeSource('bare', { snapshot: 'bare text' });
      expect(await loadSnapshot('bare')).toBe('bare text');
    });
  });
});

describe('metadata reads are memoized for a short time (t/1118, TL p/50#244)', () => {
  const meta = (mark?: string) => JSON.stringify(mark ? { duplicate_of: mark } : {});
  beforeEach(() => { clearDuplicateOfMemoForTests(); vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('a repeated lookup of the same ids reads each metadata.json once', async () => {
    const read = vi.fn(async (id: string) => (id === 'copy' ? meta('canon') : id === 'canon' ? meta() : null));
    expect(await followDuplicateOf('copy', read)).toBe('canon');
    expect(await followDuplicateOf('copy', read)).toBe('canon');
    expect(await followDuplicateOf('canon', read)).toBeNull();
    expect(read).toHaveBeenCalledTimes(2); // copy and canon, once each
  });

  it('an absent metadata.json is memoized too (the backend never negative-caches it)', async () => {
    const read = vi.fn(async () => null);
    await followDuplicateOf('nometa', read);
    await followDuplicateOf('nometa', read);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('the memo expires after a minute, so a newly written mark is seen', async () => {
    let copyMeta = meta();
    const read = vi.fn(async (id: string) => (id === 'copy' ? copyMeta : meta()));
    expect(await followDuplicateOf('copy', read)).toBeNull();
    copyMeta = meta('canon');
    expect(await followDuplicateOf('copy', read)).toBeNull(); // still inside the minute
    vi.advanceTimersByTime(61_000);
    expect(await followDuplicateOf('copy', read)).toBe('canon');
  });

  it('a failed read is not memoized', async () => {
    const read = vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValue(meta());
    await expect(followDuplicateOf('x', read)).rejects.toThrow('boom');
    expect(await followDuplicateOf('x', read)).toBeNull();
    expect(read).toHaveBeenCalledTimes(2);
  });
});
