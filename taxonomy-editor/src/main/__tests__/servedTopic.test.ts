// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3121: the main process serves the pack at the data root. Each case loads fileIO afresh against its own temp data root.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ipcMain } from 'electron';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { guardedFs } from '../../../../lib/electron-shared/__tests__/tempRootGuard.js';

vi.mock('../ipc/trustedHandle.js', () => import('./trustedPassThrough.js'));
vi.mock('electron', () => ({ app: { isPackaged: false, getPath: () => os.tmpdir(), getAppPath: () => process.cwd() }, ipcMain: { handle: vi.fn() } }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => null }));

const readerRoots = vi.hoisted(() => [] as string[]);
vi.mock('../localEvidenceReader.js', async (original) => {
  const real = await original<typeof import('../localEvidenceReader.js')>();
  return { ...real, createLocalEvidenceReader: (r: string) => { readerRoots.push(r); return real.createLocalEvidenceReader(r); } };
});

const PACK_A = path.join(__dirname, '../../../../lib/topic/__fixtures__/two-pack/pack-a');
let root: string;

function copyTree(from: string, to: string): void {
  guardedFs(root).mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    if (e.isDirectory()) copyTree(path.join(from, e.name), path.join(to, e.name));
    else guardedFs(root).copyFileSync(path.join(from, e.name), path.join(to, e.name));
  }
}

async function start() {
  vi.resetModules();
  const served = await import('../servedTopic.js');
  const fileIO = await import('../fileIO.js');
  const choice = await served.chooseServedTopic(fileIO.getDataRootPath());
  return { served, fileIO, choice };
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'served-topic-'));
  vi.stubEnv('AI_TRIAD_DATA_ROOT', root);
  vi.stubEnv('AI_TRIAD_SOURCES_ROOT', '');
});
afterEach(() => { vi.unstubAllEnvs(); guardedFs(root).rmSync(root, { recursive: true, force: true }); });

describe('a second pack at the data root', () => {
  beforeEach(() => copyTree(PACK_A, root));

  it("reads every camp file and situations from the pack's folder and saves into it", async () => {
    const { fileIO, choice } = await start();
    expect(choice.kind).toBe('pack');
    for (const key of [...choice.ctx.campKeys, 'situations']) {
      expect((fileIO.readTaxonomyFileFor(choice.ctx, key) as { nodes: unknown[] }).nodes.length).toBeGreaterThan(0);
    }
    const file = fileIO.readTaxonomyFileFor(choice.ctx, 'steward') as { nodes: { label?: string }[] };
    file.nodes[0].label = 'Saved by the test';
    fileIO.writeTaxonomyFileFor(choice.ctx, 'steward', file);
    expect(fs.readFileSync(path.join(root, 'taxonomy/data/steward-camp.json'), 'utf-8')).toContain('Saved by the test');
    expect(() => fileIO.writeTaxonomyFileFor(choice.ctx, 'accelerationist', file)).toThrow();
  });

  it('offers only its own folder, lists its own sources, and needs no dictionary', async () => {
    const { fileIO } = await start();
    expect(fileIO.getTaxonomyDirs()).toEqual(['data']);
    expect(() => fileIO.setActiveTaxonomyDir('schemas')).toThrow(/one taxonomy folder/);
    expect(fs.realpathSync(fileIO.getSourcesDir()!)).toBe(fs.realpathSync(path.join(root, 'sources')));
    expect(() => fileIO.validateDataRoot()).not.toThrow();
  });
});

describe("a pack's document lookups, with sources_root pointing at another folder's documents", () => {
  let other: string;
  beforeEach(() => {
    copyTree(PACK_A, root);
    other = path.join(root, 'other-sources');
    const doc = path.join(other, 'tide-array-costs-2026');
    guardedFs(root).mkdirSync(doc, { recursive: true });
    guardedFs(root).writeFileSync(path.join(doc, 'metadata.json'), JSON.stringify({ id: 'tide-array-costs-2026', title: 'OTHER TOPIC TITLE' }));
    guardedFs(root).writeFileSync(path.join(doc, 'canonical.txt'), 'OTHER TOPIC TEXT');
  });

  it("reads titles and document text from the pack only", async () => {
    const { fileIO } = await start();
    fileIO.loadDataConfig().sources_root = other;
    const { registerSourceHandlers, readDocumentEvidence } = await import('../ipc/sourceHandlers.js');
    registerSourceHandlers();
    const handlers = Object.fromEntries((ipcMain.handle as unknown as { mock: { calls: [string, (...a: unknown[]) => unknown][] } }).mock.calls);
    const titles = JSON.stringify(await handlers['load-doc-titles'](null));
    expect(titles).not.toContain('OTHER TOPIC TITLE');
    expect(titles).toContain('harbour-survey-2026');
    expect(titles).toContain('tide-array-costs-2026');
    readerRoots.length = 0;
    await readDocumentEvidence('tide-array-costs-2026');
    const given = readerRoots.map((r) => fs.realpathSync(r));
    expect(given).toContain(fs.realpathSync(path.join(root, 'sources'))); // the folder document text is read from
    expect(given).not.toContain(fs.realpathSync(other));
  });

  it("falls back to the pack's sources when AI_TRIAD_SOURCES_ROOT names a missing folder", async () => {
    vi.stubEnv('AI_TRIAD_SOURCES_ROOT', path.join(root, 'no-such-folder'));
    const { fileIO } = await start();
    expect(fs.realpathSync(fileIO.getSourcesDir()!)).toBe(fs.realpathSync(path.join(root, 'sources')));
  });
});

describe('an unusable manifest', () => {
  beforeEach(() => { guardedFs(root).writeFileSync(path.join(root, 'topic.json'), '{ not json'); });

  it('opens, and refuses taxonomy reads, writes and organizations with the reason', async () => {
    const { fileIO, choice } = await start();
    expect(choice.kind).toBe('refused');
    expect(() => fileIO.validateDataRoot()).not.toThrow();
    expect(fileIO.isDataAvailable()).toBe(true);
    expect(() => fileIO.readTaxonomyFileFor(choice.ctx, 'accelerationist')).toThrow(/topic\.json/);
    expect(() => fileIO.writeTaxonomyFileFor(choice.ctx, 'accelerationist', {})).toThrow(/topic\.json/);
    expect(() => fileIO.getServedTaxonomyDir()).toThrow(/topic\.json/);
    expect(fileIO.getSourcesDir()).toBeNull();
    const orgs = await import('../organizations.js');
    expect(() => orgs.listOrganizations()).toThrow(/topic\.json/);
  });
});

describe('a data root with no manifest', () => {
  it('is served the built-in AI topic with the configured folders', async () => {
    const { fileIO, choice } = await start();
    expect(choice.kind).toBe('ai');
    expect(fileIO.getServedTaxonomyDir()).toBe(path.join(root, fileIO.loadDataConfig().taxonomy_dir));
  });
});
