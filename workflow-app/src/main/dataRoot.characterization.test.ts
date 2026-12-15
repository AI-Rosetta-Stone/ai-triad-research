// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2198 characterisation: workflow-app's getDataRoot() as it is before the shared resolver (pipeline.ts). The project root is a temp
// folder (resolveRepoRootForApp is stubbed to it), so each case controls .aitriad.json, the env var and what exists on disk.
// Note the order this pins: an EXISTING configured data_root wins over AI_TRIAD_DATA_ROOT; the env var is read only when the
// configured folder is missing or the config cannot be read; the last resort is <project>/../ai-triad-data.
// (Since t/2226, #7329, the env var wins on main; the case below says so.)
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const S = vi.hoisted(() => ({ root: '' }));
vi.mock('../../../lib/electron-shared/resolveRepoRootForApp.js', () => ({ resolveRepoRootForApp: () => S.root }));

import { getDataRoot } from './pipeline';

let tmp: string;
const savedEnv = process.env.AI_TRIAD_DATA_ROOT;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't2198-wf-'));
  S.root = path.join(tmp, 'repo');
  fs.mkdirSync(S.root);
  delete process.env.AI_TRIAD_DATA_ROOT;
});
afterEach(() => {
  if (savedEnv === undefined) delete process.env.AI_TRIAD_DATA_ROOT; else process.env.AI_TRIAD_DATA_ROOT = savedEnv;
  fs.rmSync(tmp, { recursive: true, force: true });
});

const writeConfig = (dataRoot: string) => fs.writeFileSync(path.join(S.root, '.aitriad.json'), JSON.stringify({ data_root: dataRoot }));

describe('workflow-app getDataRoot (t/2198 characterisation)', () => {
  it('an existing configured data_root (relative to the project root) is used', () => {
    fs.mkdirSync(path.join(tmp, 'data'));
    writeConfig('../data');
    expect(getDataRoot()).toBe(path.join(tmp, 'data'));
  });

  // t/2226 (#7329) changed this order on main: AI_TRIAD_DATA_ROOT now wins over an existing configured data_root, with one WARN naming both.
  it('AI_TRIAD_DATA_ROOT wins over an existing configured data_root, with one WARN naming both (t/2226)', () => {
    fs.mkdirSync(path.join(tmp, 'data'));
    writeConfig('../data');
    process.env.AI_TRIAD_DATA_ROOT = path.join(tmp, 'from-env');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(getDataRoot()).toBe(path.join(tmp, 'from-env'));
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toBe(`WARN: workflow-app: AI_TRIAD_DATA_ROOT (${path.join(tmp, 'from-env')}) and .aitriad.json data_root (${path.join(tmp, 'data')}) differ; using AI_TRIAD_DATA_ROOT (t/2226).`);
    } finally {
      warn.mockRestore();
    }
  });

  it('a configured data_root that does not exist falls to AI_TRIAD_DATA_ROOT, returned as given', () => {
    writeConfig('../missing');
    process.env.AI_TRIAD_DATA_ROOT = path.join(tmp, 'from-env');
    expect(getDataRoot()).toBe(path.join(tmp, 'from-env'));
  });

  it('no .aitriad.json: AI_TRIAD_DATA_ROOT', () => {
    process.env.AI_TRIAD_DATA_ROOT = path.join(tmp, 'from-env');
    expect(getDataRoot()).toBe(path.join(tmp, 'from-env'));
  });

  it('an unreadable .aitriad.json (not JSON) falls to AI_TRIAD_DATA_ROOT', () => {
    fs.writeFileSync(path.join(S.root, '.aitriad.json'), '{ not json');
    process.env.AI_TRIAD_DATA_ROOT = path.join(tmp, 'from-env');
    expect(getDataRoot()).toBe(path.join(tmp, 'from-env'));
  });

  it('neither: <project>/../ai-triad-data, whether or not it exists', () => {
    expect(getDataRoot()).toBe(path.resolve(S.root, '..', 'ai-triad-data'));
  });

  // t/2198's one intended change for workflow-app: the shared resolver's worktree fallback (with its WARN, logged once per process).
  function worktreeOfMainWithData(): string {
    const main = path.join(tmp, 'main');
    fs.mkdirSync(path.join(main, '.git', 'worktrees', 'w'), { recursive: true });
    fs.writeFileSync(path.join(main, '.git', 'worktrees', 'w', 'commondir'), '../..\n');
    fs.writeFileSync(path.join(main, '.aitriad.json'), JSON.stringify({ data_root: '../main-data' }));
    fs.mkdirSync(path.join(tmp, 'main-data', 'taxonomy'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'main-data', 'taxonomy', 'x.json'), '{}');
    fs.writeFileSync(path.join(S.root, '.git'), `gitdir: ${path.join(main, '.git', 'worktrees', 'w')}\n`);
    return path.join(tmp, 'main-data');
  }

  it('from a worktree whose configured root has no taxonomy/, the main checkout\'s data root is used, with one WARN naming both (t/2198)', async () => {
    const { resetDataRootWarnings } = await import('./pipeline');
    resetDataRootWarnings();
    const mainData = worktreeOfMainWithData();
    fs.mkdirSync(path.join(tmp, 'data'));
    writeConfig('../data');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(getDataRoot()).toBe(mainData);
      expect(getDataRoot()).toBe(mainData);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toBe(`[fileIO] WARN Data root: using the main checkout's "${mainData}" because the app runs from a git worktree (${S.root}), where the relative data_root "../data" resolves to a folder without taxonomy/; the configured location was "${path.join(tmp, 'data')}". Set AI_TRIAD_DATA_ROOT to choose explicitly.`);
      resetDataRootWarnings(); // the test seam forgets the fallbacks too, so the same one WARNs again
      expect(getDataRoot()).toBe(mainData);
      expect(warn).toHaveBeenCalledTimes(2);
    } finally {
      warn.mockRestore();
    }
  });

  it('from a worktree whose configured root HAS taxonomy/, the configured root is used and nothing is logged (t/2198)', async () => {
    const { resetDataRootWarnings } = await import('./pipeline');
    resetDataRootWarnings();
    worktreeOfMainWithData();
    fs.mkdirSync(path.join(tmp, 'data', 'taxonomy'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'data', 'taxonomy', 'y.json'), '{}');
    writeConfig('../data');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(getDataRoot()).toBe(path.join(tmp, 'data'));
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('an existing configured data_root without taxonomy/ is still used: no worktree fallback today', () => {
    fs.mkdirSync(path.join(tmp, 'data'));
    writeConfig('../data');
    fs.writeFileSync(path.join(S.root, '.git'), `gitdir: ${path.join(tmp, 'main', '.git', 'worktrees', 'w')}\n`);
    expect(getDataRoot()).toBe(path.join(tmp, 'data'));
  });
});
