// @vitest-environment node

// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3218: the read paths that go through the seam, defended behaviour by behaviour. fileIO.test.ts covers the
// traversal rejections (t/2533); these cover what the reads actually return — the happy paths the mutation
// pass over the migration found undefended: the summary load, the taxonomy directory listing, the taxonomy
// node load, the policy registry, the '.pdf' filter, the null branch, and the encoding of a snapshot.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { guardedFs } from '../../../lib/electron-shared/__tests__/tempRootGuard';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => os.tmpdir(), getAppPath: () => process.cwd() },
}));

let dataRoot: string;
let tfs: ReturnType<typeof guardedFs>;
let savedDataRoot: string | undefined;
let sourcesRoot: string;
let savedSourcesRoot: string | undefined;
let io: typeof import('./fileIO.js');

beforeAll(async () => {
  savedDataRoot = process.env.AI_TRIAD_DATA_ROOT;
  savedSourcesRoot = process.env.AI_TRIAD_SOURCES_ROOT;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-packreads-'));
  tfs = guardedFs(root);
  dataRoot = path.join(root, 'data');
  sourcesRoot = path.join(root, 'sources');
  tfs.mkdirSync(path.join(dataRoot, 'summaries'), { recursive: true });
  tfs.mkdirSync(path.join(sourcesRoot, 'doc-1', 'raw'), { recursive: true });
  tfs.mkdirSync(path.join(sourcesRoot, 'doc-2'), { recursive: true });
  tfs.writeFileSync(path.join(sourcesRoot, 'doc-1', 'snapshot.md'), '# Snapshot héllo — non-ASCII content');
  tfs.writeFileSync(path.join(sourcesRoot, 'doc-1', 'raw', 'notes.txt'), 'not a pdf');
  tfs.writeFileSync(path.join(sourcesRoot, 'doc-1', 'raw', 'DOC.PDF'), Buffer.from([0x25, 0x50, 0x44, 0x46]));
  // The taxonomy layout for the taxonomy read functions: activeTaxonomyDirName is 'Origin' (the config's
  // taxonomy_dir), plus a second directory, a 'schemas' directory that must be filtered out, and a stray
  // file that is not a directory.
  tfs.mkdirSync(path.join(dataRoot, 'taxonomy', 'Origin'), { recursive: true });
  tfs.mkdirSync(path.join(dataRoot, 'taxonomy', 'legacy'), { recursive: true });
  tfs.mkdirSync(path.join(dataRoot, 'taxonomy', 'schemas'), { recursive: true });
  tfs.writeFileSync(path.join(dataRoot, 'taxonomy', 'stray.json'), 'not a directory');
  tfs.writeFileSync(path.join(dataRoot, 'taxonomy', 'Origin', 'beliefs.json'), JSON.stringify({ nodes: [
    { id: 'skp-beliefs-001', category: 'beliefs', label: 'L', description: 'D', graph_attributes: { weight: 1 } },
    { noId: true },
  ] }));
  // A non-.json file with a nodes payload: the .json filter must keep it out of loadTaxonomy.
  tfs.writeFileSync(path.join(dataRoot, 'taxonomy', 'Origin', 'notes.txt'), JSON.stringify({ nodes: [{ id: 'should-not-load' }] }));
  // Invalid JSON: loadTaxonomy must skip it, not fail the whole load.
  tfs.writeFileSync(path.join(dataRoot, 'taxonomy', 'Origin', 'broken.json'), '{ this is not json');
  tfs.writeFileSync(path.join(dataRoot, 'taxonomy', 'Origin', 'policy_actions.json'), JSON.stringify({ policies: [{ id: 'pol-1' }] }));
  tfs.writeFileSync(path.join(dataRoot, 'summaries', 'doc-1.json'), JSON.stringify({ id: 'doc-1', title: 'T' }));
  process.env.AI_TRIAD_DATA_ROOT = dataRoot;
  process.env.AI_TRIAD_SOURCES_ROOT = sourcesRoot;
  // fileIO logs its resolved paths at module scope; keep the test output clean.
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  io = await import('./fileIO.js');
});

afterAll(() => {
  tfs.rmSync(path.dirname(dataRoot), { recursive: true, force: true });
  vi.restoreAllMocks();
  const restore = (name: string, value: string | undefined): void => {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  };
  restore('AI_TRIAD_DATA_ROOT', savedDataRoot);
  restore('AI_TRIAD_SOURCES_ROOT', savedSourcesRoot);
});

describe('t/3218: the seam read paths', () => {
  it('readSnapshot returns the snapshot content, decoded as utf-8', () => {
    expect(io.readSnapshot('doc-1')).toBe('# Snapshot héllo — non-ASCII content');
  });

  it('readSnapshot returns an empty string for a source without a snapshot', () => {
    expect(io.readSnapshot('doc-2')).toBe('');
  });

  it('findRawPdfPath finds the pdf and ignores the other files', () => {
    const found = io.findRawPdfPath('doc-1');
    expect(found).not.toBeNull();
    // The sources root sits outside the data root here, so the real path is SOURCES_DIR/<id>/raw/<pdf> —
    // pinned exactly, not just by suffix (Quality, #8666).
    expect(found).toBe(path.join(sourcesRoot, 'doc-1', 'raw', 'DOC.PDF'));
  });

  it('findRawPdfPath returns null when the source has no pdf', () => {
    expect(io.findRawPdfPath('doc-2')).toBeNull();
  });

  it('readRawPdfBytes returns the pdf bytes', () => {
    const bytes = io.readRawPdfBytes('doc-1');
    expect(bytes).not.toBeNull();
    expect(Buffer.isBuffer(bytes)).toBe(true);
    expect(bytes!.equals(Buffer.from([0x25, 0x50, 0x44, 0x46]))).toBe(true);
  });

  it('readRawPdfBytes returns null when the source has no pdf', () => {
    expect(io.readRawPdfBytes('doc-2')).toBeNull();
  });

  it('readRawPdfBytes rejects a traversal sourceId before touching the pack', () => {
    expect(() => io.readRawPdfBytes('../../outside')).toThrow(/Invalid sourceId/);
  });
});

describe('t/3218: the taxonomy and summary read functions', () => {
  it('loadSummary returns the parsed summary, and null for a missing one', () => {
    expect(io.loadSummary('doc-1')).toEqual({ id: 'doc-1', title: 'T' });
    expect(io.loadSummary('missing-doc')).toBeNull();
  });

  it('getTaxonomyDirs lists the taxonomy directories, leaving out files and schemas', () => {
    expect(io.getTaxonomyDirs().sort()).toEqual(['Origin', 'legacy']);
  });

  it('loadTaxonomy reads the taxonomy files of the active directory and skips the rest', () => {
    const nodes = io.loadTaxonomy();
    expect(Object.keys(nodes).sort()).toEqual(['skp-beliefs-001']);
    expect(nodes['skp-beliefs-001']).toMatchObject({ id: 'skp-beliefs-001', category: 'beliefs', label: 'L', description: 'D' });
  });

  it('readPolicyRegistry parses the policy registry', () => {
    expect(io.readPolicyRegistry()).toEqual({ policies: [{ id: 'pol-1' }] });
  });
});
