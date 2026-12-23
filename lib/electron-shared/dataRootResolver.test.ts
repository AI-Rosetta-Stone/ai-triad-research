// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// aipack-exempt: tests the resolver against temp directories; it reads no real AI data (t/2803)

// t/1610: the desktop app started from a git worktree falls back to the main checkout's data root, with a
// WARN naming both paths; AI_TRIAD_DATA_ROOT always wins; no fallback outside a worktree. Real folders in a
// temp dir, laid out like a real repo: <main>/.git/ (a directory), <main>/.git/worktrees/<name>/commondir,
// <main>/.worktrees/<name>/.git (a FILE: "gitdir: ...").

import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { clearGlobalRecorder, setGlobalRecorder, type FlightRecorder } from '../flight-recorder/index.js';
import { createDataRootResolver, dataRootTrialNote, findMainCheckout, nodeDataRootFs, resolveDataRoot } from './dataRootResolver.js';

describe('data root resolution from a worktree (t/1610)', () => {
  let tmp: string;
  let main: string;
  let worktree: string;
  let data: string;

  const write = (p: string, text: string) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
  const makeData = (root: string) => write(path.join(root, 'taxonomy', 'Origin', 'accelerationist.json'), '{}');

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dataroot-'));
    main = path.join(tmp, 'ai-triad-research');
    worktree = path.join(main, '.worktrees', 'feat-x');
    data = path.join(tmp, 'ai-triad-data'); // what '../ai-triad-data' means for the MAIN checkout
    fs.mkdirSync(path.join(main, '.git', 'worktrees', 'feat-x'), { recursive: true });
    write(path.join(main, '.git', 'worktrees', 'feat-x', 'commondir'), '../..\n');
    write(path.join(worktree, '.git'), `gitdir: ${path.join(main, '.git', 'worktrees', 'feat-x')}\n`);
    write(path.join(main, '.aitriad.json'), JSON.stringify({ data_root: '../ai-triad-data' }));
  });
  afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

  const resolve = (over: Partial<Parameters<typeof resolveDataRoot>[0]> = {}) =>
    resolveDataRoot({ env: undefined, configDataRoot: '../ai-triad-data', projectRoot: worktree, isPackaged: false, ...over });

  it('falls back to the main checkout data root when the worktree-relative one has no taxonomy/', () => {
    makeData(data);
    const r = resolve();
    expect(r.dataRoot).toBe(data);
    expect(r.fallback).toMatchObject({ mainCheckout: data, configured: path.resolve(worktree, '../ai-triad-data') });
    expect(r.fallback?.reason).toMatch(/git worktree/);
  });

  it('uses the configured root when it has data, even from a worktree (a worktree-local data copy wins)', () => {
    const local = path.join(worktree, '..', 'ai-triad-data');
    makeData(local);
    makeData(data);
    const r = resolve();
    expect(r.dataRoot).toBe(path.resolve(local));
    expect(r.fallback).toBeUndefined();
  });

  it('AI_TRIAD_DATA_ROOT always wins and is never second-guessed, even when it has no data', () => {
    makeData(data);
    const empty = path.join(tmp, 'explicit-empty');
    fs.mkdirSync(empty);
    const r = resolve({ env: empty });
    expect(r).toEqual({ dataRoot: path.resolve(empty) });
  });

  it('neither exists: keeps the configured root and names the main checkout path too', () => {
    const r = resolve();
    expect(r.dataRoot).toBe(path.resolve(worktree, '../ai-triad-data'));
    expect(r.fallback).toBeUndefined();
    expect(r.triedMainCheckout).toBe(data);
    expect(dataRootTrialNote(r)).toContain(data);
  });

  it('not a worktree (.git is a directory): unchanged, no fallback even when the sibling has data', () => {
    makeData(data);
    const r = resolveDataRoot({ env: undefined, configDataRoot: '../nowhere', projectRoot: main, isPackaged: false });
    expect(r).toEqual({ dataRoot: path.resolve(main, '../nowhere') });
  });

  it('a packaged app is left alone', () => {
    makeData(data);
    const r = resolve({ isPackaged: true });
    expect(r.dataRoot).toBe(path.resolve(worktree, '../ai-triad-data'));
    expect(r.fallback).toBeUndefined();
  });

  it('says why when the main checkout cannot be found, and does not guess', () => {
    write(path.join(worktree, '.git'), 'not a pointer\n');
    expect(resolve().worktreeNote).toMatch(/does not say where its git dir is/);
    write(path.join(worktree, '.git'), `gitdir: ${path.join(main, '.git', 'worktrees', 'feat-x')}\n`);
    fs.rmSync(path.join(main, '.git', 'worktrees', 'feat-x', 'commondir'));
    expect(resolve().worktreeNote).toMatch(/commondir.*missing/);
    expect(findMainCheckout(worktree, nodeDataRootFs)).toHaveProperty('note');
  });

  it('says why when the main checkout has no readable data_root', () => {
    write(path.join(main, '.aitriad.json'), '{ not json');
    expect(resolve().worktreeNote).toMatch(/no readable \.aitriad\.json data_root/);
    fs.rmSync(path.join(main, '.aitriad.json'));
    expect(resolve().worktreeNote).toMatch(/no readable \.aitriad\.json data_root/);
  });

  it('an absolute data_root in the main checkout config is used as is', () => {
    makeData(data);
    write(path.join(main, '.aitriad.json'), JSON.stringify({ data_root: data }));
    expect(resolve().dataRoot).toBe(data);
  });

  it('resolves a relative AI_TRIAD_DATA_ROOT to an absolute path (it is used as given, but absolute)', () => {
    expect(resolve({ env: 'some/relative/data' }).dataRoot).toBe(path.resolve('some/relative/data'));
  });

  it('refuses to guess when the common git dir is not a .git folder', () => {
    write(path.join(main, '.git', 'worktrees', 'feat-x', 'commondir'), '../../other-folder\n');
    const r = resolve();
    expect(r.worktreeNote).toMatch(/is not a '\.git' folder/);
    expect(r.fallback).toBeUndefined();
  });

  it('follows a RELATIVE gitdir pointer in the worktree .git file', () => {
    makeData(data);
    const rel = path.relative(worktree, path.join(main, '.git', 'worktrees', 'feat-x'));
    write(path.join(worktree, '.git'), `gitdir: ${rel}\n`);
    expect(resolve().dataRoot).toBe(data);
  });

  it('a relative commondir is read against the git dir, not the process folder', () => {
    makeData(data);
    expect(findMainCheckout(worktree, nodeDataRootFs)).toEqual({ main });
  });

  describe('the cached resolver logs the WARN once, naming both paths', () => {
    const record = vi.fn();
    beforeEach(() => { record.mockReset(); setGlobalRecorder({ record } as unknown as FlightRecorder); });
    afterEach(() => { clearGlobalRecorder(); });

    it('warns once on the first fallback, not on every call, and again after reset', () => {
      makeData(data);
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const current = createDataRootResolver(() => ({ env: undefined, configDataRoot: '../ai-triad-data', projectRoot: worktree, isPackaged: false }));
      expect(current().dataRoot).toBe(data);
      current();
      current();
      const warns = record.mock.calls.filter(([e]) => e.level === 'warn');
      expect(warns).toHaveLength(1);
      expect(warns[0][0].message).toContain(data);
      expect(warns[0][0].message).toContain(path.resolve(worktree, '../ai-triad-data'));
      expect(warn).toHaveBeenCalledTimes(1);
      current.reset();
      current();
      expect(record.mock.calls.filter(([e]) => e.level === 'warn')).toHaveLength(2);
      warn.mockRestore();
    });

    it('recomputes when AI_TRIAD_DATA_ROOT or data_root changes (the cache key covers both)', () => {
      makeData(data);
      const other = path.join(tmp, 'other-data');
      fs.mkdirSync(other);
      let env: string | undefined;
      let configDataRoot = '../ai-triad-data';
      const current = createDataRootResolver(() => ({ env, configDataRoot, projectRoot: worktree, isPackaged: false }));
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      expect(current().dataRoot).toBe(data); // fallback to the main checkout's
      env = other;
      expect(current().dataRoot).toBe(path.resolve(other)); // the env var set later wins at once
      env = undefined;
      configDataRoot = path.relative(worktree, data);
      expect(current().dataRoot).toBe(path.resolve(worktree, configDataRoot)); // a changed data_root is not served from the old cache
      vi.restoreAllMocks();
    });

    it('does not warn when AI_TRIAD_DATA_ROOT is set or the configured root has data', () => {
      makeData(data);
      const viaEnv = createDataRootResolver(() => ({ env: data, configDataRoot: '../ai-triad-data', projectRoot: worktree, isPackaged: false }));
      viaEnv();
      expect(record).not.toHaveBeenCalled();
    });
  });
});
