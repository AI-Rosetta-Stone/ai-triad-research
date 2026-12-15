// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2240: the guard refuses, before touching the disk, anything outside the test's own temp root.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { assertUnderTempRoot, guardedFs } from './tempRootGuard';

const made: string[] = [];
const tmp = (): string => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-guard-')); made.push(d); return d; };
afterEach(() => { for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

describe('tempRootGuard', () => {
  it('allows a path inside the root, existing or not', () => {
    const root = tmp();
    expect(() => assertUnderTempRoot(path.join(root, 'a', 'b.json'), root)).not.toThrow();
    expect(() => assertUnderTempRoot(root, root)).not.toThrow();
  });

  it('refuses a sibling folder, a parent and a ../ escape', () => {
    const root = tmp();
    const other = tmp();
    for (const p of [path.join(other, 'x'), path.dirname(root), path.join(root, '..', 'x')]) {
      expect(() => assertUnderTempRoot(p, root)).toThrow(/test_write_outside_temp_root|not inside the test's temp root/);
    }
  });

  it('refuses a root that is not inside the OS temp dir', () => {
    const outside = path.resolve(process.cwd());
    expect(() => assertUnderTempRoot(path.join(outside, 'x'), outside)).toThrow(/not inside the test's temp root/);
  });

  it('refuses a link that leads out of the root', () => {
    const root = tmp();
    const other = tmp();
    const link = path.join(root, 'link');
    fs.symlinkSync(other, link, 'junction');
    expect(() => assertUnderTempRoot(path.join(link, 'x'), root)).toThrow(/not inside the test's temp root/);
  });

  // path.relative() between two drives returns an absolute path with no leading '..', so a target on another drive must not count as inside.
  it.skipIf(process.platform !== 'win32')('refuses a target on another drive than the temp root', () => {
    const root = tmp();
    const otherDrive = path.parse(root).root.toUpperCase().startsWith('Z:') ? 'Y:\\' : 'Z:\\';
    expect(() => assertUnderTempRoot(path.join(otherDrive, 'data', 'x.json'), root)).toThrow(/not inside the test's temp root/);
    expect(() => guardedFs(root).writeFileSync(path.join(otherDrive, 'data', 'x.json'), '{}')).toThrow(/not inside the test's temp root/);
  });

  it('guardedFs offers only mkdir, write and rm (no unguarded delete such as rmdirSync, unlinkSync)', () => {
    expect(Object.keys(guardedFs(tmp())).sort()).toEqual(['mkdirSync', 'rmSync', 'writeFileSync']);
  });

  it('guardedFs writes inside the root, and writes nothing when refused', () => {
    const root = tmp();
    const other = tmp();
    const g = guardedFs(root);
    g.mkdirSync(path.join(root, 'd'), { recursive: true });
    g.writeFileSync(path.join(root, 'd', 'f.json'), '{}');
    expect(fs.readFileSync(path.join(root, 'd', 'f.json'), 'utf8')).toBe('{}');
    expect(() => g.writeFileSync(path.join(other, 'f.json'), '{}')).toThrow();
    expect(fs.existsSync(path.join(other, 'f.json'))).toBe(false);
    expect(() => g.rmSync(other, { recursive: true, force: true })).toThrow();
    expect(fs.existsSync(other)).toBe(true);
  });
});
