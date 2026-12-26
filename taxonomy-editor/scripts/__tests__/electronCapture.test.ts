// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/644 (Security p/306#2): the capture harness's guards. Each refusal is tested with a path that must be
// refused and one that must pass, so a guard can't pass vacuously.

import { describe, it, expect, afterAll, vi } from 'vitest';
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// @ts-expect-error -- plain .mjs script without types
import { allowlistedEnv, captureEnv, dataRootProblem, enclosingRepo, isWithin, protectedDataRoots, mainCheckoutOf, unbuiltProblem, unbuiltRendererProblem, portTakenProblem, devServerProblem, closeLaunchedApp, resolveAppDir, CAPTURE_APPS, protectedSourcesRoots, madeUpTopicProblem } from '../electron-capture/capture.mjs';

const scratch = mkdtempSync(join(tmpdir(), 'capture-guard-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe('electron-capture guards (t/644)', () => {
  it('passes only allowlisted variables to the app', () => {
    const env = allowlistedEnv({ PATH: 'p', SystemRoot: 'C:\\Windows', ANTHROPIC_API_KEY: 'k', GH_TOKEN: 't', GITHUB_TOKEN: 't', AI_API_KEY: 'k', AI_TRIAD_DATA_ROOT: 'real' });
    expect(env).toEqual({ PATH: 'p', SystemRoot: 'C:\\Windows' });
  });

  it('refuses a data root that is, contains or sits inside the real tree', () => {
    const realTree = join(scratch, 'ai-triad-data');
    mkdirSync(join(realTree, 'taxonomy'), { recursive: true });
    expect(dataRootProblem(realTree, [realTree])).toMatch(/overlaps the real data tree/);
    expect(dataRootProblem(join(realTree, 'taxonomy'), [realTree])).toMatch(/overlaps/);
    expect(dataRootProblem(scratch, [realTree])).toMatch(/overlaps/);
  });

  it('refuses a data root inside a git checkout, and accepts a plain scratch copy', () => {
    const clone = join(scratch, 'clone');
    mkdirSync(join(clone, '.git'), { recursive: true });
    mkdirSync(join(clone, 'data'), { recursive: true });
    expect(dataRootProblem(join(clone, 'data'), [])).toMatch(/inside the git checkout/);
    const copy = join(scratch, 'copy');
    mkdirSync(copy, { recursive: true });
    expect(dataRootProblem(copy, [join(scratch, 'ai-triad-data')])).toBeNull();
    expect(dataRootProblem(join(scratch, 'missing'), [])).toMatch(/does not exist/);
  });

  it('finds the enclosing checkout for --out (a .git file counts, as in a worktree)', () => {
    const wt = join(scratch, 'wt');
    mkdirSync(join(wt, 'a', 'b'), { recursive: true });
    writeFileSync(join(wt, '.git'), 'gitdir: elsewhere\n');
    expect(enclosingRepo(join(wt, 'a', 'b', 'shots'))).toBe(wt);
    expect(enclosingRepo(join(scratch, 'copy', 'shots'))).toBeNull();
  });

  it('isWithin is path-aware, not a string prefix', () => {
    expect(isWithin(join(scratch, 'data2'), join(scratch, 'data'))).toBe(false);
    expect(isWithin(join(scratch, 'data', 'x'), join(scratch, 'data'))).toBe(true);
  });
});

// t/743: .aitriad.json's data_root is relative, so a worktree resolved it to a path that does not exist.
describe('protectedDataRoots from a worktree (t/743)', () => {
  const layout = (name: string) => {
    const base = join(scratch, name);
    const main = join(base, 'repo');
    const wt = join(main, '.worktrees', 'wt');
    const data = join(base, 'ai-triad-data');
    mkdirSync(wt, { recursive: true });
    mkdirSync(data, { recursive: true });
    writeFileSync(join(main, '.aitriad.json'), JSON.stringify({ data_root: '../ai-triad-data' }));
    return { main, wt, data };
  };

  it('main checkout: protects data_root resolved against it, no warning', () => {
    const { main, data } = layout('main-layout');
    const warns: string[] = [];
    const roots = protectedDataRoots(main, {}, (m: string) => warns.push(m), main);
    expect(roots).toContain(realpathSync(data));
    expect(warns).toEqual([]);
  });

  it("worktree: the main checkout's data_root is protected, and the worktree-relative miss is not the only entry", () => {
    const { main, wt, data } = layout('wt-layout');
    writeFileSync(join(wt, '.aitriad.json'), JSON.stringify({ data_root: '../ai-triad-data' }));
    const warns: string[] = [];
    const roots = protectedDataRoots(wt, {}, (m: string) => warns.push(m), main);
    expect(roots).toContain(realpathSync(data));
    expect(warns).toEqual([]); // one of the candidates exists, so the guard protects something
  });

  it("worktree with no .aitriad.json of its own: falls back to the main checkout's", () => {
    const { main, wt, data } = layout('wt-nocfg');
    expect(protectedDataRoots(wt, {}, () => {}, main)).toContain(realpathSync(data));
  });

  it('env override is protected too', () => {
    const { main } = layout('env-layout');
    const envRoot = join(scratch, 'env-data');
    mkdirSync(envRoot, { recursive: true });
    expect(protectedDataRoots(main, { AI_TRIAD_DATA_ROOT: envRoot }, () => {}, main)).toContain(realpathSync(envRoot));
  });

  it('WARNs when the configured data_root exists nowhere', () => {
    const base = join(scratch, 'missing-layout');
    mkdirSync(base, { recursive: true });
    writeFileSync(join(base, '.aitriad.json'), JSON.stringify({ data_root: '../no-such-data' }));
    const warns: string[] = [];
    protectedDataRoots(base, {}, (m: string) => warns.push(m), base);
    expect(warns).toHaveLength(1);
    expect(warns[0]).toMatch(/does not exist/);
  });
});

// t/743 follow-up (Security p/246#15): mainCheckoutOf's fallback must say so.
describe('mainCheckoutOf (t/743 follow-up)', () => {
  it('a directory git cannot read: returns it and WARNs with the reason', () => {
    const notGit = join(scratch, 'not-a-git-dir');
    mkdirSync(notGit, { recursive: true });
    const warns: string[] = [];
    expect(mainCheckoutOf(notGit, (m: string) => warns.push(m))).toBe(notGit);
    expect(warns).toHaveLength(1);
    expect(warns[0]).toMatch(/git rev-parse --git-common-dir failed/);
    expect(warns[0]).toContain(notGit);
  });

  it('a real checkout: returns the main checkout and does not WARN', () => {
    const warns: string[] = [];
    const main = mainCheckoutOf(undefined, (m: string) => warns.push(m));
    expect(typeof main).toBe('string');
    expect(warns).toEqual([]);
  });

  it('protectedDataRoots passes its warn through, so the fallback is visible there too', () => {
    const notGit = join(scratch, 'not-a-git-dir-2');
    mkdirSync(notGit, { recursive: true });
    const warns: string[] = [];
    protectedDataRoots(notGit, {}, (m: string) => warns.push(m));
    expect(warns.some(w => /git rev-parse --git-common-dir failed/.test(w))).toBe(true);
  });
});

// t/1373: the harness must not put windows on the user's screen it can't close or didn't mean to open.
describe('electron-capture launch preflight (t/1373)', () => {
  const mkTree = (name: string, built: boolean) => {
    const dir = join(scratch, name);
    mkdirSync(join(dir, 'src', 'renderer', 'bridge'), { recursive: true });
    mkdirSync(join(dir, 'src', 'renderer', 'hooks'), { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ main: 'dist/main/main.js' }));
    if (built) { mkdirSync(join(dir, 'dist', 'main'), { recursive: true }); writeFileSync(join(dir, 'dist', 'main', 'main.js'), '//'); }
    return dir;
  };

  it('refuses a tree whose package.json main file is missing, and passes a built one', () => {
    const problem = unbuiltProblem(mkTree('unbuilt', false));
    expect(problem).toMatch(/does not exist/);
    expect(problem).toMatch(/Next Steps: run `npm run build:main`/);
    expect(unbuiltProblem(mkTree('built', true))).toBeNull();
  });

  it('exits 2 and spawns no Electron for an unbuilt tree (end to end, on a copy of the script)', () => {
    const tree = mkTree('e2e-unbuilt', false);
    mkdirSync(join(tree, 'scripts', 'electron-capture'), { recursive: true });
    const script = join(tree, 'scripts', 'electron-capture', 'capture.mjs');
    copyFileSync(join(__dirname, '..', 'electron-capture', 'capture.mjs'), script);
    const data = join(scratch, 'e2e-data'); mkdirSync(data, { recursive: true });
    const sources = join(scratch, 'e2e-sources'); mkdirSync(sources, { recursive: true });
    const res = spawnSync(process.execPath, [script, '--scenario', script, '--out', join(scratch, 'e2e-out'), '--data-root', data, '--sources-root', sources, '--dev'], { encoding: 'utf8', timeout: 60_000, windowsHide: true });
    expect(res.status).toBe(2);
    expect(res.stderr).toMatch(/not built/);
    expect(res.stdout).not.toMatch(/launching/);
  });

  const served = (dir: string, over: Record<string, string> = {}) => async (_port: number, path: string) => {
    const f = path.slice(1).replace('?raw', '');
    const { readFileSync } = await import('node:fs');
    const body = over[f] ?? readFileSync(join(dir, 'src', 'renderer', f), 'utf8');
    return { status: 200, body: `export default ${JSON.stringify(body)};` };
  };

  it("--dev accepts a server that returns this tree's files, and refuses another one's", async () => {
    const dir = mkTree('dev-a', true);
    writeFileSync(join(dir, 'src', 'renderer', 'App.tsx'), 'export const a = 1;');
    expect(await devServerProblem(dir, 5173, served(dir))).toBeNull();
    const other = await devServerProblem(dir, 5173, served(dir, { 'App.tsx': 'export const a = 2; // someone else' }));
    expect(other).toMatch(/not this tree's src\/renderer\/App\.tsx/);
    expect(other).toMatch(/another tree's dev server/);
  });

  it('--dev refuses when nothing answers, and when the server answers with something that is not a module', async () => {
    const dir = mkTree('dev-b', true);
    writeFileSync(join(dir, 'src', 'renderer', 'App.tsx'), 'x');
    expect(await devServerProblem(dir, 5173, async () => { throw new Error('ECONNREFUSED'); })).toMatch(/nothing answered/);
    expect(await devServerProblem(dir, 5173, async () => ({ status: 200, body: '<!DOCTYPE html>' }))).toMatch(/is not this tree/);
    expect(await devServerProblem(dir, 5173, async () => ({ status: 404, body: '' }))).toMatch(/HTTP 404/);
  });

  it('closes the launched app and does not kill it when it exits', async () => {
    const kill = vi.fn();
    const app = { process: () => ({ pid: 4242 }), close: vi.fn().mockResolvedValue(undefined) };
    expect(await closeLaunchedApp(app, { graceMs: 50, kill })).toBe('closed');
    expect(kill).not.toHaveBeenCalled();
  });

  it('kills the app by pid when close hangs (the timeout-kill case) or throws', async () => {
    const kill = vi.fn();
    const hung = { process: () => ({ pid: 51500 }), close: () => new Promise(() => {}) };
    expect(await closeLaunchedApp(hung, { graceMs: 30, kill })).toBe('killed');
    expect(kill).toHaveBeenCalledWith(51500);
    kill.mockClear();
    const broken = { process: () => ({ pid: 7 }), close: () => Promise.reject(new Error('gone')) };
    expect(await closeLaunchedApp(broken, { graceMs: 30, kill })).toBe('killed');
    expect(kill).toHaveBeenCalledWith(7);
  });
});

describe('--app-dir (t/1541)', () => {
  const root = join(scratch, 'checkout');
  const te = join(root, 'taxonomy-editor');
  it('defaults to taxonomy-editor and its port (nothing changes for existing callers)', () => {
    expect(resolveAppDir(undefined, root, te)).toEqual({ dir: te, port: 5173 });
  });
  it('accepts summary-viewer by name or by its path in this checkout, with its own Vite port', () => {
    const sv = join(root, 'summary-viewer');
    expect(resolveAppDir('summary-viewer', root, te)).toEqual({ dir: sv, port: 5175 });
    expect(resolveAppDir(sv, root, te)).toEqual({ dir: sv, port: 5175 });
    expect(CAPTURE_APPS['summary-viewer'].port).toBe(5175);
  });
  it('refuses any other folder, so the harness never runs code outside the named apps of this checkout', () => {
    expect(resolveAppDir('retired-viewer', root, te).problem).toMatch(/not one of taxonomy-editor, summary-viewer/);
    expect(resolveAppDir(join(scratch, 'elsewhere', 'summary-viewer'), root, te).problem).toMatch(/not one of/);
    expect(resolveAppDir('..', root, te).problem).toMatch(/not one of/);
  });
});

describe('--sources-root (t/1541, Security p/246#78)', () => {
  const checkout = join(scratch, 'srcroot-checkout');
  const realSources = join(scratch, 'ai-triad-sources');
  it('protects the sources_root of .aitriad.json and the shell AI_TRIAD_SOURCES_ROOT', () => {
    mkdirSync(checkout, { recursive: true });
    mkdirSync(realSources, { recursive: true });
    writeFileSync(join(checkout, '.aitriad.json'), JSON.stringify({ data_root: '../x', sources_root: '../ai-triad-sources' }));
    const env = join(scratch, 'env-sources');
    mkdirSync(env, { recursive: true });
    const roots = protectedSourcesRoots(checkout, { AI_TRIAD_SOURCES_ROOT: env }, () => {}, checkout);
    expect(roots).toContain(realpathSync(realSources));
    expect(roots).toContain(realpathSync(env));
  });
  it('refuses a scratch sources dir that is, contains or sits inside the real tree, or inside a repo; passes a plain scratch dir', () => {
    const plain = join(scratch, 'plain-sources');
    mkdirSync(plain, { recursive: true });
    mkdirSync(join(realSources, 'doc-1'), { recursive: true });
    expect(dataRootProblem(realSources, [realSources], '--sources-root')).toMatch(/--sources-root .* overlaps the real data tree/);
    expect(dataRootProblem(join(realSources, 'doc-1'), [realSources], '--sources-root')).toMatch(/overlaps/);
    expect(dataRootProblem(join(scratch, 'missing'), [realSources], '--sources-root')).toMatch(/--sources-root .* does not exist/);
    expect(dataRootProblem(plain, [realSources], '--sources-root')).toBeNull();
  });
  it('the harness refuses a run without --sources-root, for either app (t/1550)', () => {
    const script = join(__dirname, '..', 'electron-capture', 'capture.mjs');
    for (const extra of [['--dev', '--app-dir', 'summary-viewer'], ['--dev'], []]) {
      const args = ['--scenario', 'x.mjs', '--out', join(scratch, 'out-x'), '--data-root', scratch, ...extra];
      const r = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
      expect(r.status).toBe(2);
      expect(r.stderr).toMatch(/--sources-root <scratch dir> is required/);
    }
  });
  it('the app environment carries both scratch roots and none of the real ones from the shell', () => {
    const env = captureEnv({ PATH: 'p', AI_TRIAD_SOURCES_ROOT: 'REAL-SOURCES', AI_TRIAD_DATA_ROOT: 'REAL-DATA', GH_TOKEN: 't' }, 'scratch-data', 'scratch-sources');
    expect(env).toEqual({ PATH: 'p', AI_TRIAD_DATA_ROOT: 'scratch-data', AI_TRIAD_SOURCES_ROOT: 'scratch-sources' });
  });
});

describe('--made-up-topic (t/3470, Security t/3195#18)', () => {
  const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, ...args], { windowsHide: true, stdio: 'ignore' });
  const repo = (dir: string) => { mkdirSync(dir, { recursive: true }); git(dir, 'init', '-q'); return dir; };
  const topic = (name: string) => {
    const dir = repo(join(realpathSync(scratch), name));
    repo(join(dir, 'sources'));
    mkdirSync(join(dir, 'taxonomy'), { recursive: true });
    return dir;
  };

  it('passes a topic and its sources that have no remote, which the plain guard still refuses', () => {
    const dir = topic('made-up');
    expect(madeUpTopicProblem(dir, [join(scratch, 'ai-triad-data')])).toBeNull();
    expect(dataRootProblem(dir, [])).toMatch(/inside the git checkout/);
  });

  it('refuses a folder that is no repository top, is missing, overlaps a real tree or sits in a repository', () => {
    const plain = join(scratch, 'mu-plain'); mkdirSync(plain, { recursive: true });
    expect(madeUpTopicProblem(plain, [])).toMatch(/not the top of a repository/);
    expect(madeUpTopicProblem(join(scratch, 'mu-missing'), [])).toMatch(/does not exist/);
    const dir = topic('mu-real');
    expect(madeUpTopicProblem(dir, [join(dir, 'taxonomy')])).toMatch(/overlaps the real tree/);
    const outer = repo(join(scratch, 'mu-outer'));
    expect(madeUpTopicProblem(repo(join(outer, 'topic')), [])).toMatch(/inside the git checkout/);
  });

  it('refuses a remote in the topic or in its sources', () => {
    const dir = topic('mu-remote');
    git(dir, 'remote', 'add', 'origin', 'https://example.invalid/x.git');
    expect(madeUpTopicProblem(dir, [])).toMatch(/has a remote \(origin\)/);
    const second = topic('mu-remote-sources');
    git(join(second, 'sources'), 'remote', 'add', 'up', 'https://example.invalid/y.git');
    expect(madeUpTopicProblem(second, [])).toMatch(/sources has a remote \(up\)/);
  });

  it('refuses a .git that is a file, alternates, a commondir, another repository and a link', () => {
    const pointer = topic('mu-pointer');
    rmSync(join(pointer, 'sources', '.git'), { recursive: true, force: true });
    writeFileSync(join(pointer, 'sources', '.git'), 'gitdir: elsewhere\n');
    expect(madeUpTopicProblem(pointer, [])).toMatch(/not a real folder/);
    const alternates = topic('mu-alternates');
    mkdirSync(join(alternates, '.git', 'objects', 'info'), { recursive: true });
    writeFileSync(join(alternates, '.git', 'objects', 'info', 'alternates'), 'elsewhere\n');
    expect(madeUpTopicProblem(alternates, [])).toMatch(/has objects\/info\/alternates/);
    const common = topic('mu-common');
    writeFileSync(join(common, '.git', 'commondir'), '../elsewhere\n');
    expect(madeUpTopicProblem(common, [])).toMatch(/has commondir/);
    const nested = topic('mu-nested');
    repo(join(nested, 'taxonomy', 'inner'));
    expect(madeUpTopicProblem(nested, [])).toMatch(/holds another repository/);
    const linked = topic('mu-link');
    symlinkSync(scratch, join(linked, 'out'), 'junction');
    expect(madeUpTopicProblem(linked, [])).toMatch(/holds a link/);
    const inside = topic('mu-link-git');
    symlinkSync(scratch, join(inside, 'sources', '.git', 'linked-objects'), 'junction');
    expect(madeUpTopicProblem(inside, [])).toMatch(/\.git holds a link/);
  });

  it('refuses a topic outside a throwaway folder, such as a real one in the home folder', () => {
    const dir = topic('mu-kept');
    const elsewhere = join(scratch, 'mu-throwaway'); mkdirSync(elsewhere, { recursive: true });
    expect(madeUpTopicProblem(dir, [], [elsewhere])).toMatch(/not in a throwaway folder/);
    expect(madeUpTopicProblem(dir, [], [dir])).toMatch(/not in a throwaway folder/);
  });

  it.each([
    ['core.worktree', scratch],
    ['remote.pushDefault', 'https://example.invalid/x.git'],
    ['branch.main.remote', 'https://example.invalid/x.git'],
    ['branch.main.pushRemote', 'https://example.invalid/x.git'],
  ])('refuses %s, which git remote does not list', (name, value) => {
    const dir = topic(`mu-config-${name.replaceAll('.', '-')}`);
    git(join(dir, 'sources'), 'config', name, value);
    expect(madeUpTopicProblem(dir, [])).toMatch(/names a push destination or another tree/);
  });

  it('the harness exits 2 on a topic with a remote, before anything is launched', () => {
    const dir = topic('mu-e2e');
    git(dir, 'remote', 'add', 'origin', 'https://example.invalid/x.git');
    const script = join(__dirname, '..', 'electron-capture', 'capture.mjs');
    const sources = join(scratch, 'mu-e2e-sources'); mkdirSync(sources, { recursive: true });
    const res = spawnSync(process.execPath, [script, '--scenario', 'x.mjs', '--out', join(scratch, 'mu-e2e-out'), '--data-root', dir, '--sources-root', sources, '--made-up-topic'], { encoding: 'utf8', windowsHide: true, timeout: 60_000 });
    expect(res.status).toBe(2);
    expect(res.stderr).toMatch(/has a remote/);
    expect(res.stdout).not.toMatch(/launching/);
  });
});

describe('--built (t/3194)', () => {
  const tree = (name: string, built: string[]) => {
    const dir = join(scratch, name);
    mkdirSync(join(dir, 'dist', 'renderer'), { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ main: 'dist/main.js' }));
    for (const file of built) writeFileSync(join(dir, 'dist', file), '');
    return dir;
  };

  it('refuses a tree whose main or renderer is not built, and passes a built one', () => {
    expect(unbuiltRendererProblem(tree('built-none', ['renderer/index.html']))).toMatch(/not built/);
    expect(unbuiltRendererProblem(tree('built-main', ['main.js']))).toMatch(/renderer is not built/);
    expect(unbuiltRendererProblem(tree('built-both', ['main.js', 'renderer/index.html']))).toBeNull();
  });

  it('refuses while anything listens on the port, and passes once it is free', async () => {
    const server = createServer();
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    const { port } = server.address() as AddressInfo;
    expect(await portTakenProblem(port)).toMatch(/something is listening on port/);
    await new Promise(done => server.close(done));
    expect(await portTakenProblem(port)).toBeNull();
  });

  it.each([['--dev'], ['--exe', 'x.exe']])('is refused with %s', (...extra) => {
    const script = join(__dirname, '..', 'electron-capture', 'capture.mjs');
    const res = spawnSync(process.execPath, [script, '--scenario', 'x.mjs', '--out', join(scratch, 'built-out'), '--data-root', scratch, '--built', ...extra], { encoding: 'utf8', timeout: 60_000, windowsHide: true });
    expect(res.status).toBe(2);
    expect(res.stderr).toMatch(/--built is its own way to launch/);
  });
});

