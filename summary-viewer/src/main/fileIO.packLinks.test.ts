// @vitest-environment node

// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3218: the security property the migration buys — a pack made by someone else cannot reach outside itself.
// Real links, as in lib/topic/packFiles.test.ts: junctions on Windows (no elevation), directory symlinks
// elsewhere; file symlinks where the system allows (Windows file symlinks need elevation, so those cases skip
// when the platform refuses).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { guardedFs } from '../../../lib/electron-shared/__tests__/tempRootGuard';
import { BUILTIN_AI_CONTEXT } from '../../../lib/topic/index.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => os.tmpdir(), getAppPath: () => process.cwd() },
}));

const topic = BUILTIN_AI_CONTEXT;

let root: string;
let tfs: ReturnType<typeof guardedFs>;
let dataRoot: string;
let sourcesRoot: string;
let io: typeof import('./fileIO.js');

// Windows file symlinks need elevation (or developer mode); junctions do not.
let canLinkFiles = true;
const linkJunction = (target: string, at: string): void => {
  fs.symlinkSync(target, at, process.platform === 'win32' ? 'junction' : 'dir');
};
const tryLinkFile = (target: string, at: string): void => {
  try { fs.symlinkSync(target, at, 'file'); } catch { /* telemetry — silent by design */ canLinkFiles = false; }
};

const savedEnv = { data: process.env.AI_TRIAD_DATA_ROOT, sources: process.env.AI_TRIAD_SOURCES_ROOT };

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-packlinks-'));
  tfs = guardedFs(root);
  dataRoot = path.join(root, 'data');
  sourcesRoot = path.join(root, 'sources');
  tfs.mkdirSync(path.join(dataRoot, 'taxonomy', 'Origin'), { recursive: true });
  tfs.mkdirSync(sourcesRoot, { recursive: true });
  process.env.AI_TRIAD_DATA_ROOT = dataRoot;
  process.env.AI_TRIAD_SOURCES_ROOT = sourcesRoot;
  vi.resetModules();
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  io = await import('./fileIO.js');
});

afterEach(() => {
  tfs.rmSync(root, { recursive: true, force: true });
  vi.restoreAllMocks();
  const restore = (name: string, value: string | undefined): void => {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  };
  restore('AI_TRIAD_DATA_ROOT', savedEnv.data);
  restore('AI_TRIAD_SOURCES_ROOT', savedEnv.sources);
});

describe('t/3218: links inside the pack', () => {
  it('refuses a junction that escapes the data root on read, rather than following it', () => {
    const outside = path.join(root, 'outside');
    tfs.mkdirSync(outside, { recursive: true });
    tfs.writeFileSync(path.join(outside, 'doc-1.json'), '{"doc_id":"doc-1"}');
    tfs.mkdirSync(path.join(sourcesRoot, 'doc-1'), { recursive: true });
    tfs.writeFileSync(path.join(sourcesRoot, 'doc-1', 'metadata.json'), '{"id":"doc-1","title":"T"}');
    linkJunction(outside, path.join(dataRoot, 'summaries'));

    expect(() => io.discoverSources()).toThrow(/resolves outside the topic folder/);
  });

  it('refuses a junction escaping the sources root on read', () => {
    const outside = path.join(root, 'outside-src');
    tfs.mkdirSync(path.join(outside, 'raw'), { recursive: true });
    tfs.writeFileSync(path.join(outside, 'snapshot.md'), 'secret');
    tfs.writeFileSync(path.join(outside, 'raw', 'doc.pdf'), 'PDF');
    linkJunction(outside, path.join(sourcesRoot, 'escape'));

    expect(() => io.readSnapshot('escape')).toThrow(/resolves outside the topic folder/);
    expect(() => io.findRawPdfPath('escape')).toThrow(/resolves outside the topic folder/);
    expect(() => io.readRawPdfBytes('escape')).toThrow(/resolves outside the topic folder/);
  });

  it('refuses a junction escaping the taxonomy base when switching directories', () => {
    const outside = path.join(root, 'outside-tax');
    tfs.mkdirSync(outside, { recursive: true });
    linkJunction(outside, path.join(dataRoot, 'taxonomy', 'escape'));

    expect(() => io.setActiveTaxonomyDir('escape')).toThrow(/resolves outside the topic folder/);
    // The normal path still works, and a missing directory is refused as before.
    expect(() => io.setActiveTaxonomyDir('Origin')).not.toThrow();
    expect(io.getActiveTaxonomyDirName()).toBe('Origin');
    expect(() => io.setActiveTaxonomyDir('missing')).toThrow(/Taxonomy directory not found/);
  });

  it('refuses a write whose path carries a junction, even an internal one', () => {
    // taxonomy/Origin becomes a junction to another folder inside the pack: reads resolve through it and stay
    // inside the pack, but writes refuse any link on the path — a rename replaces a link instead of following it.
    const origin = path.join(dataRoot, 'taxonomy', 'Origin');
    const originReal = path.join(dataRoot, 'taxonomy', 'OriginReal');
    tfs.rmSync(origin, { recursive: true, force: true });
    tfs.mkdirSync(originReal, { recursive: true });
    const fileName = io.taxonomyFileForPov(topic, 'safetyist')!;
    tfs.writeFileSync(path.join(originReal, fileName), '{"nodes":[]}');
    linkJunction(originReal, origin);

    const res = io.addTaxonomyNode(topic, { pov: 'safetyist', category: 'Beliefs', label: 'L', description: 'D' });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/has a link on its path/);
    // Nothing was written through the link.
    expect(JSON.parse(fs.readFileSync(path.join(originReal, fileName), 'utf-8')).nodes).toHaveLength(0);
  });

  it('reads through a junction that stays inside the pack', () => {
    // Internal links are readable: the seam resolves real paths and only refuses those that leave the pack.
    const summariesReal = path.join(dataRoot, 'summaries-real');
    tfs.mkdirSync(summariesReal, { recursive: true });
    tfs.writeFileSync(path.join(summariesReal, 'doc-1.json'), '{"doc_id":"doc-1"}');
    tfs.mkdirSync(path.join(sourcesRoot, 'doc-1'), { recursive: true });
    tfs.writeFileSync(path.join(sourcesRoot, 'doc-1', 'metadata.json'), '{"id":"doc-1","title":"T"}');
    linkJunction(summariesReal, path.join(dataRoot, 'summaries'));

    const sources = io.discoverSources();
    expect(sources).toHaveLength(1);
    expect(sources[0].id).toBe('doc-1');
    expect(sources[0].hasSummary).toBe(true);
  });

  it('refuses a file symlink escaping the pack on read', (ctx) => {
    const outside = path.join(root, 'outside-file');
    tfs.mkdirSync(outside, { recursive: true });
    tfs.writeFileSync(path.join(outside, 'secret.json'), '{"doc_id":"secret"}');
    tfs.mkdirSync(path.join(dataRoot, 'summaries'), { recursive: true });
    tryLinkFile(path.join(outside, 'secret.json'), path.join(dataRoot, 'summaries', 'secret.json'));
    if (!canLinkFiles) ctx.skip();

    expect(() => io.loadSummary('secret')).toThrow(/resolves outside the topic folder/);
  });

  it('writes a normal taxonomy file without refusing it', () => {
    const fileName = io.taxonomyFileForPov(topic, 'safetyist')!;
    tfs.writeFileSync(path.join(dataRoot, 'taxonomy', 'Origin', fileName), '{"nodes":[]}');
    const res = io.addTaxonomyNode(topic, { pov: 'safetyist', category: 'Beliefs', label: 'L', description: 'D' });
    expect(res.success).toBe(true);
    expect(res.nodeId).toMatch(/-001$/);
    const written = JSON.parse(fs.readFileSync(path.join(dataRoot, 'taxonomy', 'Origin', fileName), 'utf-8'));
    expect(written.nodes).toHaveLength(1);
  });
});