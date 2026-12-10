// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1272 W8 part 3a: the family check, the persistent relation cache, the evidence reader and the claims.relation usage id.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ActionableError } from '../errors.js';
import { assertDifferentFamily, modelFamily } from './family.js';
import { createFileRelationCache, relationCacheDir, RELATION_CACHE_FILE } from './fileCache.js';
import { createEvidenceReader, loadCanonical, sliceEvidence } from './evidence.js';
import { getUsage, clearUsageRegistryCache } from '../../ai-client/usageRegistry.js';
import { RELATION_PROMPT_HASH } from './relation.js';

const sha = (s: string): string => createHash('sha256').update(s).digest('hex');
const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '../../..');

describe('family check', () => {
  it('reads the family from the id', () => {
    expect(modelFamily('gemini-3.1-pro-preview')).toBe('gemini-pro');
    expect(modelFamily('gemini-3.5-flash-lite')).toBe('gemini-flash-lite');
    expect(modelFamily('claude-opus-5')).toBe('claude-opus');
    expect(modelFamily('some-local-model')).toBeNull();
  });
  it('passes for a judge of another family than the extractor', () => {
    expect(() => assertDifferentFamily('gemini-3.5-flash-lite', 'gemini-3.1-pro-preview')).not.toThrow();
    expect(() => assertDifferentFamily('gemini-3.5-flash-lite', 'claude-opus-5')).not.toThrow();
  });
  it('fails closed: the same family (even another version) is an ActionableError naming both ids', () => {
    expect(() => assertDifferentFamily('gemini-3.1-pro-preview', 'gemini-3.5-pro')).toThrow(ActionableError);
    expect(() => assertDifferentFamily('gemini-3.5-flash-lite', 'gemini-3.1-flash-lite')).toThrow(/gemini-3\.5-flash-lite.*gemini-3\.1-flash-lite/);
  });
  it('fails closed on an id whose family cannot be read, on either side', () => {
    expect(() => assertDifferentFamily('gemini-3.5-flash-lite', 'mystery-1')).toThrow(/cannot be read/);
    expect(() => assertDifferentFamily('mystery-1', 'gemini-3.1-pro-preview')).toThrow(/cannot be read/);
  });
});

describe('the claims.relation usage id (ai-usages.json)', () => {
  it('points at the step-6 judge model, in another family than the extractor, with a thinking-sized output ceiling and the system/user templates', () => {
    clearUsageRegistryCache();
    const u = getUsage('claims.relation', REPO);
    expect(u.model).toBe('gemini-3.1-pro-preview');
    expect(() => assertDifferentFamily('gemini-3.5-flash-lite', u.model)).not.toThrow();
    expect(u.temperature).toBe(0);
    expect(u.maxTokens).toBe(32768);
    expect(u.jsonMode).toBe(true);
    expect(u.systemMessageTemplate).toBe('{{system}}');
    expect(u.messageTemplate).toBe('{{user}}');
  });
});

describe('the persistent relation cache', () => {
  let root: string;
  beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-')); });
  afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

  it('lives under <data root>/cache/claim-mapping/<prompt hash>', () => {
    const dir = relationCacheDir(root, RELATION_PROMPT_HASH);
    expect(dir).toBe(path.join(root, 'cache', 'claim-mapping', RELATION_PROMPT_HASH));
    const c = createFileRelationCache(dir);
    expect(c.file).toBe(path.join(dir, RELATION_CACHE_FILE));
    expect(fs.existsSync(dir)).toBe(true);
  });
  it('a result set on an instance is readable from the same instance at once (no second paid call in one run)', () => {
    const c = createFileRelationCache(relationCacheDir(root, 'p0'));
    expect(c.get('k')).toBeUndefined();
    c.set('k', { relation: 'direct_opposition', why: 'w' });
    expect(c.get('k')).toEqual({ relation: 'direct_opposition', why: 'w' });
    expect(c.size()).toBe(1);
  });
  it('appends each result as it is set, and a new instance reads them back', () => {
    const dir = relationCacheDir(root, 'p1');
    const a = createFileRelationCache(dir);
    a.set('k1', { relation: 'direct_support', why: 'because' });
    a.set('k2', { relation: 'indirect', why: '' });
    expect(fs.readFileSync(a.file, 'utf8').trim().split('\n')).toHaveLength(2); // on disk before any close or save
    const b = createFileRelationCache(dir);
    expect(b.size()).toBe(2);
    expect(b.get('k1')).toEqual({ relation: 'direct_support', why: 'because' });
    expect(b.get('k2')).toEqual({ relation: 'indirect', why: '' });
    expect(b.get('missing')).toBeUndefined();
  });
  it('a later line for a key wins, a bad line is skipped and counted with a WARN, and the file is kept', () => {
    const dir = relationCacheDir(root, 'p2');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, RELATION_CACHE_FILE);
    fs.writeFileSync(file, [
      JSON.stringify({ key: 'k', relation: 'indirect', why: 'a' }),
      'not json',
      JSON.stringify({ key: 'bad', relation: 'maybe', why: '' }),
      JSON.stringify({ key: 5, relation: 'indirect', why: '' }),
      JSON.stringify({ key: 'k', relation: 'direct_opposition', why: 'b' }),
      '',
    ].join('\n'));
    const warn = vi.fn();
    const c = createFileRelationCache(dir, warn);
    expect(c.get('k')).toEqual({ relation: 'direct_opposition', why: 'b' });
    expect(c.get('bad')).toBeUndefined();
    expect(c.skipped).toBe(3); // not JSON, an unknown relation, a key that is not a string
    expect(c.size()).toBe(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(fs.readFileSync(file, 'utf8')).toContain('not json');
  });
});

describe('the evidence reader', () => {
  let root: string;
  const DOC = 'doc-a';
  const LF = 'Title\n\nFirst sentence. Second sentence.\n\nThird paragraph.\n';
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-ev-'));
    const dir = path.join(root, 'claims', 'v2', DOC);
    fs.mkdirSync(path.join(dir, 'runs', 'r1'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'current.json'), JSON.stringify({ run_id: 'r1' }));
    fs.writeFileSync(path.join(dir, 'runs', 'r1', 'canonical.txt'), LF.replace(/\n/g, '\r\n')); // a Windows checkout holds CRLF
  });
  afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });
  const ref = (text: string, segmentId = 's1') => { const start = LF.indexOf(text); return { segmentId, start, end: start + text.length, textSha256: sha(text) }; };

  it('normalises line feeds before slicing: offsets and hashes are over the LF text, even from a CRLF file', async () => {
    expect(loadCanonical(root, DOC)).toBe(LF);
    const read = createEvidenceReader(root);
    const items = await read({ claimId: 'c1', docId: DOC, evidence: [ref('First sentence. Second sentence.', 's2'), ref('Third paragraph.', 's3')] });
    expect(items).toEqual([{ id: 's2', text: 'First sentence. Second sentence.' }, { id: 's3', text: 'Third paragraph.' }]);
  });
  it('loads a document once', async () => {
    const spy = vi.spyOn(fs, 'readFileSync');
    const read = createEvidenceReader(root);
    await read({ claimId: 'c1', docId: DOC, evidence: [ref('Title')] });
    await read({ claimId: 'c2', docId: DOC, evidence: [ref('Third paragraph.')] });
    expect(spy.mock.calls.filter(c => String(c[0]).endsWith('canonical.txt'))).toHaveLength(1);
    spy.mockRestore();
  });
  it('fails closed when the text at the offsets does not match its hash', async () => {
    const bad = { ...ref('Title'), textSha256: sha('something else') };
    await expect(createEvidenceReader(root)({ claimId: 'c1', docId: DOC, evidence: [bad] })).rejects.toThrow(/not the same snapshot/);
  });
  it('fails closed on missing offsets and on a document with no canonical text', async () => {
    expect(() => sliceEvidence(LF, { segmentId: 's1', start: null, end: 5, textSha256: 'x' }, DOC)).toThrow(/no offsets/);
    await expect(createEvidenceReader(root)({ claimId: 'c1', docId: 'nope', evidence: [ref('Title')] })).rejects.toThrow(/No canonical.txt for document nope/);
  });
  it('returns nothing for a claim with no evidence', async () => {
    expect(await createEvidenceReader(root)({ claimId: 'c1', docId: DOC, evidence: [] })).toEqual([]);
  });
});
