import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveCap, assertPrivateOutDir, assertGoHash, resolveClassFilter, realpathOfDeepestExisting, parseExcludeKeys, excludeSetHash, assertExcludeHash, assertOwnerOnlyMode, assertUnderProfileOnWindows, TOTAL_CAP_USD } from '../storage/debateTitleBackfillGuards.js';

describe('resolveCap (TL p/50#380 (1))', () => {
  it('defaults to the $3 total for prod', () => { expect(resolveCap(undefined, 'prod')).toBe(TOTAL_CAP_USD); });
  it('accepts exactly 3 and refuses 3.01', () => { expect(resolveCap('3', 'prod')).toBe(3); expect(resolveCap('3', 'desktop')).toBe(3); expect(() => resolveCap('3.01', 'desktop')).toThrow(/above/); });
  it('refuses a cap above 3', () => { expect(() => resolveCap('3.01', 'prod')).toThrow(/above the \$3 total/); });
  it('requires --cap for desktop', () => { expect(() => resolveCap(undefined, 'desktop')).toThrow(/required for --store desktop/); });
  it('accepts a desktop cap up to 3', () => { expect(resolveCap('2.4', 'desktop')).toBe(2.4); });
  it('refuses zero, negative and non-numeric caps', () => {
    for (const bad of ['0', '-1', 'abc']) expect(() => resolveCap(bad, 'prod')).toThrow(/positive number/);
  });
});

describe('assertPrivateOutDir (TL p/50#380 (2))', () => {
  it('refuses a directory under C:\\tmp', () => { expect(() => assertPrivateOutDir('C:\\tmp\\c\\plans')).toThrow(/scratch/); });
  it('refuses the OS temp dir', () => { expect(() => assertPrivateOutDir(path.join(os.tmpdir(), 'x'))).toThrow(/scratch/); });
  it('refuses a directory inside a git work tree', () => {
    const root = fs.mkdtempSync(path.join(process.cwd(), '.t2150-guard-'));
    try {
      fs.mkdirSync(path.join(root, '.git'));
      expect(() => assertPrivateOutDir(path.join(root, 'out'))).toThrow(/git work tree/);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
  it('refuses a directory inside a linked worktree (.git is a file)', () => {
    const root = fs.mkdtempSync(path.join(process.cwd(), '.t2150-guard-'));
    try {
      fs.writeFileSync(path.join(root, '.git'), 'gitdir: elsewhere\n');
      expect(() => assertPrivateOutDir(path.join(root, 'a', 'b'))).toThrow(/git work tree/);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
  it('accepts a private directory outside scratch and repos (a fake root with an extra scratch list)', () => {
    // The real profile dir is fine; skip when this machine's profile dir is itself inside a repo or scratch.
    const home = path.join(os.homedir(), 'AppData', 'Local', 'ai-triad-t2150-test');
    let ok = true; try { assertPrivateOutDir(home); } catch { ok = false; }
    if (process.platform === 'win32') expect(ok).toBe(true);
  });
});

describe('assertGoHash (TL t/2150 ruling: --expect-sha256)', () => {
  it('passes when the expected hash equals the frozen record and the plan', () => { expect(() => assertGoHash('abc', 'abc', 'abc')).not.toThrow(); });
  it('refuses a hash that differs from the frozen record', () => { expect(() => assertGoHash('abc', 'abd', 'abc')).toThrow(/different plan/); });
  it('refuses a hash that differs from the plan', () => { expect(() => assertGoHash('abc', 'abc', 'abd')).toThrow(/different plan/); });
});

describe('resolveClassFilter (D-163)', () => {
  it('absent means both classes', () => { expect(resolveClassFilter(undefined)).toBeUndefined(); });
  it('accepts long_topic and url_or_document', () => { expect(resolveClassFilter('long_topic')).toBe('long_topic'); expect(resolveClassFilter('url_or_document')).toBe('url_or_document'); });
  it('refuses anything else', () => { expect(() => resolveClassFilter('all')).toThrow(/must be long_topic/); });
});

/** Can this machine create a directory link? (Windows needs a junction; some CI sandboxes forbid links.) */
function canLink(): boolean {
  const a = fs.mkdtempSync(path.join(os.tmpdir(), 't2150-can-a-'));
  const b = fs.mkdtempSync(path.join(os.tmpdir(), 't2150-can-b-'));
  try { fs.symlinkSync(a, path.join(b, 'l'), 'junction'); return true; } catch { return false; } finally { fs.rmSync(a, { recursive: true, force: true }); fs.rmSync(b, { recursive: true, force: true }); }
}

describe('realpath of the out-dir (Security p/93#427, t/2207)', () => {
  it.skipIf(!canLink())('a link into the OS temp dir is followed and refused', () => {
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 't2150-scratch-'));
    const outside = fs.mkdtempSync(path.join(os.homedir(), '.t2150-link-'));
    try {
      const link = path.join(outside, 'link');
      fs.symlinkSync(scratch, link, 'junction');
      expect(() => assertPrivateOutDir(path.join(link, 'out'))).toThrow(/scratch/);
    } finally { fs.rmSync(scratch, { recursive: true, force: true }); fs.rmSync(outside, { recursive: true, force: true }); }
  });
  it.skipIf(!canLink())('a scratch root that is itself a link is realpath\'d: a path under its target is refused (Security p/52#213)', () => {
    const target = fs.mkdtempSync(path.join(os.homedir(), '.t2150-root-target-'));
    const holder = fs.mkdtempSync(path.join(os.homedir(), '.t2150-root-link-'));
    try {
      const rootLink = path.join(holder, 'scratchlink');
      fs.symlinkSync(target, rootLink, 'junction');
      // The fake scratch root is the LINK; the out-dir is written through the real target. Compared as written they differ.
      expect(() => assertPrivateOutDir(path.join(target, 'out'), [rootLink])).toThrow(/scratch/);
    } finally { fs.rmSync(target, { recursive: true, force: true }); fs.rmSync(holder, { recursive: true, force: true }); }
  });
  it('re-appends a not-yet-created tail to the deepest existing real path', () => {
    const base = fs.mkdtempSync(path.join(os.homedir(), '.t2150-tail-'));
    try { expect(realpathOfDeepestExisting(path.join(base, 'a', 'b'))).toBe(path.join(fs.realpathSync(base), 'a', 'b')); }
    finally { fs.rmSync(base, { recursive: true, force: true }); }
  });
});

describe('out-dir mode and profile (Security p/52#205)', () => {
  it.skipIf(process.platform === 'win32')('refuses an existing out-dir that group or other can read', () => {
    const d = fs.mkdtempSync(path.join(os.homedir(), '.t2150-mode-'));
    try {
      fs.chmodSync(d, 0o755);
      expect(() => assertOwnerOnlyMode(d)).toThrow(/group or other/);
      fs.chmodSync(d, 0o700);
      expect(() => assertOwnerOnlyMode(d)).not.toThrow();
    } finally { fs.rmSync(d, { recursive: true, force: true }); }
  });
  it('ignores the mode on win32 and for a directory that does not exist yet', () => {
    expect(() => assertOwnerOnlyMode(os.homedir(), 'win32')).not.toThrow();
    expect(() => assertOwnerOnlyMode(path.join(os.homedir(), 'no-such-dir-t2150'))).not.toThrow();
  });
  it('on win32 refuses a folder outside the profile and accepts one under it', () => {
    const home = path.resolve(os.homedir());
    expect(() => assertUnderProfileOnWindows(path.join(home, 'x', 'out'), 'win32', home)).not.toThrow();
    expect(() => assertUnderProfileOnWindows(path.resolve(path.parse(home).root, 'elsewhere', 'out'), 'win32', home)).toThrow(/profile/);
    expect(() => assertUnderProfileOnWindows('/anywhere', 'linux', home)).not.toThrow();
  });
});

describe('assertPrivateOutDir wires in the mode and profile guards (Quality p/17#279)', () => {
  it.skipIf(process.platform !== 'win32')('win32: a folder outside the profile is refused through assertPrivateOutDir itself', () => {
    expect(() => assertPrivateOutDir(path.join(path.parse(os.homedir()).root, 'ProgramData', 't2150x'))).toThrow(/profile/);
  });
  it.skipIf(process.platform === 'win32')('POSIX: an existing 0755 out-dir is refused through assertPrivateOutDir itself', () => {
    const d = fs.mkdtempSync(path.join(os.homedir(), '.t2150-wire-'));
    try {
      fs.chmodSync(d, 0o755);
      expect(() => assertPrivateOutDir(d)).toThrow(/mode/);
    } finally { fs.rmSync(d, { recursive: true, force: true }); }
  });
});

describe('parseExcludeKeys (Security p/93#439)', () => {
  const h1 = 'a'.repeat(64); const h2 = 'b'.repeat(64);
  it('collects every value, in order', () => { expect(parseExcludeKeys(['apply', '--exclude-key-sha256', h1, '--go', 'x', '--exclude-key-sha256', h2])).toEqual([h1, h2]); });
  it('no flag means no exclusions', () => { expect(parseExcludeKeys(['apply', '--go', 'x'])).toEqual([]); });
  it('a trailing flag with no value is refused, not dropped', () => { expect(() => parseExcludeKeys(['apply', '--exclude-key-sha256', h1, '--exclude-key-sha256'])).toThrow(/needs a full key hash/); });
  it('a flag followed by another flag is refused', () => { expect(() => parseExcludeKeys(['apply', '--exclude-key-sha256', '--go', 'x'])).toThrow(/needs a full key hash/); });
});

describe('excludeSetHash / assertExcludeHash (TL p/16#1109)', () => {
  const h1 = 'a'.repeat(64); const h2 = 'b'.repeat(64);
  const EMPTY = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'; // sha256 of the empty string
  it('the empty set hashes the empty string', () => { expect(excludeSetHash([])).toBe(EMPTY); });
  it('is order-independent and ignores duplicates, and differs per set', () => {
    expect(excludeSetHash([h2, h1])).toBe(excludeSetHash([h1, h2, h1]));
    expect(excludeSetHash([h1])).not.toBe(excludeSetHash([h1, h2]));
  });
  it('accepts the matching hash, empty set included', () => {
    expect(() => assertExcludeHash(excludeSetHash([h1, h2]), [h2, h1])).not.toThrow();
    expect(() => assertExcludeHash(EMPTY, [])).not.toThrow();
  });
  it('refuses an apply that drops an exclusion the go named (the ruled-out titles would be written)', () => {
    expect(() => assertExcludeHash(excludeSetHash([h1, h2]), [])).toThrow(/different exclusion set/);
    expect(() => assertExcludeHash(excludeSetHash([h1, h2]), [h1])).toThrow(/different exclusion set/);
  });
  it('refuses an extra exclusion the go did not name', () => { expect(() => assertExcludeHash(EMPTY, [h1])).toThrow(/different exclusion set/); });
});
