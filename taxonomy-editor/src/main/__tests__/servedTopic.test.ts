// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3121: the main process serves the pack at the data root. Each case loads fileIO afresh against its own temp data root.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { guardedFs } from '../../../../lib/electron-shared/__tests__/tempRootGuard.js';

vi.mock('electron', () => ({ app: { isPackaged: false, getPath: () => os.tmpdir(), getAppPath: () => process.cwd() } }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => null }));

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
