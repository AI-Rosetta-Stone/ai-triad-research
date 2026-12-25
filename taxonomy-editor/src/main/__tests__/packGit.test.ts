// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3335: the desktop reader of the pack git policy runs every shared case (the same file PowerShell's reader runs), and no git runs in
// a refused folder. A case that needs a link this machine cannot create is reported as skipped.

import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { guardedFs } from '../../../../lib/electron-shared/__tests__/tempRootGuard.js';
import { checkPackGit, gitEnvironment, linkedPackFolder, runPackGit } from '../../../../lib/topic/packGit.js';

interface Case {
  id: string; name: string; files?: Record<string, string>; setup?: string[][]; global?: string;
  links?: { path: string; target: string; kind: 'dir' | 'file' }[];
  expect: { verdict: 'allow' | 'refuse'; reason?: string; key?: string };
}

const { cases } = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../../../../lib/topic/__fixtures__/pack-git-policy-cases.json'), 'utf-8')) as { cases: Case[] };
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pack-git-'));
const tfs = guardedFs(root);
afterAll(() => { tfs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }); });

const put = (dir: string, relative: string, text: string): void => {
  tfs.mkdirSync(path.dirname(path.join(dir, relative)), { recursive: true });
  tfs.writeFileSync(path.join(dir, relative), text, 'utf-8');
};

/** A user with no git settings but the case's own. The reader removes GIT_*, so HOME carries them. */
function user(name: string, settings?: string): NodeJS.ProcessEnv {
  const home = path.join(root, `home-${name}`);
  tfs.mkdirSync(home, { recursive: true });
  if (settings !== undefined) put(home, '.gitconfig', settings);
  return { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home };
}

/** Builds a case's folder; false when this machine cannot create one of its links. */
function build(pack: string, c: Case, env: NodeJS.ProcessEnv): boolean {
  tfs.mkdirSync(pack, { recursive: true });
  const setupEnv = { ...gitEnvironment(env), GIT_CONFIG_GLOBAL: path.join(root, 'no-such-gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
  for (const args of c.setup ?? []) execFileSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@example.invalid', ...args], { cwd: pack, env: setupEnv, stdio: 'pipe', windowsHide: true });
  for (const [relative, text] of Object.entries(c.files ?? {})) put(pack, relative, text);
  for (const link of c.links ?? []) {
    tfs.mkdirSync(path.dirname(path.join(pack, link.path)), { recursive: true });
    try {
      fs.symlinkSync(path.resolve(pack, link.target), path.join(pack, link.path), link.kind === 'dir' ? 'junction' : 'file');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EPERM') return false;
      throw err;
    }
  }
  return true;
}

describe('the pack git policy, shared cases (t/3335)', () => {
  it.for(cases)('$id: $name', { timeout: 30_000 }, async (c, { skip }) => {
    const pack = path.join(root, `pack-${c.id}`);
    const env = user(c.id, c.global);
    skip(!build(pack, c, env), 'this machine cannot create a file link');
    const result = await checkPackGit(pack, env);
    expect(result).toMatchObject(c.expect);
  });
});

/** Linux's lstat answers ENOTDIR for a path under a file, where Windows says 'not there'. Make this machine answer as Linux does. */
function lstatAsLinux(): () => void {
  const real = fs.lstatSync.bind(fs);
  const spy = vi.spyOn(fs, 'lstatSync').mockImplementation(((file: fs.PathLike, options?: fs.StatSyncOptions) => {
    for (let at = path.dirname(String(file)); at !== path.dirname(at); at = path.dirname(at)) {
      if (fs.statSync(at, { throwIfNoEntry: false })?.isFile()) throw Object.assign(new Error('ENOTDIR: not a directory'), { code: 'ENOTDIR' });
    }
    return real(file, options);
  }) as typeof fs.lstatSync);
  return () => spy.mockRestore();
}

describe('a file where a folder should be, as Linux reports it (t/3335)', () => {
  it.for(cases.filter((c) => ['git_not_directory', 'git_missing'].includes(c.expect.reason ?? '')))('$id: $name', async (c, { skip }) => {
    const pack = path.join(root, `linux-${c.id}`);
    const env = user(`linux-${c.id}`, c.global);
    skip(!build(pack, c, env), 'this machine cannot create a file link');
    const restore = lstatAsLinux();
    try {
      expect(await checkPackGit(pack, env)).toMatchObject(c.expect);
    } finally {
      restore();
    }
  });

  it('allows a folder whose .git/info is a file, rather than failing', async () => {
    const env = user('info-file');
    const pack = path.join(root, 'linux-info-file');
    tfs.mkdirSync(pack, { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: pack, env: gitEnvironment(env), stdio: 'pipe', windowsHide: true });
    tfs.rmSync(path.join(pack, '.git', 'info'), { recursive: true, force: true });
    put(pack, '.git/info', 'a file');
    const restore = lstatAsLinux();
    try {
      expect(await checkPackGit(pack, env)).toMatchObject({ verdict: 'allow' });
    } finally {
      restore();
    }
  }, 30_000);
});

describe('runPackGit (t/3335)', () => {
  const plain = async (name: string): Promise<{ pack: string; env: NodeJS.ProcessEnv }> => {
    const pack = path.join(root, `run-${name}`);
    const env = user(name);
    tfs.mkdirSync(pack, { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: pack, env: gitEnvironment(env), stdio: 'pipe', windowsHide: true });
    return { pack, env };
  };

  it('runs git in a folder that passes', async () => {
    const { pack, env } = await plain('ok');
    expect(await runPackGit(pack, ['rev-parse', '--is-inside-work-tree'], env)).toMatchObject({ code: 0, stdout: 'true\n' });
  }, 30_000);

  it('runs nothing in a refused folder', async () => {
    const { pack, env } = await plain('refused');
    tfs.appendFileSync(path.join(pack, '.git', 'config'), '[alias]\n\tmarkit = "!echo ran > marker"\n');
    await expect(runPackGit(pack, ['markit'], env)).rejects.toThrow(/refused \(key\).*alias\.markit/);
    expect(fs.existsSync(path.join(pack, 'marker'))).toBe(false);
  }, 30_000);

  it('refuses a topic whose sources folder is a link, and writes nothing where it points', async () => {
    const { pack, env } = await plain('linked-sources');
    const outside = path.join(root, 'outside');
    tfs.mkdirSync(outside, { recursive: true });
    fs.symlinkSync(outside, path.join(pack, 'sources'), 'junction');
    expect(linkedPackFolder(pack)).toBe('sources');
    await expect(runPackGit(pack, ['init'], env)).rejects.toThrow(/refused \(link\)/);
    expect(fs.readdirSync(outside)).toEqual([]);
  }, 30_000);

  it('says in plain words when git cannot be started', async () => {
    const { pack, env } = await plain('broken-git');
    const bin = path.join(root, 'broken-bin');
    put(bin, process.platform === 'win32' ? 'git.exe' : 'git', 'not a program');
    const broken = { ...env, PATH: bin, Path: bin };
    await expect(runPackGit(pack, ['status'], broken)).rejects.toMatchObject({ name: 'ActionableError', location: 'lib/topic/packGit.ts' });
  }, 30_000);

  it('gives git no GIT_* variable and no secret', () => {
    const env = gitEnvironment({ PATH: 'p', GIT_DIR: 'x', git_exec_path: 'y', GEMINI_API_KEY: 'k', GITHUB_TOKEN: 't', AI_TRIAD_DATA_ROOT: 'd' });
    expect(env).toEqual({ PATH: 'p', AI_TRIAD_DATA_ROOT: 'd', GIT_TERMINAL_PROMPT: '0' });
  });
});
