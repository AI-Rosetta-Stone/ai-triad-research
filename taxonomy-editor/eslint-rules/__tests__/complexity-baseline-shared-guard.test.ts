// @vitest-environment node
// t/1668: the complexity baseline generator refuses to WRITE in the shared checkout (a git working tree that is not a
// linked worktree, on main), writes in a linked worktree, runs --drift-check anywhere, and logs the override.
// Lives here with the other lib eslint-rules tests (t/3093 precedent).

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, existsSync, realpathSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
// @ts-expect-error -- plain .mjs module, no type declarations
import { assertMayWriteBaseline, isSharedCheckoutOnMain, OVERRIDE_ENV } from '../../../lib/eslint-rules/shared-checkout-guard.mjs';

const LIB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../lib');
const GENERATOR = path.join(LIB, 'eslint-rules/generate-complexity-baseline.mjs');

const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf-8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
};

let tmp: string;
let shared: string; // a repo with main checked out
let linked: string; // a linked worktree of it, on a branch
let plain: string; // not a git repo
let otherBranch: string; // its own repo, on a branch other than main
let broken: string; // a directory with a .git that git cannot read
let linkedMain: string; // a linked worktree of that repo with main checked out

function makeRepo(dir: string, branch: string): void {
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', branch);
  mkdirSync(path.join(dir, 'src'));
  writeFileSync(path.join(dir, 'src/a.ts'), 'export const a = (x: number) => (x > 1 ? 1 : 2);\n');
  git(dir, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'add', '-A');
  git(dir, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-q', '-m', 'init');
}

beforeAll(() => {
  tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'baseline-guard-')));
  shared = path.join(tmp, 'shared');
  makeRepo(shared, 'main');
  linked = path.join(tmp, 'linked');
  git(shared, 'worktree', 'add', '-q', '-b', 'feat/x', linked);
  broken = path.join(tmp, 'broken');
  mkdirSync(path.join(broken, '.git'), { recursive: true });
  plain = path.join(tmp, 'plain');
  mkdirSync(path.join(plain, 'src'), { recursive: true });
  writeFileSync(path.join(plain, 'src/a.ts'), 'export const a = 1;\n');
  otherBranch = path.join(tmp, 'other');
  makeRepo(otherBranch, 'work');
  git(otherBranch, 'branch', 'main');
  linkedMain = path.join(tmp, 'linked-main');
  git(otherBranch, 'worktree', 'add', '-q', linkedMain, 'main');
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const generate = (root: string, extra: string[], env: Record<string, string> = {}, cwd?: string) =>
  spawnSync(process.execPath, [GENERATOR, '--root', root, ...extra], { encoding: 'utf-8', cwd, env: { ...process.env, [OVERRIDE_ENV]: '', ...env } });

describe('isSharedCheckoutOnMain', () => {
  it('is true only for the primary working tree with main checked out', () => {
    expect(isSharedCheckoutOnMain(shared)).toBe(true);
    expect(isSharedCheckoutOnMain(linked)).toBe(false); // linked worktree
    expect(isSharedCheckoutOnMain(otherBranch)).toBe(false); // primary tree, not main
    expect(isSharedCheckoutOnMain(plain)).toBe(false); // not a repository
    expect(isSharedCheckoutOnMain(linkedMain)).toBe(false); // linked worktree, even with main checked out
  });

  it('sees a subdirectory of the shared checkout as the shared checkout', () => {
    expect(isSharedCheckoutOnMain(path.join(shared, 'src'))).toBe(true);
  });
});

describe('git failing inside a directory that has a .git (TL t/1668 item 2)', () => {
  it('warns that the write is not checked, and allows it', () => {
    const warned: string[] = [];
    expect(isSharedCheckoutOnMain(broken, { warn: (m: string) => warned.push(m) })).toBe(false);
    expect(warned).toHaveLength(1);
    expect(warned[0]).toMatch(/^WARN: shared-checkout guard could not run git in .*broken.*NOT checked/);
  });

  it('stays silent for a directory that is not in a repository', () => {
    const warned: string[] = [];
    expect(isSharedCheckoutOnMain(plain, { warn: (m: string) => warned.push(m) })).toBe(false);
    expect(warned).toEqual([]);
  });

  it('assertMayWriteBaseline passes the warning through', () => {
    const warned: string[] = [];
    expect(() => assertMayWriteBaseline(broken, { env: {}, warn: (m: string) => warned.push(m) })).not.toThrow();
    expect(warned).toHaveLength(1);
  });
});

describe('assertMayWriteBaseline', () => {
  it('judges a path that does not exist yet by its nearest existing parent (a baseline directory not created yet)', () => {
    expect(() => assertMayWriteBaseline(path.join(shared, 'not', 'there', 'yet'), { env: {} })).toThrow(/shared checkout/);
    expect(() => assertMayWriteBaseline(path.join(linked, 'not', 'there', 'yet'), { env: {} })).not.toThrow();
  });

  it('checks every target: a shared checkout among several refuses', () => {
    expect(() => assertMayWriteBaseline([linked, shared], { env: {} })).toThrow(/shared checkout/);
    expect(() => assertMayWriteBaseline([shared, linked], { env: {} })).toThrow(/shared checkout/);
    expect(() => assertMayWriteBaseline([linked, plain, shared], { env: {} })).toThrow(/shared checkout/);
    expect(() => assertMayWriteBaseline([linked, plain], { env: {} })).not.toThrow();
  });

  it('throws Goal / Problem / Location / Next steps for the shared checkout', () => {
    expect(() => assertMayWriteBaseline(shared, { env: {} })).toThrow(/Goal:.*\nProblem:.*shared checkout.*\nLocation:.*\nNext steps:.*worktree.*PR/s);
  });

  it('lets a linked worktree, a non-main branch and a plain directory through', () => {
    for (const root of [linked, otherBranch, plain]) expect(() => assertMayWriteBaseline(root, { env: {} })).not.toThrow();
  });

  it('lets the override through and logs a WARN naming the variable', () => {
    const warned: string[] = [];
    expect(() => assertMayWriteBaseline(shared, { env: { [OVERRIDE_ENV]: '1' }, warn: (m: string) => warned.push(m) })).not.toThrow();
    expect(warned).toHaveLength(1);
    expect(warned[0]).toMatch(/^WARN: AITRIAD_BASELINE_ALLOW_SHARED=1/);
  });

  it('does not accept an override value other than 1', () => {
    expect(() => assertMayWriteBaseline(shared, { env: { [OVERRIDE_ENV]: 'true' } })).toThrow(/shared checkout/);
  });
});

describe('generate-complexity-baseline.mjs (the CLI)', () => {
  it('refuses to write in the shared checkout: exit 1, the message, no baseline file', () => {
    const out = path.join(shared, 'baseline.json');
    const r = generate(shared, ['--baseline', out, '--scan', 'src']);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/Goal:.*\nProblem:.*shared checkout/s);
    expect(existsSync(out)).toBe(false);
  });

  it('writes in a linked worktree', () => {
    const out = path.join(linked, 'baseline.json');
    const r = generate(linked, ['--baseline', out, '--scan', 'src']);
    expect(r.status).toBe(0);
    expect(existsSync(out)).toBe(true);
  });

  it('writes in the shared checkout with the override, and logs it', () => {
    const out = path.join(shared, 'baseline-override.json');
    const r = generate(shared, ['--baseline', out, '--scan', 'src'], { [OVERRIDE_ENV]: '1' });
    expect(r.status).toBe(0);
    expect(existsSync(out)).toBe(true);
    expect(r.stderr).toMatch(/WARN: AITRIAD_BASELINE_ALLOW_SHARED=1/);
  });

  it("refuses the bypass '--root <worktree> --baseline <path in the shared checkout>' run from the shared checkout (TL t/1668 item 1)", () => {
    const r = generate(linked, ['--baseline', 'baseline-bypass.json', '--scan', 'src'], {}, shared);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/Problem:.*shared checkout/s);
    expect(existsSync(path.join(shared, 'baseline-bypass.json'))).toBe(false);
  });

  it('refuses a baseline in a directory that does not exist yet inside the shared checkout', () => {
    const out = path.join(shared, 'new-dir', 'deeper', 'baseline.json');
    const r = generate(linked, ['--baseline', out, '--scan', 'src']);
    expect(r.status).toBe(1);
    expect(existsSync(out)).toBe(false);
  });

  it('judges the write target, not --root: a worktree baseline is written even when --root is the shared checkout', () => {
    const out = path.join(linked, 'baseline-target.json');
    const r = generate(shared, ['--baseline', out, '--scan', 'src']);
    expect(r.status).toBe(0);
    expect(existsSync(out)).toBe(true);
  });

  it('--drift-check is not refused in the shared checkout, even with a --baseline inside it, and writes nothing', () => {
    const out = path.join(shared, 'baseline-drift.json');
    const r = generate(shared, ['--drift-check', '--baseline', out, '--scan', 'src'], {}, shared); // cwd and baseline both in the primary tree on main
    expect(r.stderr).not.toMatch(/Goal:|shared checkout/);
    expect(existsSync(out)).toBe(false);
  });
});
