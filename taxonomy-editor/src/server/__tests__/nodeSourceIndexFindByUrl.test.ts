// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node

/**
 * t/2908 (for t/2840): findDocIdsByUrl answers which canonical document ids carry a source URL,
 * comparing after normalizeUrlForCanonicalId on both sides. Every filesystem target is in fs.mkdtemp.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { resetNodeSourceIndexCacheForTests, findDocIdsByUrl } from '../storage/nodeSourceIndex.js';

let dataRoot: string;
let sourcesRoot: string;

function writeDoc(docId: string, url: string | null, title: string, hash?: string): void {
  const summary = {
    pov_summaries: {
      accelerationist: {
        key_points: [{ taxonomy_node_id: 'acc-desires-001', stance: 'supports', point: 'p ' + docId, verbatim: 'v', excerpt_context: 'c' }],
      },
    },
  };
  fs.writeFileSync(path.join(dataRoot, 'summaries', `${docId}.json`), JSON.stringify(summary));
  const dir = path.join(sourcesRoot, docId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'metadata.json'), JSON.stringify({ title, url, ...(hash ? { content_sha256: hash } : {}) }));
}

describe('findDocIdsByUrl (t/2908)', () => {
  beforeEach(() => {
    dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 't2908-data-'));
    sourcesRoot = fs.mkdtempSync(path.join(os.tmpdir(), 't2908-sources-'));
    fs.mkdirSync(path.join(dataRoot, 'summaries'), { recursive: true });
    process.env.AI_TRIAD_DATA_ROOT = dataRoot;
    process.env.AI_TRIAD_SOURCES_ROOT = sourcesRoot;
    resetNodeSourceIndexCacheForTests();
  });

  afterEach(() => {
    fs.rmSync(dataRoot, { recursive: true, force: true });
    fs.rmSync(sourcesRoot, { recursive: true, force: true });
    delete process.env.AI_TRIAD_DATA_ROOT;
    delete process.env.AI_TRIAD_SOURCES_ROOT;
  });

  it('one match: the document carrying the url', async () => {
    writeDoc('doc-a', 'https://arxiv.org/abs/2602.21012v1', 'Alpha paper');
    writeDoc('doc-b', 'https://example.org/other', 'Beta paper');
    expect(await findDocIdsByUrl('https://arxiv.org/abs/2602.21012v1')).toEqual(['doc-a']);
  });

  it('none: an unknown url, and a value that is not an http(s) url, give an empty array', async () => {
    writeDoc('doc-a', 'https://arxiv.org/abs/2602.21012v1', 'Alpha paper');
    expect(await findDocIdsByUrl('https://arxiv.org/abs/9999.00000')).toEqual([]);
    expect(await findDocIdsByUrl('not-a-url')).toEqual([]);
  });

  it('two documents carrying one url give both ids, distinct', async () => {
    writeDoc('doc-a', 'https://example.org/shared', 'Title one about cats', 'a'.repeat(64));
    writeDoc('doc-b', 'https://example.org/shared', 'A wholly different heading about boats', 'b'.repeat(64));
    const ids = await findDocIdsByUrl('https://example.org/shared');
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual(['doc-a', 'doc-b']);
  });

  it('trailing slash, www. and host case variants match; the path case is kept', async () => {
    writeDoc('doc-a', 'https://www.Example.org/Path/Item/', 'Alpha paper');
    expect(await findDocIdsByUrl('https://example.org/Path/Item')).toEqual(['doc-a']);
    expect(await findDocIdsByUrl('HTTPS://WWW.EXAMPLE.ORG/Path/Item/')).toEqual(['doc-a']);
    expect(await findDocIdsByUrl('https://example.org/path/item')).toEqual([]);
  });

  it('a YouTube url with a different v= does not match', async () => {
    writeDoc('doc-a', 'https://www.youtube.com/watch?v=AbC123xyz_0', 'Video one');
    expect(await findDocIdsByUrl('https://youtube.com/watch?v=AbC123xyz_0')).toEqual(['doc-a']);
    expect(await findDocIdsByUrl('https://www.youtube.com/watch?v=ZZZ123xyz_0')).toEqual([]);
  });
});
