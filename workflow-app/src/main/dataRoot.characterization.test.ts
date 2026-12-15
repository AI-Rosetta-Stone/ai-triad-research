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
import { ActionableError } from '../../../lib/debate/errors.js';
// t/2250: the writes this ticket adds go through the guarded fs, which refuses a target outside the test's temp folder (no growth of PENDING_OTHER).
import { guardedFs } from '../../../lib/electron-shared/__tests__/tempRootGuard';

let tmp: string;
const tfs = () => guardedFs(tmp);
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

  // t/2198's one intended change for workflow-app: where the shared resolver would take the worktree fallback, workflow-app REFUSES
  // (TL p/374#220, after t/2238): its git steps would otherwise change the main checkout's data repo.
  function worktreeOfMainWithData(): string {
    const main = path.join(tmp, 'main');
    tfs().mkdirSync(path.join(main, '.git', 'worktrees', 'w'), { recursive: true });
    tfs().writeFileSync(path.join(main, '.git', 'worktrees', 'w', 'commondir'), '../..\n');
    tfs().writeFileSync(path.join(main, '.aitriad.json'), JSON.stringify({ data_root: '../main-data' }));
    tfs().mkdirSync(path.join(tmp, 'main-data', 'taxonomy'), { recursive: true });
    tfs().writeFileSync(path.join(tmp, 'main-data', 'taxonomy', 'x.json'), '{}');
    tfs().writeFileSync(path.join(S.root, '.git'), `gitdir: ${path.join(main, '.git', 'worktrees', 'w')}\n`);
    return path.join(tmp, 'main-data');
  }

  it('from a worktree whose configured root has no taxonomy/, getDataRoot refuses with an ActionableError naming both roots and the variable, and logs nothing (t/2198)', () => {
    const mainData = worktreeOfMainWithData();
    tfs().mkdirSync(path.join(tmp, 'data'));
    writeConfig('../data');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      let caught: unknown;
      try { getDataRoot(); } catch (err) { caught = err; }
      expect(caught).toBeInstanceOf(ActionableError);
      const e = caught as ActionableError;
      expect(e.code).toBe('DATA_ROOT_WORKTREE_REFUSED');
      expect(e.goal).toBe('Find the data root workflow-app commits, pushes and pulls in');
      expect(e.problem).toBe(`workflow-app runs from a git worktree (${S.root}) where the configured data root "${path.join(tmp, 'data')}" has no taxonomy/; it will not use the main checkout's data root "${mainData}" instead, because its git steps would then change that repository`);
      expect(e.location).toBe('workflow-app/src/main/pipeline.ts getDataRoot');
      expect(e.nextSteps).toEqual([
        'Set AI_TRIAD_DATA_ROOT to the data folder this run should use (a clone or worktree of the data repo of its own)',
        'Or start workflow-app from the main checkout, where the configured data root is used as is',
      ]);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('the startup check turns the refusal into its problem and numbered next steps, and is null when the root resolves (t/2198)', async () => {
    const { dataRootStartupProblem } = await import('./pipeline');
    tfs().mkdirSync(path.join(tmp, 'data'));
    writeConfig('../data');
    expect(dataRootStartupProblem()).toBeNull();
    const mainData = worktreeOfMainWithData();
    expect(dataRootStartupProblem()).toBe(
      `workflow-app runs from a git worktree (${S.root}) where the configured data root "${path.join(tmp, 'data')}" has no taxonomy/; it will not use the main checkout's data root "${mainData}" instead, because its git steps would then change that repository\n\n`
      + '1. Set AI_TRIAD_DATA_ROOT to the data folder this run should use (a clone or worktree of the data repo of its own)\n'
      + '2. Or start workflow-app from the main checkout, where the configured data root is used as is',
    );
  });

  it('quitting a refused worktree run does not throw: with nothing written it returns false, and with embeddings written the refusal is caught (t/2198)', async () => {
    const { restoreEmbeddingsIfAbandoned, resetPipelineState, markEmbeddingsWrittenForTest } = await import('./pipeline');
    const { BUILTIN_AI_CONTEXT } = await import('../../../lib/topic/index.js');
    worktreeOfMainWithData();
    tfs().mkdirSync(path.join(tmp, 'data'));
    writeConfig('../data');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      resetPipelineState();
      expect(restoreEmbeddingsIfAbandoned(BUILTIN_AI_CONTEXT)).toBe(false);
      expect(warn).not.toHaveBeenCalled();
      markEmbeddingsWrittenForTest();
      expect(restoreEmbeddingsIfAbandoned(BUILTIN_AI_CONTEXT)).toBe(false);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toBe('[pipeline] restoreEmbeddingsIfAbandoned: git restore failed (may already be clean):');
      expect(warn.mock.calls[0][1]).toBeInstanceOf(ActionableError);
    } finally {
      resetPipelineState();
      warn.mockRestore();
    }
  });

  it('in the same worktree, AI_TRIAD_DATA_ROOT is the way out: it is used and nothing is refused (t/2198)', () => {
    worktreeOfMainWithData();
    tfs().mkdirSync(path.join(tmp, 'data'));
    writeConfig('../data');
    process.env.AI_TRIAD_DATA_ROOT = path.join(tmp, 'own-data');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(getDataRoot()).toBe(path.join(tmp, 'own-data'));
    } finally {
      warn.mockRestore();
    }
  });

  it('from a worktree whose configured root HAS taxonomy/, the configured root is used and nothing is logged (t/2198)', async () => {
    const { resetDataRootWarnings } = await import('./pipeline');
    resetDataRootWarnings();
    worktreeOfMainWithData();
    tfs().mkdirSync(path.join(tmp, 'data', 'taxonomy'), { recursive: true });
    tfs().writeFileSync(path.join(tmp, 'data', 'taxonomy', 'y.json'), '{}');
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
