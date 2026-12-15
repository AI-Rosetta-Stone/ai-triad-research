// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2240: the guard that keeps fixture tests from writing or deleting outside their own temp root (incident t/2238).

import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ActionableError } from '../../debate/errors.js';
import { assertUnderTempRoot, guardedFs } from './tempRootGuard.js';

let base: string;
let root: string;
let outside: string; // a folder next to the root, also under the OS temp dir: the "real data" stand-in
let tfs: ReturnType<typeof guardedFs>;

beforeAll(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'temprootguard-'));
  root = path.join(base, 'root');
  outside = path.join(base, 'outside');
  fs.mkdirSync(root);
  fs.mkdirSync(outside);
  fs.mkdirSync(path.join(outside, 'emptydir'));
  fs.writeFileSync(path.join(outside, 'precious.json'), 'real data');
  tfs = guardedFs(root);
});
afterAll(() => { fs.rmSync(base, { recursive: true, force: true }); });

describe('assertUnderTempRoot', () => {
  it('accepts the root itself, a path inside it and a path that does not exist yet', () => {
    expect(() => assertUnderTempRoot(root, root)).not.toThrow();
    expect(() => assertUnderTempRoot(path.join(root, 'a', 'b', 'c.json'), root)).not.toThrow();
  });

  it('refuses a sibling folder, the parent and an unrelated absolute path', () => {
    for (const bad of [outside, path.join(outside, 'precious.json'), base, path.parse(base).root]) {
      expect(() => assertUnderTempRoot(bad, root), bad).toThrow(ActionableError);
    }
  });

  it('refuses a ".." escape and a prefix twin of the root name', () => {
    expect(() => assertUnderTempRoot(path.join(root, '..', 'outside', 'x'), root)).toThrow(/outside the test's temp root/);
    expect(() => assertUnderTempRoot(`${root}-twin`, root)).toThrow(/outside the test's temp root/);
  });

  it('refuses a temp root that is not inside the OS temp directory, or is the OS temp directory itself', () => {
    expect(() => assertUnderTempRoot(path.join(process.cwd(), 'x'), process.cwd())).toThrow(/not a folder inside the OS temp directory/);
    expect(() => assertUnderTempRoot(path.join(os.tmpdir(), 'x'), os.tmpdir())).toThrow(/not a folder inside the OS temp directory/);
  });

  // Quality p/128#49: on Windows path.relative() between two drives returns an ABSOLUTE path with no leading '..', so only the isAbsolute
  // test keeps a target on another drive (the data checkout on D:) from counting as inside the temp root.
  it.skipIf(process.platform !== 'win32')('refuses a target on a different drive than the temp root', () => {
    const rootDrive = path.parse(path.resolve(root)).root.slice(0, 1).toUpperCase();
    const other = rootDrive === 'Z' ? 'Y' : 'Z';
    const elsewhere = `${other}:/data/x.json`;
    expect(() => assertUnderTempRoot(elsewhere, root)).toThrow(/outside the test's temp root/);
    expect(() => tfs.writeFileSync(elsewhere, 'x')).toThrow(ActionableError);
  });

  // t/2251: both refusals carry the code summary-viewer's copy used, so a test matching on it keeps matching.
  it('gives both refusals the code test_write_outside_temp_root', () => {
    const codeOf = (fn: () => void): unknown => { try { fn(); } catch (e) { return (e as ActionableError).code; } return 'no throw'; };
    expect(codeOf(() => assertUnderTempRoot(path.join(process.cwd(), 'x'), process.cwd()))).toBe('test_write_outside_temp_root');
    expect(codeOf(() => assertUnderTempRoot(path.join(outside, 'x'), root))).toBe('test_write_outside_temp_root');
  });

  // t/2251 (TL p/374#233): NTFS paths are case-insensitive, so on Windows a target that differs from the root only in case is inside it.
  // The root and targets do not exist, so realpath cannot canonicalise their case: only the comparison decides.
  it.skipIf(process.platform !== 'win32')('compares paths case-insensitively on Windows', () => {
    const notYet = path.join(base, 'Not-Yet-Made');
    expect(() => assertUnderTempRoot(path.join(base, 'NOT-YET-MADE', 'x.json'), notYet)).not.toThrow();
    expect(() => assertUnderTempRoot(path.join(base, 'not-yet-made', 'x.json'), notYet)).not.toThrow();
    expect(() => assertUnderTempRoot(path.join(base, 'NOT-YET-MADE-TWIN', 'x.json'), notYet)).toThrow(/outside the test's temp root/);
  });

  it('follows a link that points out of the root', (ctx) => {
    const link = path.join(root, 'escape-link');
    try {
      fs.symlinkSync(outside, link, 'junction');
    } catch {
      ctx.skip(); // no permission to create links here
      return;
    }
    try {
      expect(() => assertUnderTempRoot(path.join(link, 'precious.json'), root)).toThrow(/outside the test's temp root/);
      expect(() => tfs.rmSync(path.join(link, 'precious.json'))).toThrow(ActionableError);
      expect(fs.readFileSync(path.join(outside, 'precious.json'), 'utf-8')).toBe('real data');
    } finally {
      fs.rmSync(link, { force: true });
    }
  });
});

describe('guardedFs', () => {
  it('writes, appends, copies, renames and deletes inside the root', () => {
    const dir = path.join(root, 'work');
    tfs.mkdirSync(dir, { recursive: true });
    const a = path.join(dir, 'a.txt');
    tfs.writeFileSync(a, 'one');
    tfs.appendFileSync(a, 'two');
    tfs.copyFileSync(a, path.join(dir, 'b.txt'));
    tfs.renameSync(path.join(dir, 'b.txt'), path.join(dir, 'c.txt'));
    expect(fs.readFileSync(path.join(dir, 'c.txt'), 'utf-8')).toBe('onetwo');
    tfs.unlinkSync(a);
    tfs.rmSync(path.join(dir, 'c.txt'));
    tfs.rmdirSync(dir);
    expect(fs.existsSync(dir)).toBe(false);
  });

  it('refuses every mutating call outside the root and leaves the target as it was', () => {
    const precious = path.join(outside, 'precious.json');
    const fresh = path.join(outside, 'fresh.json');
    expect(() => tfs.writeFileSync(precious, 'overwritten')).toThrow(ActionableError);
    expect(() => tfs.appendFileSync(precious, 'more')).toThrow(ActionableError);
    expect(() => tfs.rmSync(precious)).toThrow(ActionableError);
    expect(() => tfs.rmSync(outside, { recursive: true, force: true })).toThrow(ActionableError);
    expect(() => tfs.unlinkSync(precious)).toThrow(ActionableError);
    expect(() => tfs.rmdirSync(path.join(outside, 'emptydir'))).toThrow(ActionableError);
    expect(() => tfs.mkdirSync(path.join(outside, 'newdir'), { recursive: true })).toThrow(ActionableError);
    expect(() => tfs.copyFileSync(path.join(root, 'work-src'), fresh)).toThrow(ActionableError);
    expect(() => tfs.renameSync(precious, path.join(root, 'stolen.json'))).toThrow(ActionableError);
    expect(() => tfs.renameSync(path.join(root, 'x'), fresh)).toThrow(ActionableError);
    expect(fs.readFileSync(precious, 'utf-8')).toBe('real data');
    expect(fs.existsSync(path.join(outside, 'newdir'))).toBe(false);
    expect(fs.existsSync(path.join(outside, 'emptydir'))).toBe(true);
    expect(fs.existsSync(fresh)).toBe(false);
  });
});
