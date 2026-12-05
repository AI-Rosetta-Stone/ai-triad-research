// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node

/**
 * t/1278: staging booted with an empty sources listing: every summary document had no source metadata
 * (missingMetaCount = canonicalDocCount = 39) and /health still said nodeSourceIndexComplete true, so a
 * missing sources mount looked healthy. The status now reads complete:false when every document lacks
 * its metadata. A build with some metadata stays complete. Every filesystem target is in an fs.mkdtemp dir.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

describe('nodeSourceIndex: an empty sources listing is not a complete index (t/1278)', () => {
  let dataRoot: string;
  let sourcesRoot: string;

  beforeEach(() => {
    dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 't1278-data-'));
    sourcesRoot = fs.mkdtempSync(path.join(os.tmpdir(), 't1278-sources-'));
    fs.mkdirSync(path.join(dataRoot, 'summaries'), { recursive: true });
    process.env.AI_TRIAD_DATA_ROOT = dataRoot;
    process.env.AI_TRIAD_SOURCES_ROOT = sourcesRoot;
  });

  afterEach(() => {
    vi.useRealTimers();
    fs.rmSync(dataRoot, { recursive: true, force: true });
    fs.rmSync(sourcesRoot, { recursive: true, force: true });
    delete process.env.AI_TRIAD_DATA_ROOT;
    delete process.env.AI_TRIAD_SOURCES_ROOT;
  });

  function writeSummary(docId: string): void {
    fs.writeFileSync(path.join(dataRoot, 'summaries', `${docId}.json`), JSON.stringify({
      pov_summaries: { accelerationist: { key_points: [{ taxonomy_node_id: 'n1', stance: 'supports', point: 'p', verbatim: 'v', excerpt_context: 'c' }] } },
    }));
  }

  async function buildStatus() {
    const mod = await import('../storage/nodeSourceIndex.js');
    mod.resetNodeSourceIndexCacheForTests();
    await mod.getNodeSources('n1');
    return mod.getNodeSourceIndexStatus();
  }

  it('summaries present, sources dir empty: every doc is missing metadata, so complete is false (nothing failed to read)', async () => {
    writeSummary('doc-1');
    writeSummary('doc-2');
    const status = await buildStatus();
    expect(status).toMatchObject({ built: true, summaryReadFailures: 0, complete: false });
    expect(status?.canonicalDocCount).toBeGreaterThan(0);
  });

  it('control: a document with its metadata present keeps the build complete', async () => {
    writeSummary('doc-1');
    fs.mkdirSync(path.join(sourcesRoot, 'doc-1'), { recursive: true });
    fs.writeFileSync(path.join(sourcesRoot, 'doc-1', 'metadata.json'), JSON.stringify({ title: 'Doc One', url: 'https://example.com/1' }));
    const status = await buildStatus();
    expect(status).toMatchObject({ built: true, summaryReadFailures: 0, complete: true });
  });
  it('a new or changed sources-index.json rebuilds the index without a restart or a summary change (t/1278)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); // the version is memoized for ~45 s; move the clock past it
    writeSummary('doc-1');
    const mod = await import('../storage/nodeSourceIndex.js');
    mod.resetNodeSourceIndexCacheForTests();
    await mod.getNodeSources('n1');
    const v1 = mod.getNodeSourceIndexStatus()?.indexVersion;
    await mod.getNodeSources('n1'); // nothing changed: the cache is reused
    expect(mod.getNodeSourceIndexStatus()?.indexVersion).toBe(v1);
    const indexPath = path.join(dataRoot, 'taxonomy', 'Origin', 'sources-index.json');
    fs.mkdirSync(path.dirname(indexPath), { recursive: true });
    fs.writeFileSync(indexPath, JSON.stringify({ schema_version: 1, docs: [] })); // appears on the base branch
    vi.setSystemTime(Date.now() + 61_000);
    await mod.getNodeSources('n1');
    const v2 = mod.getNodeSourceIndexStatus()?.indexVersion;
    expect(v2).toBeGreaterThan(v1 as number);
    fs.writeFileSync(indexPath, JSON.stringify({ schema_version: 1, docs: [], note: 'changed' }));
    vi.setSystemTime(Date.now() + 61_000);
    await mod.getNodeSources('n1');
    expect(mod.getNodeSourceIndexStatus()?.indexVersion).toBeGreaterThan(v2 as number);
  });
});
