// @vitest-environment node

// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3218, Quality's findings on #8666: the sources-root-inside-the-data-root configuration. fileIO resolves
// the sources root once, at module load, so each depth needs its own module instance: fixture A puts the
// sources root one level inside the data root (the plain 'inside' configuration), fixture B two levels below
// it — the depth at which relInDataRoot answered with Windows backslashes, which the seam refuses
// (BAD_CHARACTERS). Both fixtures pin the fixes: pack paths address at any depth, and findRawPdfPath returns
// the real path on disk (the pre-seam contract) rather than one missing the 'sources/' segment.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { guardedFs } from '../../../lib/electron-shared/__tests__/tempRootGuard';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => os.tmpdir(), getAppPath: () => process.cwd() },
}));

const PDF = Buffer.from([0x25, 0x50, 0x44, 0x46]);
let savedDataRoot: string | undefined;
let savedSourcesRoot: string | undefined;

// A fixture whose sources root sits <depth> levels inside the data root, with one source that has a pdf.
// Writes go through guardedFs(root) (the t/2240 guard), so a resolver bug cannot send a fixture write to real data.
const makeFixture = (depth: number): { dataRoot: string; sourcesRoot: string; root: string; tfs: ReturnType<typeof guardedFs> } => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-sources-inside-'));
  const tfs = guardedFs(root);
  const dataRoot = path.join(root, 'data');
  const sourcesRoot = path.join(dataRoot, ...Array.from({ length: depth }, (_, i) => (i === 0 ? 'sources' : `level${i}`)));
  tfs.mkdirSync(path.join(sourcesRoot, 'doc-1', 'raw'), { recursive: true });
  tfs.writeFileSync(path.join(sourcesRoot, 'doc-1', 'snapshot.md'), '# Snapshot of doc-1');
  tfs.writeFileSync(path.join(sourcesRoot, 'doc-1', 'raw', 'DOC.PDF'), PDF);
  tfs.writeFileSync(path.join(sourcesRoot, 'doc-1', 'raw', 'notes.txt'), 'not a pdf');
  process.env.AI_TRIAD_DATA_ROOT = dataRoot;
  process.env.AI_TRIAD_SOURCES_ROOT = sourcesRoot;
  return { dataRoot, sourcesRoot, root, tfs };
};

describe('t/3218: the sources root one level inside the data root (Quality, #8666)', () => {
  let io: typeof import('./fileIO.js');
  let fixture: { dataRoot: string; sourcesRoot: string; root: string; tfs: ReturnType<typeof guardedFs> };

  beforeAll(async () => {
    savedDataRoot = process.env.AI_TRIAD_DATA_ROOT;
    savedSourcesRoot = process.env.AI_TRIAD_SOURCES_ROOT;
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    fixture = makeFixture(1);
    io = await import('./fileIO.js');
  });

  afterAll(() => {
    fixture.tfs.rmSync(fixture.root, { recursive: true, force: true });
    const restore = (name: string, value: string | undefined): void => {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    };
    restore('AI_TRIAD_DATA_ROOT', savedDataRoot);
    restore('AI_TRIAD_SOURCES_ROOT', savedSourcesRoot);
  });

  it('findRawPdfPath returns the real path on disk, sources segment included', () => {
    // The pre-seam contract: path.join(SOURCES_DIR, sourceId, 'raw', pdf). Joining SOURCES_PACK.root
    // instead drops the 'sources/' segment in this configuration.
    expect(io.findRawPdfPath('doc-1')).toBe(path.join(fixture.sourcesRoot, 'doc-1', 'raw', 'DOC.PDF'));
  });

  it('readRawPdfBytes reads the pdf through the seam', () => {
    const bytes = io.readRawPdfBytes('doc-1');
    expect(bytes).not.toBeNull();
    expect(Buffer.isBuffer(bytes)).toBe(true);
    expect(bytes!.equals(PDF)).toBe(true);
  });

  it('readSnapshot reads the snapshot through the seam', () => {
    expect(io.readSnapshot('doc-1')).toBe('# Snapshot of doc-1');
  });
});

describe('t/3218: the sources root two levels below the data root (Quality, #8666)', () => {
  let io: typeof import('./fileIO.js');
  let fixture: { dataRoot: string; sourcesRoot: string; root: string; tfs: ReturnType<typeof guardedFs> };

  beforeAll(async () => {
    // A fresh module instance resolves the deeper sources root; the seam must accept the addressing.
    vi.resetModules();
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    fixture = makeFixture(2);
    io = await import('./fileIO.js');
  });

  afterAll(() => {
    fixture.tfs.rmSync(fixture.root, { recursive: true, force: true });
    vi.resetModules();
  });

  it('findRawPdfPath returns the real path on disk at any depth', () => {
    // Before the relInDataRoot fix this configuration was refused outright: the pack path carried Windows
    // backslashes ('sources\level1') and the seam's BAD_CHARACTERS rejects them.
    expect(io.findRawPdfPath('doc-1')).toBe(path.join(fixture.sourcesRoot, 'doc-1', 'raw', 'DOC.PDF'));
  });

  it('readRawPdfBytes reads the pdf through the seam at any depth', () => {
    expect(io.readRawPdfBytes('doc-1')?.equals(PDF)).toBe(true);
  });

  it('readSnapshot reads the snapshot through the seam at any depth', () => {
    expect(io.readSnapshot('doc-1')).toBe('# Snapshot of doc-1');
  });
});

afterAll(() => {
  vi.restoreAllMocks();
});