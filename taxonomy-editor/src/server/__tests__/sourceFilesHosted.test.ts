// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2846 (t/2845): in the hosted site the source files exist ONLY in the sources repo. With a sources reader configured, resolveSourceDocument, readSourceDocumentPdf and
 * loadSourceCard answer from it (the data side holds nothing); a real 404 is absent; any other failure is the reader's transient error and is never answered from the data side.
 */

import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { resolveSourceDocument, readSourceDocumentPdf, loadSourceCard, getBackend } from '../storage/fileIO.js';
import { configureSourcesReader } from '../storage/hostedEvidenceReader.js';
import { clearDuplicateOfMemoForTests } from '../storage/sourceDuplicateOf.js';
import type { SourcesRepoReader } from '../storage/sourcesRepoReader.js';

type Doc = { metadata?: string; snapshot?: string; pdf?: Buffer };

function fakeReader(docs: Record<string, Doc>, failWith?: Error) {
  const calls: string[] = [];
  const go = async <T>(what: string, id: string, pick: (d: Doc) => T | undefined): Promise<T | null> => {
    calls.push(`${what}:${id}`);
    if (failWith) throw failWith;
    const d = docs[id];
    return d === undefined ? null : (pick(d) ?? null);
  };
  const reader: SourcesRepoReader = {
    readCanonical: async () => null,
    readMetadata: (id) => go('metadata', id, (d) => d.metadata),
    readSnapshot: (id) => go('snapshot', id, (d) => d.snapshot),
    readRawPdf: (id) => go('pdf', id, (d) => d.pdf),
    hasRawPdf: async (id) => (await go('haspdf', id, (d) => d.pdf)) !== null,
    recordFallback: () => undefined,
    stats: () => ({ configured: true, reads: 0, cacheHits: 0, fallbacksToLegacy: 0, failures: 0, circuitOpen: false, rateLimitRemaining: null }),
  };
  return { reader, calls };
}

let emptyRoot: string;
let dataRoot: string;

describe('hosted source documents come from the sources reader (t/2846)', () => {
  beforeAll(() => {
    emptyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-src-'));
    dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-data-'));
    process.env.AI_TRIAD_SOURCES_ROOT = emptyRoot; // an EMPTY sources directory: the data side holds none of these documents
    process.env.AI_TRIAD_DATA_ROOT = dataRoot;
  });
  afterAll(() => {
    delete process.env.AI_TRIAD_SOURCES_ROOT; delete process.env.AI_TRIAD_DATA_ROOT;
    fs.rmSync(emptyRoot, { recursive: true, force: true }); fs.rmSync(dataRoot, { recursive: true, force: true });
  });
  beforeEach(() => clearDuplicateOfMemoForTests());
  afterEach(() => { configureSourcesReader(null); });

  it('a document that exists only in the sources repo resolves to markdown, to a pdf, and gives a card', async () => {
    const pdf = Buffer.from('%PDF-1.7 only here');
    const { reader } = fakeReader({
      'md-doc': { metadata: JSON.stringify({ title: 'Markdown Doc', source_type: 'html' }), snapshot: '# Heading\nbody' },
      'pdf-doc': { metadata: JSON.stringify({ title: 'Pdf Doc', source_type: 'pdf' }), pdf },
    });
    configureSourcesReader(reader);
    expect(await resolveSourceDocument('md-doc')).toEqual({ available: true, type: 'markdown', content: '# Heading\nbody' });
    expect(await resolveSourceDocument('pdf-doc')).toEqual({ available: true, type: 'pdf', path: '/api/source-documents/pdf-doc/file' });
    expect(await readSourceDocumentPdf('pdf-doc')).toEqual(pdf);
    expect(await loadSourceCard('md-doc')).toMatchObject({ id: 'md-doc', title: 'Markdown Doc', source_type: 'html' });
    expect(await resolveSourceDocument('absent-doc')).toEqual({ available: false, type: null });
    expect(await readSourceDocumentPdf('md-doc')).toBeNull();
    expect(await loadSourceCard('absent-doc')).toBeNull();
  });

  it('a duplicate_of copy still resolves ONE hop to the canonical document (resolution, PDF and card)', async () => {
    const pdf = Buffer.from('%PDF canonical');
    const { reader } = fakeReader({
      canon: { metadata: JSON.stringify({ title: 'Canonical', source_type: 'pdf' }), pdf },
      copy: { metadata: JSON.stringify({ title: 'Old', duplicate_of: 'canon' }) },
    });
    configureSourcesReader(reader);
    expect(await resolveSourceDocument('copy')).toEqual({ available: true, type: 'pdf', path: '/api/source-documents/canon/file', duplicateOf: { requestedId: 'copy', canonicalId: 'canon' } });
    expect(await readSourceDocumentPdf('copy')).toEqual(pdf);
    expect(await loadSourceCard('copy')).toMatchObject({ id: 'canon', title: 'Canonical' });
  });

  it('a transient failure of the sources repo propagates from all three and is never answered from the data side', async () => {
    const down = Object.assign(new Error('sources down'), { kind: 'transient', reason: 'http_503' });
    const { reader } = fakeReader({}, down);
    configureSourcesReader(reader);
    const backend = getBackend();
    const spy = vi.spyOn(backend, 'readFile');
    await expect(resolveSourceDocument('any-doc')).rejects.toMatchObject({ kind: 'transient' });
    await expect(readSourceDocumentPdf('any-doc')).rejects.toMatchObject({ kind: 'transient' });
    await expect(loadSourceCard('any-doc')).rejects.toMatchObject({ kind: 'transient' });
    expect(spy.mock.calls.filter((c) => String(c[0]).includes('any-doc'))).toEqual([]);
    spy.mockRestore();
  });

  it('an unsafe id is refused before the reader is asked', async () => {
    const { reader, calls } = fakeReader({});
    configureSourcesReader(reader);
    await expect(resolveSourceDocument('../x')).rejects.toThrow();
    await expect(readSourceDocumentPdf('a/b')).rejects.toThrow();
    await expect(loadSourceCard('..')).rejects.toThrow();
    expect(calls).toEqual([]);
  });

  it('with no sources reader the documents come from the sources directory as before', async () => {
    fs.mkdirSync(path.join(emptyRoot, 'local-doc'), { recursive: true });
    fs.writeFileSync(path.join(emptyRoot, 'local-doc', 'snapshot.md'), 'local text');
    expect(await resolveSourceDocument('local-doc')).toEqual({ available: true, type: 'markdown', content: 'local text' });
    fs.rmSync(path.join(emptyRoot, 'local-doc'), { recursive: true, force: true });
  });
});
