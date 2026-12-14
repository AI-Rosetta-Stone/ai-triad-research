// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { canonicalDataPath, canonicalSourcesPath, readCanonicalFile, readCanonicalText, resetCanonicalFallbackWarnings, MAX_WARNED_FALLBACKS } from './canonicalPath.js';
import { createHash } from 'node:crypto';
import { createEvidenceReader, loadCanonical } from '../debate/claimMapping/evidence.js';

const cases = JSON.parse(fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '__fixtures__', 'canonical-path-cases.json'), 'utf8')) as {
  valid: { docId: string; runId: string; sourcesPath: string; dataPath: string }[];
  invalid: { docId: string; runId: string }[];
};

beforeEach(() => resetCanonicalFallbackWarnings());

describe('canonical path contract (shared with PowerShell t/2039)', () => {
  it.each(cases.valid)('$docId / $runId', (c) => {
    expect(canonicalSourcesPath(c.docId, c.runId)).toBe(c.sourcesPath);
    expect(canonicalDataPath(c.docId, c.runId)).toBe(c.dataPath);
  });
  it('refuses a backslash in either id (a path separator on Windows)', () => {
    expect(() => canonicalSourcesPath('a\\b', 'r1')).toThrow();
    expect(() => canonicalSourcesPath('doc', 'r\\1')).toThrow();
  });
  it.each(cases.invalid)('refuses docId=$docId runId=$runId', (c) => {
    expect(() => canonicalSourcesPath(c.docId, c.runId)).toThrow();
    expect(() => canonicalDataPath(c.docId, c.runId)).toThrow();
  });
});

describe('readCanonicalText', () => {
  const files = (m: Record<string, string>) => async (rel: string) => m[rel] ?? null;
  const [c] = cases.valid;

  it('reads the sources layout first, with no WARN', async () => {
    const warns: string[] = [];
    const r = await readCanonicalText({ docId: c.docId, runId: c.runId, readSources: files({ [c.sourcesPath]: 'NEW' }), readData: files({ [c.dataPath]: 'OLD' }), warn: (l) => warns.push(l) });
    expect(r).toEqual({ text: 'NEW', origin: 'sources' });
    expect(warns).toEqual([]);
  });
  it('falls back to the data path with one WARN per run when the new place lacks the file', async () => {
    const warns: string[] = [];
    const args = { docId: c.docId, runId: c.runId, readSources: files({}), readData: files({ [c.dataPath]: 'OLD' }), warn: (l: string) => warns.push(l) };
    expect(await readCanonicalText(args)).toEqual({ text: 'OLD', origin: 'data' });
    await readCanonicalText(args);
    expect(warns).toHaveLength(1);
    expect(warns[0]).toMatch(/^WARN canonicalPath: .*fallback/);
    expect(warns[0]).toContain(c.sourcesPath);
    expect(warns[0]).toContain(c.dataPath);
  });
  it('remembers at most MAX_WARNED_FALLBACKS documents: the oldest is forgotten and may warn once more (t/2111)', async () => {
    const warns: string[] = [];
    const read = (docId: string) => readCanonicalText({ docId, runId: c.runId, readSources: files({}), readData: files({ [canonicalDataPath(docId, c.runId)]: 'OLD' }), warn: (l) => warns.push(l) });
    for (let i = 0; i <= MAX_WARNED_FALLBACKS; i++) await read(`doc-${i}`);
    expect(warns).toHaveLength(MAX_WARNED_FALLBACKS + 1);
    await read(`doc-${MAX_WARNED_FALLBACKS}`); // newest: still remembered
    expect(warns).toHaveLength(MAX_WARNED_FALLBACKS + 1);
    await read('doc-0'); // oldest: evicted
    expect(warns).toHaveLength(MAX_WARNED_FALLBACKS + 2);
  });
  it('falls back without a WARN when no sources location is configured', async () => {
    const warns: string[] = [];
    const r = await readCanonicalText({ docId: c.docId, runId: c.runId, readSources: null, readData: files({ [c.dataPath]: 'OLD' }), warn: (l) => warns.push(l) });
    expect(r?.origin).toBe('data');
    expect(warns).toEqual([]);
  });
  it('lets a THROWN sources read propagate: an outage is never turned into a read of the public data copy', async () => {
    let dataReads = 0;
    const boom = async (): Promise<string | null> => { throw new Error('sources unavailable'); };
    const readData = async (): Promise<string | null> => { dataReads += 1; return 'OLD'; };
    await expect(readCanonicalText({ docId: c.docId, runId: c.runId, readSources: boom, readData })).rejects.toThrow('sources unavailable');
    expect(dataReads).toBe(0);
  });
  it('warns once per RUN, not once per document: two runs of one document each warn, one run twice warns once', async () => {
    const warns: string[] = [];
    const readData = files({ 'claims/v2/doc-a/runs/run-1/canonical.txt': 'one', 'claims/v2/doc-a/runs/run-2/canonical.txt': 'two' });
    const call = (runId: string) => readCanonicalText({ docId: 'doc-a', runId, readSources: files({}), readData, warn: (l) => warns.push(l) });
    await call('run-1'); await call('run-2');
    expect(warns).toHaveLength(2);
    await call('run-1'); await call('run-2');
    expect(warns).toHaveLength(2);
    expect(warns[0]).toContain('run-1');
    expect(warns[1]).toContain('run-2');
  });
  it('a sources file that exists but is EMPTY wins over the data copy (presence decides, not truthiness)', async () => {
    const warns: string[] = [];
    const r = await readCanonicalText({ docId: c.docId, runId: c.runId, readSources: files({ [c.sourcesPath]: '' }), readData: files({ [c.dataPath]: 'OLD' }), warn: (l) => warns.push(l) });
    expect(r).toEqual({ text: '', origin: 'sources' });
    expect(warns).toEqual([]);
  });
  it('returns null, with no WARN, when neither place has it', async () => {
    const warns: string[] = [];
    expect(await readCanonicalText({ docId: c.docId, runId: c.runId, readSources: files({}), readData: files({}), warn: (l) => warns.push(l) })).toBeNull();
    expect(warns).toEqual([]);
  });
});

describe('readCanonicalFile and loadCanonical on disk', () => {
  let dataRoot: string;
  let sourcesRoot: string;
  const [c] = cases.valid;
  const put = (root: string, rel: string, text: string): void => {
    const f = path.join(root, ...rel.split('/'));
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, text);
  };
  beforeEach(() => {
    dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-data-'));
    sourcesRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-src-'));
    put(dataRoot, `claims/v2/${c.docId}/current.json`, JSON.stringify({ run_id: c.runId }));
  });
  afterEach(() => {
    fs.rmSync(dataRoot, { recursive: true, force: true });
    fs.rmSync(sourcesRoot, { recursive: true, force: true });
  });

  it('prefers the sources file, falls back to the data file with a WARN, and returns null when neither exists', () => {
    const warns: string[] = [];
    const opts = { docId: c.docId, runId: c.runId, sourcesRoot, dataRoot, warn: (l: string) => warns.push(l) };
    expect(readCanonicalFile(opts)).toBeNull();
    put(dataRoot, c.dataPath, 'OLD');
    expect(readCanonicalFile(opts)).toEqual({ text: 'OLD', origin: 'data' });
    expect(warns).toHaveLength(1);
    put(sourcesRoot, c.sourcesPath, 'NEW');
    expect(readCanonicalFile(opts)).toEqual({ text: 'NEW', origin: 'sources' });
  });
  it('an EMPTY sources file wins over the data file on disk too', () => {
    put(dataRoot, c.dataPath, 'OLD');
    put(sourcesRoot, c.sourcesPath, '');
    expect(readCanonicalFile({ docId: c.docId, runId: c.runId, sourcesRoot, dataRoot })).toEqual({ text: '', origin: 'sources' });
  });
  it('createEvidenceReader passes the sources root on: a claim whose canonical text exists only under the sources root resolves', async () => {
    const text = 'Alpha beta gamma.';
    put(sourcesRoot, c.sourcesPath, text);
    const ref = { segmentId: 's1', start: 0, end: 5, textSha256: createHash('sha256').update('Alpha').digest('hex') };
    const claim = { claimId: 'c1', docId: c.docId, evidence: [ref] };
    expect(await createEvidenceReader(dataRoot, sourcesRoot)(claim)).toEqual([{ id: 's1', text: 'Alpha' }]);
    await expect(createEvidenceReader(dataRoot)(claim)).rejects.toThrow(/No canonical.txt/); // without the root it is not found
  });
  it('loadCanonical (claimMapping/evidence.ts) uses it: old path without a sources root, new path with one, CRLF normalised', () => {
    put(dataRoot, c.dataPath, 'a\r\nb');
    expect(loadCanonical(dataRoot, c.docId)).toBe('a\nb');
    put(sourcesRoot, c.sourcesPath, 'x\r\ny');
    expect(loadCanonical(dataRoot, c.docId, sourcesRoot)).toBe('x\ny');
    expect(loadCanonical(dataRoot, 'no-such-doc', sourcesRoot)).toBeNull();
  });
});
