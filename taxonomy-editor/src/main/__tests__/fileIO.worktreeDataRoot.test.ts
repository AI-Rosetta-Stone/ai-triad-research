// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1610: the real fileIO (Electron mocked, PROJECT_ROOT = a worktree on disk) takes the main checkout's
// data root when the worktree-relative one is missing, validates it, and names both paths when neither
// exists. The resolver's own rules are in dataRootResolver.test.ts; this pins that fileIO uses it.

import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  const base = process.env.TEMP || process.env.TMPDIR || '/tmp';
  const tmp = `${base}/t1610-fileio-${process.pid}-${Date.now()}`;
  const main = `${tmp}/ai-triad-research`;
  const worktree = `${main}/.worktrees/feat-x`;
  delete process.env.AI_TRIAD_DATA_ROOT; // the app was started without one
  return { tmp, main, worktree, data: `${tmp}/ai-triad-data` };
});

vi.mock('electron', () => ({ app: { getAppPath: () => h.worktree, isPackaged: false, getPath: () => os.tmpdir() } }));
vi.mock('../../../../lib/electron-shared/resolveRepoRootForApp.js', () => ({ resolveRepoRootForApp: () => h.worktree }));

const put = (p: string, text: string): void => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
put(path.join(h.main, '.git', 'worktrees', 'feat-x', 'commondir'), '../..\n');
put(path.join(h.worktree, '.git'), `gitdir: ${path.join(h.main, '.git', 'worktrees', 'feat-x')}\n`);
put(path.join(h.main, '.aitriad.json'), JSON.stringify({ data_root: '../ai-triad-data' }));
put(path.join(h.worktree, '.aitriad.json'), JSON.stringify({ data_root: '../ai-triad-data' }));

type FileIO = typeof import('../fileIO.js');
let fileIO: FileIO;
// Loaded after the layout above exists: the data root is resolved when fileIO is first imported.
beforeAll(async () => { fileIO = await import('../fileIO.js'); });

afterAll(() => { fs.rmSync(h.tmp, { recursive: true, force: true }); });

describe('fileIO from a worktree (t/1610)', () => {
  it('names both paths when neither data root exists (today\'s error, with the main checkout\'s path added)', () => {
    expect(() => fileIO.validateDataRoot()).toThrow(new RegExp(h.data.replace(/[\\/]/g, '[\\\\/]')));
    expect(() => fileIO.validateDataRoot()).toThrow(/has no taxonomy\/ either/);
  });

  it('uses the main checkout data root once it exists, and validates it', () => {
    put(path.join(h.data, 'taxonomy', 'Origin', 'accelerationist.json'), '{}');
    put(path.join(h.data, 'dictionary', 'terms.json'), '{}');
    // fileIO caches the resolution per (env, data_root); the resolver was first asked above, before the data
    // existed, so reload the module for a fresh process-like start.
    vi.resetModules();
    return import('../fileIO.js').then((fresh) => {
      expect(path.resolve(fresh.getDataRootPath())).toBe(path.resolve(h.data));
      expect(() => fresh.validateDataRoot()).not.toThrow();
    });
  });

  it('keeps getDataRootPath on the configured location while nothing has data (unchanged behaviour)', () => {
    expect(path.resolve(fileIO.getDataRootPath())).toBe(path.resolve(h.worktree, '..', 'ai-triad-data'));
  });
});
