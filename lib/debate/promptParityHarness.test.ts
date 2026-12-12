// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2026 (Quality's review of #6770): the parity harness must never rewrite a snapshot silently. These tests drive the harness's own switch and
// guards against a temporary folder, never the committed snapshots.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { compareToSnapshot, snapshotKeysOnDisk, snapshotPath } from './promptParity/harness.js';
import { CAMPS, opponentSoulsOf, packSoulsOf } from './promptParity/scenario.js';

let dir: string;
const saved = process.env.UPDATE_PROMPT_PARITY;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parity-harness-')); delete process.env.UPDATE_PROMPT_PARITY; });
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  if (saved === undefined) delete process.env.UPDATE_PROMPT_PARITY; else process.env.UPDATE_PROMPT_PARITY = saved;
});
const write = (key: string, text: string) => { const f = snapshotPath(key, dir); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text, 'utf8'); return f; };

describe('the UPDATE_PROMPT_PARITY switch', () => {
  it('off: a mismatch fails, names the prompt and writes nothing', () => {
    const f = write('mod.prompt', 'the committed text');
    const r = compareToSnapshot('mod.prompt', 'a changed text', dir);
    expect(r.ok).toBe(false);
    expect((r as { message: string }).message).toContain('mod.prompt: the prompt changed');
    expect(fs.readFileSync(f, 'utf8')).toBe('the committed text');
  });
  it('off: a missing snapshot fails and is not created', () => {
    const r = compareToSnapshot('mod.new', 'text', dir);
    expect(r.ok).toBe(false);
    expect((r as { message: string }).message).toContain('no committed snapshot');
    expect(fs.existsSync(snapshotPath('mod.new', dir))).toBe(false);
  });
  it('on ("1"): the file is written (folders made) and the compare passes', () => {
    process.env.UPDATE_PROMPT_PARITY = '1';
    expect(compareToSnapshot('mod.deep', 'fresh text', dir)).toEqual({ ok: true });
    expect(fs.readFileSync(snapshotPath('mod.deep', dir), 'utf8')).toBe('fresh text');
  });
  it('any other value ("0", "true", empty) does NOT write', () => {
    const f = write('mod.prompt', 'kept');
    for (const v of ['0', 'true', '']) {
      process.env.UPDATE_PROMPT_PARITY = v;
      expect(compareToSnapshot('mod.prompt', 'changed', dir).ok).toBe(false);
      expect(fs.readFileSync(f, 'utf8')).toBe('kept');
    }
  });
  it('line endings are not part of a prompt: CRLF in the snapshot still matches LF text', () => {
    write('mod.crlf', 'a\r\nb');
    expect(compareToSnapshot('mod.crlf', 'a\nb', dir)).toEqual({ ok: true });
  });
});

describe('snapshotKeysOnDisk guards', () => {
  it('a snapshot folder that does not exist lists nothing and does not throw', () => {
    expect(snapshotKeysOnDisk(path.join(dir, 'missing'))).toEqual([]);
  });
  it('a plain file beside the module folders is skipped, not read as a module', () => {
    write('mod.one', 'x');
    fs.writeFileSync(path.join(dir, 'README.md'), 'not a module');
    expect(snapshotKeysOnDisk(dir)).toEqual(['mod.one']);
  });
  it('only .txt files count, keys are sorted, and the extension is dropped', () => {
    write('mod.b', 'x'); write('mod.a@variant', 'x'); write('other.c', 'x');
    fs.writeFileSync(path.join(dir, 'mod', 'notes.md'), 'ignored');
    expect(snapshotKeysOnDisk(dir)).toEqual(['mod.a@variant', 'mod.b', 'other.c']);
  });
});

describe('opponentSoulsOf and packSoulsOf', () => {
  it.each(CAMPS)('for %s: exactly the two other camps, never its own', (camp) => {
    expect(Object.keys(opponentSoulsOf(camp)).sort()).toEqual(CAMPS.filter(c => c !== camp).sort());
    expect(Object.keys(packSoulsOf(camp)).sort()).toEqual(CAMPS.filter(c => c !== camp).sort());
  });
  it('the pack souls differ from the built-in ones (that is what lets a snapshot see which camps are opponents)', () => {
    const own = opponentSoulsOf('safetyist') as Record<string, { label: string }>;
    const pack = packSoulsOf('safetyist') as Record<string, { label: string }>;
    for (const k of Object.keys(pack)) expect(pack[k].label).not.toBe(own[k].label);
  });
});
