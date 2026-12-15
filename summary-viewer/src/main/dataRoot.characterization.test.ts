// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2198 characterisation: summary-viewer's resolveDataPath() as it is before the shared resolver (fileIO.ts). The project root is a
// temp folder (resolveRepoRootForApp is stubbed to it; it is read once, at import), so each case controls .aitriad.json and the env var.
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const S = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const nodeFs = require('fs') as typeof import('fs'); const nodeOs = require('os') as typeof import('os'); const nodePath = require('path') as typeof import('path');
  const tmp = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), 't2198-sv-'));
  const root = nodePath.join(tmp, 'repo');
  nodeFs.mkdirSync(root);
  return { tmp, root };
});
vi.mock('electron', () => ({ app: { isPackaged: false, getPath: () => S.tmp, getAppPath: () => S.root } }));
vi.mock('../../../lib/electron-shared/resolveRepoRootForApp.js', () => ({ resolveRepoRootForApp: () => S.root }));

import { resolveDataPath, PROJECT_ROOT } from './fileIO';

const savedEnv = process.env.AI_TRIAD_DATA_ROOT;
const config = path.join(S.root, '.aitriad.json');
const writeConfig = (dataRoot: string) => fs.writeFileSync(config, JSON.stringify({ data_root: dataRoot }));

beforeAll(() => { expect(PROJECT_ROOT).toBe(S.root); });
beforeEach(() => {
  delete process.env.AI_TRIAD_DATA_ROOT;
  fs.rmSync(config, { force: true });
  fs.rmSync(path.join(S.root, '.git'), { force: true });
});
afterAll(() => {
  if (savedEnv === undefined) delete process.env.AI_TRIAD_DATA_ROOT; else process.env.AI_TRIAD_DATA_ROOT = savedEnv;
  fs.rmSync(S.tmp, { recursive: true, force: true });
});

describe('summary-viewer resolveDataPath (t/2198 characterisation)', () => {
  it('AI_TRIAD_DATA_ROOT wins over the configured data_root', () => {
    writeConfig('../data');
    process.env.AI_TRIAD_DATA_ROOT = path.join(S.tmp, 'from-env');
    expect(resolveDataPath('taxonomy')).toBe(path.join(S.tmp, 'from-env', 'taxonomy'));
  });

  it('a relative configured data_root resolves against the project root', () => {
    writeConfig('../data');
    expect(resolveDataPath('taxonomy')).toBe(path.join(S.tmp, 'data', 'taxonomy'));
  });

  it('an absolute configured data_root is used as is, whether or not it exists', () => {
    writeConfig(path.join(S.tmp, 'abs-data'));
    expect(resolveDataPath('taxonomy')).toBe(path.join(S.tmp, 'abs-data', 'taxonomy'));
  });

  it('no .aitriad.json, unpackaged: the default data_root "." is the project root', () => {
    expect(resolveDataPath('taxonomy')).toBe(path.join(S.root, 'taxonomy'));
  });

  it('an absolute sub-path is returned unchanged', () => {
    writeConfig('../data');
    const abs = path.join(S.tmp, 'elsewhere', 'x.json');
    expect(resolveDataPath(abs)).toBe(abs);
  });

  // t/2198's one intended change for summary-viewer: it gains taxonomy-editor's worktree fallback (with its WARN naming both paths).
  // Its own data_root ('../data-wt'): the resolver caches by env and data_root, so a value used by an earlier case would answer from the cache.
  it('from a worktree whose configured root has no taxonomy/, the main checkout\'s data root is used, with a WARN naming both', () => {
    const main = path.join(S.tmp, 'main');
    fs.mkdirSync(path.join(main, '.git', 'worktrees', 'w'), { recursive: true });
    fs.writeFileSync(path.join(main, '.git', 'worktrees', 'w', 'commondir'), '../..\n');
    fs.writeFileSync(path.join(main, '.aitriad.json'), JSON.stringify({ data_root: '../main-data' }));
    fs.mkdirSync(path.join(S.tmp, 'main-data', 'taxonomy'), { recursive: true });
    fs.writeFileSync(path.join(S.tmp, 'main-data', 'taxonomy', 'x.json'), '{}');
    fs.writeFileSync(path.join(S.root, '.git'), `gitdir: ${path.join(main, '.git', 'worktrees', 'w')}\n`);
    writeConfig('../data-wt');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(resolveDataPath('taxonomy')).toBe(path.join(S.tmp, 'main-data', 'taxonomy'));
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toBe(`[fileIO] WARN Data root: using the main checkout's "${path.join(S.tmp, 'main-data')}" because the app runs from a git worktree (${S.root}), where the relative data_root "../data-wt" resolves to a folder without taxonomy/; the configured location was "${path.join(S.tmp, 'data-wt')}". Set AI_TRIAD_DATA_ROOT to choose explicitly.`);
    } finally {
      warn.mockRestore();
    }
  });
});
